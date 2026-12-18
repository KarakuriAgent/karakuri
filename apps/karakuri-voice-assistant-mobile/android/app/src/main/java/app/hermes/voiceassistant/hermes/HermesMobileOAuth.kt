package app.hermes.voiceassistant.hermes

import android.util.Base64
import android.util.Log
import app.hermes.voiceassistant.data.MobileOAuthSession
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import java.io.BufferedReader
import java.io.InputStreamReader
import java.net.InetAddress
import java.net.ServerSocket
import java.net.URLDecoder
import java.net.URLEncoder
import java.security.MessageDigest
import java.security.SecureRandom

data class PkceChallenge(
    val verifier: String,
    val state: String,
    val challenge: String,
) {
    fun buildAuthorizeUrl(
        baseUrl: String,
        redirectUri: String,
        provider: String = "",
        label: String = "",
    ): String {
        val clean = baseUrl.trimEnd('/')
        return buildString {
            append("$clean/auth/native/authorize")
            append("?code_challenge=${URLEncoder.encode(challenge, "UTF-8")}")
            append("&code_challenge_method=S256")
            append("&redirect_uri=${URLEncoder.encode(redirectUri, "UTF-8")}")
            append("&state=${URLEncoder.encode(state, "UTF-8")}")
            if (provider.isNotBlank()) {
                append("&provider=${URLEncoder.encode(provider, "UTF-8")}")
            }
            if (label.isNotBlank()) {
                append("&label=${URLEncoder.encode(label, "UTF-8")}")
            }
        }
    }

    companion object {
        private val random = SecureRandom()

        fun generate(): PkceChallenge {
            val verifier = randomBase64Url(32)
            val state = randomBase64Url(24)
            val digest = MessageDigest.getInstance("SHA-256").digest(verifier.toByteArray(Charsets.US_ASCII))
            val challenge = Base64.encodeToString(digest, Base64.URL_SAFE or Base64.NO_WRAP or Base64.NO_PADDING)
            return PkceChallenge(verifier = verifier, state = state, challenge = challenge)
        }

        private fun randomBase64Url(bytesCount: Int): String {
            val bytes = ByteArray(bytesCount)
            random.nextBytes(bytes)
            return Base64.encodeToString(bytes, Base64.URL_SAFE or Base64.NO_WRAP or Base64.NO_PADDING)
        }
    }
}

/**
 * Exact Kotlin port of xP3ta/hermes-console's MobileOAuthLogin:
 * 1. Binds an ephemeral RFC 8252 loopback server at http://127.0.0.1:<port>/callback.
 * 2. Launches the system browser to /auth/native/authorize with PKCE S256.
 * 3. Receives ?code=...&state=..., replies with a clean confirmation page.
 * 4. Waits for the app to return to foreground (avoiding Android background network freeze).
 * 5. Exchanges code + code_verifier at POST /auth/native/token and verifies via GET /api/auth/me.
 */
class HermesMobileOAuth(
    private val httpClient: HermesHttpClient,
) {
    @Volatile
    private var activeSocket: ServerSocket? = null

    fun cancel() {
        runCatching { activeSocket?.close() }
        activeSocket = null
    }

    suspend fun runExternalBrowserLogin(
        baseUrl: String,
        provider: String = "",
        isAppInForeground: StateFlow<Boolean>,
        openExternalBrowser: (authorizeUrl: String) -> Boolean,
        timeoutMs: Long = 5 * 60 * 1000L,
    ): MobileOAuthSession = withContext(Dispatchers.IO) {
        val cleanBase = baseUrl.trimEnd('/')
        val pkce = PkceChallenge.generate()
        val server = ServerSocket(0, 4, InetAddress.getByName("127.0.0.1"))
        activeSocket = server
        val port = server.localPort
        val redirectUri = "http://127.0.0.1:$port/callback"
        val authorizeUrl = pkce.buildAuthorizeUrl(cleanBase, redirectUri, provider)

        try {
            val launched = withContext(Dispatchers.Main) {
                openExternalBrowser(authorizeUrl)
            }
            if (!launched) {
                throw HermesAuthException("外部ブラウザを起動できませんでした")
            }

            val code = withTimeout(timeoutMs) {
                awaitCallbackCode(server, expectedState = pkce.state)
            }

            // Close listener immediately once code is received
            runCatching { server.close() }
            activeSocket = null

            // Hold network exchange until app is back in foreground (Android blocks background sockets)
            withTimeout(60_000L) {
                isAppInForeground.first { it }
            }

            // Exchange PKCE authorization code (retry once on transient socket error)
            val session = try {
                httpClient.exchangeNativePkceCode(cleanBase, code, pkce.verifier)
            } catch (e: java.io.IOException) {
                Log.w(TAG, "Retrying PKCE token exchange after IO error (${e.javaClass.simpleName})")
                httpClient.exchangeNativePkceCode(cleanBase, code, pkce.verifier)
            }

            // Verify identity (best-effort matches hermes-console's /api/auth/me check)
            runCatching {
                val me = httpClient.getAuthMe(cleanBase)
                if (me.userId.isNotBlank() && session.userId.isNotBlank() && me.userId != session.userId) {
                    throw HermesAuthException("ログインユーザー検証に失敗しました")
                }
            }.onFailure { err ->
                if (err is HermesAuthException) throw err
            }

            session
        } finally {
            runCatching { server.close() }
            if (activeSocket === server) {
                activeSocket = null
            }
        }
    }

    private fun awaitCallbackCode(server: ServerSocket, expectedState: String): String {
        while (!server.isClosed) {
            val socket = server.accept()
            socket.use { conn ->
                conn.soTimeout = 5_000
                val reader = BufferedReader(InputStreamReader(conn.getInputStream(), Charsets.UTF_8))
                val requestLine = reader.readLine() ?: return@use
                // Drain remaining request headers
                while (true) {
                    val line = reader.readLine() ?: break
                    if (line.isEmpty()) break
                }

                val parts = requestLine.split(' ')
                val method = parts.getOrNull(0).orEmpty()
                val target = parts.getOrNull(1).orEmpty()

                val path = target.substringBefore('?')
                val query = parseQueryParams(target.substringAfter('?', ""))
                val state = query["state"]
                val code = query["code"]
                val error = query["error"]

                val valid = method == "GET" &&
                    path == "/callback" &&
                    state == expectedState &&
                    !code.isNullOrBlank() &&
                    error.isNullOrBlank()

                val html = if (valid) {
                    """
                    <!DOCTYPE html>
                    <html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
                    <title>Karakuri Voice</title>
                    <style>body{font-family:sans-serif;background:#0B0F1E;color:#F0F0FF;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;padding:24px;text-align:center;}
                    .card{background:#14182C;border-radius:16px;padding:28px;max-width:360px;}h1{color:#22C55E;font-size:20px;margin:0 0 12px;}p{color:#B3F0F0FF;font-size:14px;line-height:1.6;margin:0;}</style>
                    </head><body><div class="card"><h1>ログイン完了</h1><p>Karakuri Voice アプリに戻ってください。</p></div></body></html>
                    """.trimIndent()
                } else {
                    """
                    <!DOCTYPE html>
                    <html lang="ja"><head><meta charset="utf-8"><title>Karakuri Voice</title></head>
                    <body style="font-family:sans-serif;background:#0B0F1E;color:#F0F0FF;padding:24px;">
                    <h2>認証に失敗しました</h2><p>アプリに戻ってやり直してください。</p></body></html>
                    """.trimIndent()
                }

                val bodyBytes = html.toByteArray(Charsets.UTF_8)
                val statusLine = if (valid) "HTTP/1.1 200 OK" else "HTTP/1.1 400 Bad Request"
                val response = buildString {
                    append("$statusLine\r\n")
                    append("Content-Type: text/html; charset=utf-8\r\n")
                    append("Cache-Control: no-store\r\n")
                    append("Referrer-Policy: no-referrer\r\n")
                    append("X-Content-Type-Options: nosniff\r\n")
                    append("Content-Length: ${bodyBytes.size}\r\n")
                    append("Connection: close\r\n\r\n")
                }
                val out = conn.getOutputStream()
                out.write(response.toByteArray(Charsets.US_ASCII))
                out.write(bodyBytes)
                out.flush()

                if (valid) {
                    return code.orEmpty()
                }
            }
        }
        throw HermesAuthException("ログインがキャンセルされました")
    }

    companion object {
        private const val TAG = "HermesMobileOAuth"

        fun parseQueryParams(query: String): Map<String, String> {
            if (query.isBlank()) return emptyMap()
            val result = LinkedHashMap<String, String>()
            for (part in query.split('&')) {
                val idx = part.indexOf('=')
                if (idx <= 0) continue
                val key = URLDecoder.decode(part.substring(0, idx), "UTF-8")
                val value = URLDecoder.decode(part.substring(idx + 1), "UTF-8")
                result[key] = value
            }
            return result
        }
    }
}
