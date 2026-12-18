package app.hermes.voiceassistant.ui.login

import android.annotation.SuppressLint
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.webkit.CookieManager
import android.webkit.JavascriptInterface
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Check
import androidx.compose.material.icons.rounded.Close
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.darkColorScheme
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.lifecycle.lifecycleScope
import app.hermes.voiceassistant.HermesVoiceApplication
import app.hermes.voiceassistant.data.AuthMode
import app.hermes.voiceassistant.hermes.HermesHttpClient
import app.hermes.voiceassistant.hermes.HermesMobileOAuth
import app.hermes.voiceassistant.hermes.PkceChallenge
import kotlinx.coroutines.launch
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put

/**
 * In-app WebView login capturing ALL cookies for the target origin (including Cloudflare Access
 * cookies and Hermes session cookies), window.__HERMES_SESSION_TOKEN__, and automatically
 * completing in-WebView PKCE (/auth/native/authorize -> /auth/native/token) when the Dashboard
 * requires native PKCE behind Cloudflare Access.
 */
class HermesLoginActivity : ComponentActivity() {

    private var currentUrl by mutableStateOf("")
    private var loadProgress by mutableIntStateOf(0)
    private var statusMessage by mutableStateOf("ログインしてください")
    private var verified by mutableStateOf(false)
    private var targetBaseUrl: String = ""
    private var targetHost: String = ""
    private var webViewRef: WebView? = null

    private var activePkce: PkceChallenge? = null
    private var pkceAttempted = false
    private var isKarakuriServer = false
    private var karakuriTokenMintInFlight = false
    private var karakuriTokenMinted = false
    private var finishOnMintFailure = false

    private val json = Json {
        ignoreUnknownKeys = true
        isLenient = true
    }

    private inner class KarakuriAuthJsBridge {
        @JavascriptInterface
        fun onKarakuriAuthResult(payloadJson: String) {
            runOnUiThread {
                handleKarakuriTokenMintResult(payloadJson)
            }
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        targetBaseUrl = (intent.getStringExtra(EXTRA_BASE_URL) ?: "").trimEnd('/')
        targetHost = runCatching { Uri.parse(targetBaseUrl).host.orEmpty() }.getOrDefault("")
        currentUrl = targetBaseUrl

        if (targetBaseUrl.isBlank()) {
            finish()
            return
        }

        val cookieManager = CookieManager.getInstance()
        cookieManager.setAcceptCookie(true)

        setContent {
            MaterialTheme(
                colorScheme = darkColorScheme(
                    primary = Color(0xFF00D4FF),
                    secondary = Color(0xFFA855F7),
                    background = Color(0xFF0B0F1E),
                    surface = Color(0xFF14182C),
                ),
            ) {
                Column(
                    modifier = Modifier
                        .fillMaxSize()
                        .background(Color(0xFF0B0F1E))
                        .statusBarsPadding(),
                ) {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .background(Color(0xFF14182C))
                            .padding(horizontal = 8.dp, vertical = 6.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        IconButton(onClick = { finish() }) {
                            Icon(Icons.Rounded.Close, contentDescription = "閉じる", tint = Color.White)
                        }
                        Column(modifier = Modifier.weight(1f)) {
                            Text(
                                text = statusMessage,
                                color = if (verified) Color(0xFF22C55E) else Color.White,
                                fontSize = 13.sp,
                                maxLines = 2,
                                overflow = TextOverflow.Ellipsis,
                            )
                            Text(
                                text = currentUrl,
                                color = Color(0x99FFFFFF),
                                fontSize = 11.sp,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                        }
                        Button(
                            onClick = { captureAndFinish() },
                            colors = ButtonDefaults.buttonColors(
                                containerColor = if (verified) Color(0xFF22C55E) else Color(0xFF00D4FF),
                                contentColor = Color(0xFF0B0F1E),
                            ),
                        ) {
                            Icon(Icons.Rounded.Check, contentDescription = null)
                            Text("完了", modifier = Modifier.padding(start = 4.dp))
                        }
                    }

                    if (loadProgress in 1..99) {
                        LinearProgressIndicator(
                            progress = { loadProgress / 100f },
                            modifier = Modifier.fillMaxWidth(),
                            color = Color(0xFF00D4FF),
                        )
                    }

                    AndroidView(
                        modifier = Modifier
                            .fillMaxWidth()
                            .weight(1f),
                        factory = { ctx ->
                            WebView(ctx).apply {
                                webViewRef = this
                                cookieManager.setAcceptThirdPartyCookies(this, true)
                                settings.javaScriptEnabled = true
                                settings.domStorageEnabled = true
                                settings.useWideViewPort = true
                                settings.loadWithOverviewMode = true
                                // Use standard mobile Chrome UA string without "; wv" token
                                settings.userAgentString = settings.userAgentString.replace("; wv", "")
                                addJavascriptInterface(KarakuriAuthJsBridge(), JS_BRIDGE_NAME)

                                webChromeClient = object : WebChromeClient() {
                                    override fun onProgressChanged(view: WebView?, newProgress: Int) {
                                        loadProgress = newProgress
                                    }
                                }

                                webViewClient = object : WebViewClient() {
                                    override fun shouldOverrideUrlLoading(
                                        view: WebView?,
                                        request: WebResourceRequest?,
                                    ): Boolean {
                                        val reqUrl = request?.url?.toString().orEmpty()
                                        if (reqUrl.startsWith(WEBVIEW_PKCE_CALLBACK)) {
                                            handleInWebViewPkceCallback(reqUrl)
                                            return true
                                        }
                                        return false
                                    }

                                    override fun onPageFinished(view: WebView?, url: String?) {
                                        val loaded = url.orEmpty()
                                        currentUrl = loaded
                                        cookieManager.flush()
                                        if (isOnTargetHermesApp(loaded)) {
                                            inspectPageAndVerify(view)
                                        }
                                    }
                                }
                                loadUrl(targetBaseUrl)
                            }
                        },
                    )
                }
            }
        }
    }

    private fun isOnTargetHermesApp(url: String): Boolean {
        if (url.isBlank()) return false
        if (HermesHttpClient.isCloudflareAccessUrl(url)) return false
        val uri = runCatching { Uri.parse(url) }.getOrNull() ?: return false
        if (!uri.host.equals(targetHost, ignoreCase = true)) return false
        val path = uri.path.orEmpty()
        return !path.startsWith("/login") && !path.startsWith("/auth/")
    }

    private fun collectAllOriginCookies(): Pair<Map<String, String>, Map<String, String>> {
        val cm = CookieManager.getInstance()
        cm.flush()
        val combinedOrigin = LinkedHashMap<String, String>()
        val combinedHermes = LinkedHashMap<String, String>()
        val urlsToCheck = listOf("$targetBaseUrl/", targetBaseUrl, currentUrl).distinct().filter { it.isNotBlank() }
        for (u in urlsToCheck) {
            val raw = cm.getCookie(u) ?: continue
            val (originMap, hermesMap) = HermesHttpClient.parseCookieString(raw)
            combinedOrigin.putAll(originMap)
            combinedHermes.putAll(hermesMap)
        }
        return combinedOrigin to combinedHermes
    }

    private fun inspectPageAndVerify(view: WebView?) {
        val (originCookies, hermesCookies) = collectAllOriginCookies()
        view?.evaluateJavascript(
            "(function(){ return window.__HERMES_SESSION_TOKEN__ || ''; })();",
        ) { rawResult ->
            val pageToken = rawResult?.trim('"')?.takeIf { it.isNotBlank() && it != "null" }
            persistCapturedAuth(originCookies, hermesCookies, pageToken)
            probeAuthenticatedStatus(view)
        }
    }

    private fun handleInWebViewPkceCallback(callbackUrl: String) {
        val pkce = activePkce ?: return
        activePkce = null
        val query = HermesMobileOAuth.parseQueryParams(callbackUrl.substringAfter('?', ""))
        val code = query["code"]
        val state = query["state"]
        if (code.isNullOrBlank() || state != pkce.state) {
            statusMessage = "PKCE コールバック検証に失敗しました"
            return
        }

        val (originCookies, hermesCookies) = collectAllOriginCookies()
        persistCapturedAuth(originCookies, hermesCookies, null)

        val app = application as HermesVoiceApplication
        statusMessage = "セッションを確定中…"
        lifecycleScope.launch {
            runCatching {
                app.hermesHttpClient.exchangeNativePkceCode(targetBaseUrl, code, pkce.verifier)
            }.onSuccess {
                verified = true
                statusMessage = "ログイン完了！"
                setResult(RESULT_OK)
                finish()
            }.onFailure { err ->
                statusMessage = "トークン取得失敗: ${err.message ?: "再試行してください"}"
            }
        }
    }

    private fun captureAndFinish() {
        val (originCookies, hermesCookies) = collectAllOriginCookies()
        val wv = webViewRef
        if (wv != null && isOnTargetHermesApp(currentUrl)) {
            if (!verified && !karakuriTokenMinted && !karakuriTokenMintInFlight) {
                persistCapturedAuth(originCookies, hermesCookies, null)
                mintKarakuriApiTokenInWebView(wv, finishOnFailure = true)
                return
            }
            wv.evaluateJavascript(
                "(function(){ return window.__HERMES_SESSION_TOKEN__ || ''; })();",
            ) { rawResult ->
                val pageToken = rawResult?.trim('"')?.takeIf { it.isNotBlank() && it != "null" }
                persistCapturedAuth(originCookies, hermesCookies, pageToken)
                setResult(RESULT_OK)
                finish()
            }
        } else {
            persistCapturedAuth(originCookies, hermesCookies, null)
            setResult(RESULT_OK)
            finish()
        }
    }

    private fun mintKarakuriApiTokenInWebView(view: WebView, finishOnFailure: Boolean = false) {
        if (karakuriTokenMintInFlight || karakuriTokenMinted) return
        karakuriTokenMintInFlight = true
        finishOnMintFailure = finishOnFailure
        statusMessage = "Karakuri API トークンを発行中…"

        val deviceName = Build.MODEL.orEmpty().trim().ifBlank { "Android" }
        val label = "Karakuri Voice ($deviceName)".take(100)
        val bodyJson = buildJsonObject { put("label", label) }.toString()
        val escapedBody = bodyJson
            .replace("\\", "\\\\")
            .replace("'", "\\'")

        val js = """
            (async function() {
              try {
                const meRes = await fetch('/v1/me', { credentials: 'same-origin' });
                if (!meRes.ok) {
                  window.$JS_BRIDGE_NAME.onKarakuriAuthResult(JSON.stringify({ ok: false, step: 'me', status: meRes.status }));
                  return;
                }
                const me = await meRes.json();
                const tokRes = await fetch('/v1/tokens', {
                  method: 'POST',
                  credentials: 'same-origin',
                  headers: { 'Content-Type': 'application/json' },
                  body: '$escapedBody'
                });
                if (!tokRes.ok) {
                  let errText = '';
                  try { errText = await tokRes.text(); } catch (_) {}
                  window.$JS_BRIDGE_NAME.onKarakuriAuthResult(JSON.stringify({ ok: false, step: 'tokens', status: tokRes.status, error: errText }));
                  return;
                }
                const data = await tokRes.json();
                const email = (data && data.item && data.item.email) || (me && (me.email || me.name || me.sub)) || '';
                window.$JS_BRIDGE_NAME.onKarakuriAuthResult(JSON.stringify({
                  ok: true,
                  token: (data && data.token) || '',
                  email: email
                }));
              } catch (e) {
                window.$JS_BRIDGE_NAME.onKarakuriAuthResult(JSON.stringify({ ok: false, step: 'exception', error: String(e) }));
              }
            })();
        """.trimIndent()

        view.evaluateJavascript(js, null)
    }

    private fun handleKarakuriTokenMintResult(payloadJson: String) {
        val activeUrl = webViewRef?.url.orEmpty().ifBlank { currentUrl }
        if (!isOnTargetHermesApp(activeUrl)) {
            karakuriTokenMintInFlight = false
            return
        }

        val obj = runCatching { json.parseToJsonElement(payloadJson).jsonObject }.getOrNull()
        val ok = obj?.get("ok")?.jsonPrimitive?.booleanOrNull == true
        val token = obj?.get("token")?.jsonPrimitive?.contentOrNull.orEmpty().trim()
        val email = obj?.get("email")?.jsonPrimitive?.contentOrNull.orEmpty().trim()
        val shouldFinishOnFailure = finishOnMintFailure
        finishOnMintFailure = false

        if (!ok || !token.startsWith("krk_")) {
            karakuriTokenMintInFlight = false
            val step = obj?.get("step")?.jsonPrimitive?.contentOrNull.orEmpty()
            val status = obj?.get("status")?.jsonPrimitive?.contentOrNull.orEmpty()
            if (shouldFinishOnFailure) {
                val (originCookies, hermesCookies) = collectAllOriginCookies()
                persistCapturedAuth(originCookies, hermesCookies, null)
                setResult(RESULT_OK)
                finish()
                return
            }
            statusMessage = if (step == "tokens" && status.isNotBlank()) {
                "トークン発行失敗 (HTTP $status)。ログイン後に「完了」を押してください"
            } else {
                "Karakuri にログイン後「完了」を押してください"
            }
            return
        }

        karakuriTokenMinted = true
        karakuriTokenMintInFlight = false
        val (originCookies, hermesCookies) = collectAllOriginCookies()
        val app = application as HermesVoiceApplication
        app.authStore.update { current ->
            current.copy(
                baseUrl = targetBaseUrl,
                authMode = AuthMode.API_TOKEN,
                apiToken = token,
                oauthSession = null,
                userLabel = email.ifBlank { "API Token" },
                cloudflareCookies = current.cloudflareCookies + originCookies,
                hermesCookies = current.hermesCookies + hermesCookies,
            )
        }

        statusMessage = "接続を確認中…"
        lifecycleScope.launch {
            val profilesOk = runCatching { app.hermesHttpClient.listProfiles(targetBaseUrl) }.isSuccess
            verified = profilesOk
            statusMessage = if (profilesOk) "ログイン完了！" else "トークン保存済（接続を確認してください）"
            setResult(RESULT_OK)
            finish()
        }
    }

    private fun persistCapturedAuth(
        originCookies: Map<String, String>,
        hermesCookies: Map<String, String>,
        pageToken: String?,
    ) {
        val app = application as HermesVoiceApplication
        val hasSessionCookie = hermesCookies.keys.any {
            it.equals("krk_session", ignoreCase = true) || it.endsWith("hermes_session_at", ignoreCase = true)
        }
        app.authStore.update { current ->
            val sameBase = current.baseUrl.equals(targetBaseUrl, ignoreCase = true)
            val nextMode = when {
                sameBase && current.authMode == AuthMode.API_TOKEN && !current.apiToken.isNullOrBlank() -> AuthMode.API_TOKEN
                hasSessionCookie -> AuthMode.COOKIE_SESSION
                sameBase && current.authMode == AuthMode.NATIVE_PKCE && current.oauthSession != null -> AuthMode.NATIVE_PKCE
                !pageToken.isNullOrBlank() -> AuthMode.SESSION_TOKEN
                else -> current.authMode
            }
            current.copy(
                baseUrl = targetBaseUrl,
                authMode = nextMode,
                oauthSession = if (nextMode == AuthMode.NATIVE_PKCE) current.oauthSession else null,
                cloudflareCookies = current.cloudflareCookies + originCookies,
                hermesCookies = current.hermesCookies + hermesCookies,
                sessionToken = pageToken ?: current.sessionToken,
            )
        }
    }

    private fun probeAuthenticatedStatus(view: WebView?) {
        val app = application as HermesVoiceApplication
        lifecycleScope.launch {
            val status = runCatching { app.hermesHttpClient.getStatus(targetBaseUrl) }.getOrNull()
            if (status == null) {
                statusMessage = "サーバー認証を待機中…"
                return@launch
            }

            isKarakuriServer = status.authFlows.contains("karakuri_oidc")

            if (isKarakuriServer) {
                if (!karakuriTokenMinted && !karakuriTokenMintInFlight && view != null) {
                    mintKarakuriApiTokenInWebView(view, finishOnFailure = false)
                    return@launch
                }
                val profilesOk = runCatching { app.hermesHttpClient.listProfiles(targetBaseUrl) }.isSuccess
                if (profilesOk) {
                    runCatching { app.hermesHttpClient.getAuthMe(targetBaseUrl) }.getOrNull()?.let { me ->
                        app.authStore.update { it.copy(userLabel = me.userId.ifBlank { me.provider }) }
                    }
                    verified = true
                    statusMessage = "ログイン完了！"
                    setResult(RESULT_OK)
                    finish()
                    return@launch
                }
                statusMessage = "Karakuri にログイン後「完了」を押してください"
                return@launch
            }

            if (!status.authRequired) {
                runCatching { app.hermesHttpClient.scrapeSessionToken(targetBaseUrl) }
                if (runCatching { app.hermesHttpClient.listProfiles(targetBaseUrl) }.isSuccess) {
                    verified = true
                    statusMessage = "ログイン完了！"
                    setResult(RESULT_OK)
                    finish()
                    return@launch
                }
            }

            val profilesOk = runCatching { app.hermesHttpClient.listProfiles(targetBaseUrl) }.isSuccess
            if (profilesOk) {
                runCatching { app.hermesHttpClient.getAuthMe(targetBaseUrl) }.getOrNull()?.let { me ->
                    app.authStore.update { it.copy(userLabel = me.userId.ifBlank { me.provider }) }
                }
                verified = true
                statusMessage = "ログイン完了！"
                setResult(RESULT_OK)
                finish()
                return@launch
            }

            // Cloudflare Access passed, now trigger Hermes native PKCE inside this authenticated WebView
            if (status.supportsNativePkce && !pkceAttempted && view != null) {
                pkceAttempted = true
                val pkce = PkceChallenge.generate()
                activePkce = pkce
                statusMessage = "Hermes 認証トークンを取得中…"
                view.loadUrl(pkce.buildAuthorizeUrl(targetBaseUrl, WEBVIEW_PKCE_CALLBACK))
            } else {
                statusMessage = "ログイン後「完了」を押してください"
            }
        }
    }

    override fun onDestroy() {
        webViewRef?.removeJavascriptInterface(JS_BRIDGE_NAME)
        webViewRef?.destroy()
        webViewRef = null
        super.onDestroy()
    }

    companion object {
        private const val EXTRA_BASE_URL = "extra_base_url"
        private const val WEBVIEW_PKCE_CALLBACK = "http://127.0.0.1:49153/callback"
        private const val JS_BRIDGE_NAME = "KarakuriAuthBridge"

        fun createIntent(context: Context, baseUrl: String): Intent {
            return Intent(context, HermesLoginActivity::class.java).apply {
                putExtra(EXTRA_BASE_URL, baseUrl)
            }
        }
    }
}
