package app.hermes.voiceassistant.hermes

import android.os.Build
import android.util.Base64
import android.util.Log
import app.hermes.voiceassistant.data.AuthMode
import app.hermes.voiceassistant.data.MobileOAuthSession
import app.hermes.voiceassistant.data.SecureAuthStore
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.longOrNull
import kotlinx.serialization.json.put
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import java.net.URI
import java.net.URLEncoder
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.concurrent.TimeUnit

sealed interface WsAuthCredential {
    data class Ticket(val ticket: String) : WsAuthCredential
    data class LegacyToken(val token: String) : WsAuthCredential
}

class HermesHttpClient(
    private val authStore: SecureAuthStore,
) {
    private val json = Json {
        ignoreUnknownKeys = true
        isLenient = true
    }

    private val refreshMutex = Mutex()
    private val random = SecureRandom()

    val okHttpClient: OkHttpClient = OkHttpClient.Builder()
        .followRedirects(false)
        .followSslRedirects(false)
        .connectTimeout(15, TimeUnit.SECONDS)
        .readTimeout(30, TimeUnit.SECONDS)
        .writeTimeout(15, TimeUnit.SECONDS)
        .pingInterval(20, TimeUnit.SECONDS)
        .build()

    suspend fun getStatus(baseUrl: String): ServerStatus = withContext(Dispatchers.IO) {
        val cleanBase = baseUrl.trimEnd('/')
        // 1. Try Karakuri /healthz first
        val healthReq = buildRequest("$cleanBase/healthz", includeHermesAuth = false).get().build()
        okHttpClient.newCall(healthReq).execute().use { res ->
            checkCloudflareIntercept(res)
            ingestSetCookies(res)
            if (res.isSuccessful) {
                val body = res.body?.string().orEmpty()
                val obj = runCatching { json.parseToJsonElement(body).jsonObject }.getOrNull()
                if (obj?.get("ok")?.jsonPrimitive?.booleanOrNull == true) {
                    return@withContext ServerStatus(
                        version = obj["version"]?.jsonPrimitive?.contentOrNull.orEmpty(),
                        gatewayRunning = true,
                        authRequired = true,
                        authFlows = listOf("karakuri_oidc", "native_pkce", "api_token"),
                    )
                }
            }
        }

        // 2. Fallback to legacy Hermes /api/status
        val url = "$cleanBase/api/status"
        val req = buildRequest(url, includeHermesAuth = false).get().build()
        okHttpClient.newCall(req).execute().use { res ->
            checkCloudflareIntercept(res)
            ingestSetCookies(res)
            if (!res.isSuccessful) {
                throw HermesAuthException("ステータス取得失敗 (HTTP ${res.code})", res.code)
            }
            val body = res.body?.string().orEmpty()
            val obj = json.parseToJsonElement(body).jsonObject
            ServerStatus(
                version = obj["version"]?.jsonPrimitive?.contentOrNull.orEmpty(),
                gatewayRunning = obj["gateway_running"]?.jsonPrimitive?.booleanOrNull ?: false,
                authRequired = obj["auth_required"]?.jsonPrimitive?.booleanOrNull ?: false,
                authFlows = obj["auth_flows"]?.jsonArray?.mapNotNull { it.jsonPrimitive.contentOrNull }
                    ?: emptyList(),
            )
        }
    }

    suspend fun getAuthProviders(baseUrl: String): List<AuthProviderInfo> = withContext(Dispatchers.IO) {
        val url = "${baseUrl.trimEnd('/')}/api/auth/providers"
        val req = buildRequest(url, includeHermesAuth = false).get().build()
        okHttpClient.newCall(req).execute().use { res ->
            checkCloudflareIntercept(res)
            ingestSetCookies(res)
            if (!res.isSuccessful) return@withContext emptyList()
            val body = res.body?.string().orEmpty()
            val obj = json.parseToJsonElement(body).jsonObject
            val arr = obj["providers"]?.jsonArray ?: return@withContext emptyList()
            arr.mapNotNull { el ->
                val p = el as? JsonObject ?: return@mapNotNull null
                AuthProviderInfo(
                    name = p["name"]?.jsonPrimitive?.contentOrNull.orEmpty(),
                    displayName = p["display_name"]?.jsonPrimitive?.contentOrNull.orEmpty(),
                    supportsPassword = p["supports_password"]?.jsonPrimitive?.booleanOrNull ?: false,
                )
            }
        }
    }

    suspend fun getAuthMe(baseUrl: String): AuthMeInfo = withContext(Dispatchers.IO) {
        val cleanBase = baseUrl.trimEnd('/')
        // Try Karakuri /v1/me first
        executeAuthenticated(cleanBase, "$cleanBase/v1/me") { it.get() }.use { res ->
            if (res.isSuccessful) {
                val body = res.body?.string().orEmpty()
                val obj = json.parseToJsonElement(body).jsonObject
                val email = obj["email"]?.jsonPrimitive?.contentOrNull.orEmpty()
                val sub = obj["sub"]?.jsonPrimitive?.contentOrNull.orEmpty()
                val name = obj["name"]?.jsonPrimitive?.contentOrNull.orEmpty()
                val via = obj["via"]?.jsonPrimitive?.contentOrNull.orEmpty()
                val label = email.ifBlank { name.ifBlank { sub } }
                if (label.isNotBlank()) {
                    authStore.update { it.copy(userLabel = label) }
                }
                return@withContext AuthMeInfo(
                    provider = via.ifBlank { "karakuri" },
                    userId = label,
                )
            }
            if (res.code == 401 || res.code == 403) {
                val detail = extractServerErrorMessage(res.body?.string().orEmpty())
                val suffix = if (detail != null) ": $detail" else ""
                throw HermesAuthException("認証確認に失敗しました (HTTP ${res.code}$suffix)", res.code, res.code == 401)
            }
        }

        executeAuthenticated(cleanBase, "$cleanBase/api/auth/me") { req ->
            req.get()
        }.use { res ->
            if (!res.isSuccessful) {
                throw HermesAuthException("認証確認に失敗しました (HTTP ${res.code})", res.code, res.code == 401)
            }
            val body = res.body?.string().orEmpty()
            val obj = json.parseToJsonElement(body).jsonObject
            AuthMeInfo(
                provider = obj["provider"]?.jsonPrimitive?.contentOrNull.orEmpty(),
                userId = obj["user_id"]?.jsonPrimitive?.contentOrNull.orEmpty(),
            )
        }
    }

    /**
     * Authenticates against Karakuri using a Personal API Token (`krk_...`) issued from Settings > General.
     */
    suspend fun loginWithApiToken(baseUrl: String, rawToken: String): AuthMeInfo = withContext(Dispatchers.IO) {
        val cleanBase = baseUrl.trimEnd('/')
        val cleanToken = rawToken.trim()
        if (cleanToken.isBlank()) {
            throw HermesAuthException("API トークンを入力してください", 400)
        }
        val req = buildRequest("$cleanBase/v1/me", includeHermesAuth = false)
            .header("Authorization", "Bearer $cleanToken")
            .get()
            .build()
        okHttpClient.newCall(req).execute().use { res ->
            checkCloudflareIntercept(res)
            ingestSetCookies(res)
            if (res.code == 401 || res.code == 403) {
                throw HermesAuthException("API トークンが無効か、許可されていないアカウントです", res.code, loginRequired = true)
            }
            if (!res.isSuccessful) {
                throw HermesAuthException("API トークンの確認に失敗しました (HTTP ${res.code})", res.code)
            }
            val obj = json.parseToJsonElement(res.body?.string().orEmpty()).jsonObject
            val email = obj["email"]?.jsonPrimitive?.contentOrNull.orEmpty()
            val name = obj["name"]?.jsonPrimitive?.contentOrNull.orEmpty()
            val sub = obj["sub"]?.jsonPrimitive?.contentOrNull.orEmpty()
            val label = email.ifBlank { name.ifBlank { sub } }
            authStore.update { state ->
                state.copy(
                    baseUrl = cleanBase,
                    authMode = AuthMode.API_TOKEN,
                    apiToken = cleanToken,
                    userLabel = label.ifBlank { "API Token" },
                )
            }
            AuthMeInfo(provider = "bearer", userId = label)
        }
    }

    /**
     * Scrapes window.__HERMES_SESSION_TOKEN__ from GET / when Dashboard runs behind Cloudflare Access
     * without requiring separate Hermes login or in legacy session-token mode.
     */
    suspend fun scrapeSessionToken(baseUrl: String): String? = withContext(Dispatchers.IO) {
        val url = "${baseUrl.trimEnd('/')}/"
        val req = buildRequest(url, includeHermesAuth = true).get().build()
        okHttpClient.newCall(req).execute().use { res ->
            checkCloudflareIntercept(res)
            ingestSetCookies(res)
            if (res.code in 300..399) {
                throw HermesAuthException("Karakuri へのログインが必要です", res.code, loginRequired = true)
            }
            if (!res.isSuccessful) return@withContext null
            val html = res.body?.string().orEmpty()
            val match = SESSION_TOKEN_REGEX.find(html)
            val token = match?.groupValues?.getOrNull(1)?.takeIf { it.isNotBlank() }
            if (token != null) {
                authStore.update { state ->
                    state.copy(
                        baseUrl = baseUrl.trimEnd('/'),
                        sessionToken = token,
                        authMode = if (state.authMode == AuthMode.NONE) AuthMode.SESSION_TOKEN else state.authMode,
                    )
                }
            }
            token
        }
    }

    /**
     * Exact hermes-console login flow:
     * 1. Attempts 3-step native password-to-PKCE flow if supported by the Dashboard.
     * 2. Falls back to POST /auth/password-login cookie session (hermes_session_at / hermes_session_rt).
     */
    suspend fun loginWithPassword(
        baseUrl: String,
        username: String,
        password: String,
    ): AuthMode = withContext(Dispatchers.IO) {
        val cleanBase = baseUrl.trimEnd('/')
        val status = runCatching { getStatus(cleanBase) }.getOrNull()

        if (status?.supportsNativePkce == true) {
            val pkceSuccess = runCatching {
                loginPasswordViaNativePkce(cleanBase, username, password)
            }.getOrElse { err ->
                if (err is CloudflareAuthRequiredException) throw err
                if (err is HermesAuthException && (err.statusCode == 401 || err.statusCode == 403 || err.statusCode == 429)) {
                    throw err
                }
                Log.w(TAG, "Native PKCE password flow failed (${err.javaClass.simpleName}), falling back to cookie login")
                false
            }
            if (pkceSuccess) return@withContext AuthMode.NATIVE_PKCE
        }

        // Fallback: Cookie session via POST /auth/password-login
        val payload = buildJsonObject {
            put("provider", "basic")
            put("username", username)
            put("password", password)
        }.toString()

        val req = buildRequest("$cleanBase/auth/password-login", includeHermesAuth = false)
            .post(payload.toRequestBody(JSON_MEDIA_TYPE))
            .build()

        okHttpClient.newCall(req).execute().use { res ->
            checkCloudflareIntercept(res)
            val cookies = extractHermesSessionCookies(res)
            ingestSetCookies(res)
            when (res.code) {
                401, 403 -> throw HermesAuthException("ユーザー名またはパスワードが正しくありません", res.code)
                429 -> throw HermesAuthException("ログイン試行が多すぎます。しばらく待ってください", res.code)
                404 -> throw HermesAuthException("パスワードログイン非対応のサーバーです", res.code)
            }
            if (!res.isSuccessful) {
                throw HermesAuthException("ログイン失敗 (HTTP ${res.code})", res.code)
            }
            val hasAt = cookies.keys.any { it.endsWith("hermes_session_at") }
            if (!hasAt) {
                throw HermesAuthException("セッションCookieを取得できませんでした", res.code)
            }
            authStore.update { state ->
                state.copy(
                    baseUrl = cleanBase,
                    authMode = AuthMode.COOKIE_SESSION,
                    hermesCookies = state.hermesCookies + cookies,
                    userLabel = username,
                )
            }
            AuthMode.COOKIE_SESSION
        }
    }

    private fun loginPasswordViaNativePkce(
        cleanBase: String,
        username: String,
        password: String,
    ): Boolean {
        val codeVerifier = randomBase64Url(32)
        val codeChallenge = sha256Base64Url(codeVerifier)
        val stateParam = randomBase64Url(24)
        val redirectUri = "http://127.0.0.1:49152/callback"

        val authorizeUrl = buildString {
            append("$cleanBase/auth/native/authorize")
            append("?provider=basic")
            append("&code_challenge=${urlEncode(codeChallenge)}")
            append("&code_challenge_method=S256")
            append("&redirect_uri=${urlEncode(redirectUri)}")
            append("&state=${urlEncode(stateParam)}")
        }

        val pkceCookies = LinkedHashMap<String, String>()
        val step1Req = buildRequest(authorizeUrl, includeHermesAuth = false).get().build()
        okHttpClient.newCall(step1Req).execute().use { res ->
            checkCloudflareIntercept(res)
            pkceCookies.putAll(extractHermesSessionCookies(res))
            if (res.code !in 200..399) return false
        }

        val step2Body = buildJsonObject {
            put("provider", "basic")
            put("username", username)
            put("password", password)
        }.toString()

        val step2Builder = buildRequest("$cleanBase/auth/password-login", includeHermesAuth = false)
            .post(step2Body.toRequestBody(JSON_MEDIA_TYPE))
        val mergedCookies = LinkedHashMap(authStore.currentState.cloudflareCookies).apply {
            putAll(pkceCookies)
        }
        if (mergedCookies.isNotEmpty()) {
            step2Builder.header("Cookie", mergedCookies.entries.joinToString("; ") { "${it.key}=${it.value}" })
        }

        val nextUrl = okHttpClient.newCall(step2Builder.build()).execute().use { res ->
            checkCloudflareIntercept(res)
            when (res.code) {
                401, 403 -> throw HermesAuthException("ユーザー名またはパスワードが正しくありません", res.code)
                429 -> throw HermesAuthException("ログイン試行が多すぎます", res.code)
                404 -> return false
            }
            if (!res.isSuccessful) return false
            val obj = json.parseToJsonElement(res.body?.string().orEmpty()).jsonObject
            obj["next"]?.jsonPrimitive?.contentOrNull ?: return false
        }

        val parsedCode = extractQueryParam(nextUrl, "code") ?: return false
        val parsedState = extractQueryParam(nextUrl, "state")
        if (parsedState != null && parsedState != stateParam) return false

        val session = exchangeNativePkceCodeSync(cleanBase, parsedCode, codeVerifier)
        authStore.update { state ->
            state.copy(
                baseUrl = cleanBase,
                authMode = AuthMode.NATIVE_PKCE,
                oauthSession = session,
                userLabel = session.userId.ifBlank { username },
            )
        }
        return true
    }

    suspend fun exchangeNativePkceCode(
        baseUrl: String,
        code: String,
        codeVerifier: String,
    ): MobileOAuthSession = withContext(Dispatchers.IO) {
        val cleanBase = baseUrl.trimEnd('/')
        val session = exchangeNativePkceCodeSync(cleanBase, code, codeVerifier)
        authStore.update { state ->
            state.copy(
                baseUrl = cleanBase,
                authMode = AuthMode.NATIVE_PKCE,
                oauthSession = session,
                apiToken = null,
                userLabel = session.userId.ifBlank { session.provider },
            )
        }
        session
    }

    suspend fun revokeTokenBestEffort(baseUrl: String, tokenId: String) = withContext(Dispatchers.IO) {
        val cleanBase = baseUrl.trimEnd('/')
        val cleanId = tokenId.trim()
        if (cleanBase.isBlank() || cleanId.isBlank()) return@withContext
        runCatching {
            val req = buildRequest("$cleanBase/v1/tokens/${urlEncode(cleanId)}", includeHermesAuth = true)
                .delete()
                .build()
            okHttpClient.newCall(req).execute().use { /* best-effort */ }
        }
    }

    private fun exchangeNativePkceCodeSync(
        cleanBase: String,
        code: String,
        codeVerifier: String,
    ): MobileOAuthSession {
        val deviceModel = Build.MODEL?.trim().orEmpty().ifBlank { "Android" }
        val tokenLabel = "Karakuri Voice ($deviceModel)".take(100)
        val payload = buildJsonObject {
            put("code", code)
            put("code_verifier", codeVerifier)
            put("label", tokenLabel)
        }.toString()
        val req = buildRequest("$cleanBase/auth/native/token", includeHermesAuth = false)
            .post(payload.toRequestBody(JSON_MEDIA_TYPE))
            .build()
        okHttpClient.newCall(req).execute().use { res ->
            checkCloudflareIntercept(res)
            if (!res.isSuccessful) {
                val detail = extractServerErrorMessage(res.body?.string().orEmpty())
                val suffix = if (detail != null) ": $detail" else ""
                throw HermesAuthException("トークン交換に失敗しました (HTTP ${res.code}$suffix)", res.code)
            }
            val obj = json.parseToJsonElement(res.body?.string().orEmpty()).jsonObject
            val accessToken = obj["access_token"]?.jsonPrimitive?.contentOrNull
                ?: throw HermesAuthException("access_token が含まれていません", res.code)
            return MobileOAuthSession(
                accessToken = accessToken,
                refreshToken = obj["refresh_token"]?.jsonPrimitive?.contentOrNull,
                expiresAt = obj["expires_at"]?.jsonPrimitive?.longOrNull ?: 0L,
                provider = obj["provider"]?.jsonPrimitive?.contentOrNull.orEmpty(),
                userId = obj["user_id"]?.jsonPrimitive?.contentOrNull.orEmpty(),
                baseUrl = cleanBase,
                tokenId = obj["token_id"]?.jsonPrimitive?.contentOrNull,
            )
        }
    }

    suspend fun refreshOAuthIfNeeded(baseUrl: String, force: Boolean = false) {
        val state = authStore.currentState
        if (state.authMode != AuthMode.NATIVE_PKCE) return
        val session = state.oauthSession ?: return
        val refreshToken = session.refreshToken?.takeIf { it.isNotBlank() } ?: return
        val nowSec = System.currentTimeMillis() / 1000L
        if (!force && session.expiresAt > 0L && nowSec < session.expiresAt - 60L) return

        refreshMutex.withLock {
            val latest = authStore.currentState.oauthSession ?: return
            val latestNow = System.currentTimeMillis() / 1000L
            if (!force && latest.expiresAt > 0L && latestNow < latest.expiresAt - 60L) return

            withContext(Dispatchers.IO) {
                val cleanBase = baseUrl.trimEnd('/')
                val payload = buildJsonObject {
                    put("refresh_token", latest.refreshToken ?: refreshToken)
                    if (latest.provider.isNotBlank()) put("provider", latest.provider)
                }.toString()
                val req = buildRequest("$cleanBase/auth/native/refresh", includeHermesAuth = false)
                    .post(payload.toRequestBody(JSON_MEDIA_TYPE))
                    .build()

                okHttpClient.newCall(req).execute().use { res ->
                    checkCloudflareIntercept(res)
                    if (res.code == 401) {
                        authStore.update { it.copy(oauthSession = null, authMode = AuthMode.NONE) }
                        throw HermesAuthException("セッション期限切れです。再ログインしてください", 401, loginRequired = true)
                    }
                    if (!res.isSuccessful) {
                        throw HermesAuthException("トークン更新に失敗しました (HTTP ${res.code})", res.code)
                    }
                    val obj = json.parseToJsonElement(res.body?.string().orEmpty()).jsonObject
                    val newAccess = obj["access_token"]?.jsonPrimitive?.contentOrNull
                        ?: throw HermesAuthException("更新応答に access_token がありません", res.code)
                    val refreshed = MobileOAuthSession(
                        accessToken = newAccess,
                        refreshToken = obj["refresh_token"]?.jsonPrimitive?.contentOrNull ?: latest.refreshToken,
                        expiresAt = obj["expires_at"]?.jsonPrimitive?.longOrNull ?: latest.expiresAt,
                        provider = obj["provider"]?.jsonPrimitive?.contentOrNull ?: latest.provider,
                        userId = obj["user_id"]?.jsonPrimitive?.contentOrNull ?: latest.userId,
                        baseUrl = cleanBase,
                    )
                    authStore.update { it.copy(oauthSession = refreshed) }
                }
            }
        }
    }

    suspend fun mintWsTicket(baseUrl: String): WsAuthCredential = withContext(Dispatchers.IO) {
        val cleanBase = baseUrl.trimEnd('/')
        executeAuthenticated(cleanBase, "$cleanBase/api/auth/ws-ticket") { req ->
            req.post("".toRequestBody(JSON_MEDIA_TYPE))
        }.use { res ->
            if (res.isSuccessful) {
                val obj = json.parseToJsonElement(res.body?.string().orEmpty()).jsonObject
                val ticket = obj["ticket"]?.jsonPrimitive?.contentOrNull
                    ?: throw HermesAuthException("ws-ticket の取得に失敗しました", res.code)
                return@withContext WsAuthCredential.Ticket(ticket)
            }
            if (res.code == 404 || res.code == 405) {
                val token = authStore.currentState.sessionToken ?: scrapeSessionToken(cleanBase)
                if (!token.isNullOrBlank()) {
                    return@withContext WsAuthCredential.LegacyToken(token)
                }
            }
            if (res.code == 401 || res.code == 403) {
                // Try scraping page session token once if behind Cloudflare Access with no separate Hermes auth
                val scraped = runCatching { scrapeSessionToken(cleanBase) }.getOrNull()
                if (!scraped.isNullOrBlank()) {
                    return@withContext retryMintWsTicketWithToken(cleanBase, scraped)
                }
                throw HermesAuthException("認証が必要です。設定画面からログインしてください", res.code, loginRequired = true)
            }
            throw HermesAuthException("WebSocket 認証チケット取得失敗 (HTTP ${res.code})", res.code)
        }
    }

    private fun retryMintWsTicketWithToken(cleanBase: String, scrapedToken: String): WsAuthCredential {
        val req = buildRequest("$cleanBase/api/auth/ws-ticket", includeHermesAuth = true)
            .header("X-Hermes-Session-Token", scrapedToken)
            .post("".toRequestBody(JSON_MEDIA_TYPE))
            .build()
        okHttpClient.newCall(req).execute().use { res ->
            checkCloudflareIntercept(res)
            if (res.isSuccessful) {
                val obj = json.parseToJsonElement(res.body?.string().orEmpty()).jsonObject
                val ticket = obj["ticket"]?.jsonPrimitive?.contentOrNull
                if (!ticket.isNullOrBlank()) return WsAuthCredential.Ticket(ticket)
            }
        }
        return WsAuthCredential.LegacyToken(scrapedToken)
    }

    @Volatile
    private var cachedProfileLabels: Map<String, String> = emptyMap()

    @Volatile
    private var cachedMainBotId: String = ""

    fun cachedProfileDisplayName(profileParam: String): String? {
        val key = if (profileParam == "default") "" else profileParam.trim()
        return cachedProfileLabels[key] ?: if (key.isEmpty() && cachedMainBotId.isNotBlank()) cachedProfileLabels[cachedMainBotId] else null
    }

    suspend fun resolveTargetBotId(baseUrl: String, profileParam: String): Pair<String, String> {
        val requested = if (profileParam == "default") "" else profileParam.trim()
        if (cachedProfileLabels.isEmpty()) {
            runCatching { listProfiles(baseUrl) }
        }
        val targetId = when {
            requested.isNotBlank() -> requested
            cachedMainBotId.isNotBlank() -> cachedMainBotId
            else -> cachedProfileLabels.keys.firstOrNull { it.isNotBlank() }.orEmpty()
        }
        val display = cachedProfileLabels[targetId] ?: cachedProfileLabels[""] ?: targetId.ifBlank { "メイン" }
        return targetId to display
    }

    suspend fun listProfiles(baseUrl: String): List<HermesProfile> = withContext(Dispatchers.IO) {
        val cleanBase = baseUrl.trimEnd('/')

        // 1. Try Karakuri /v1/bots + /v1/settings
        executeAuthenticated(cleanBase, "$cleanBase/v1/bots") { it.get() }.use { botsRes ->
            if (botsRes.isSuccessful) {
                val botsBody = botsRes.body?.string().orEmpty()
                val botsArr = runCatching { json.parseToJsonElement(botsBody).jsonArray }.getOrNull()
                if (botsArr != null) {
                    val mainBotId = runCatching {
                        executeAuthenticated(cleanBase, "$cleanBase/v1/settings") { it.get() }.use { sRes ->
                            if (sRes.isSuccessful) {
                                val sObj = json.parseToJsonElement(sRes.body?.string().orEmpty()).jsonObject
                                sObj["mainBotId"]?.jsonPrimitive?.contentOrNull.orEmpty()
                            } else {
                                ""
                            }
                        }
                    }.getOrDefault("")

                    val resolvedMain = mainBotId.ifBlank {
                        (botsArr.firstOrNull() as? JsonObject)?.get("id")?.jsonPrimitive?.contentOrNull.orEmpty()
                    }
                    cachedMainBotId = resolvedMain

                    val list = botsArr.mapNotNull { el ->
                        val b = el as? JsonObject ?: return@mapNotNull null
                        val id = b["id"]?.jsonPrimitive?.contentOrNull ?: return@mapNotNull null
                        val name = b["name"]?.jsonPrimitive?.contentOrNull.orEmpty().ifBlank { id }
                        val fullModelId = b["modelId"]?.jsonPrimitive?.contentOrNull.orEmpty()
                        HermesProfile(
                            name = id,
                            displayName = name,
                            isDefault = (id == resolvedMain),
                            model = fullModelId,
                            provider = fullModelId.substringBefore('/', ""),
                            description = b["description"]?.jsonPrimitive?.contentOrNull.orEmpty(),
                        )
                    }
                    val labels = LinkedHashMap<String, String>()
                    for (p in list) {
                        labels[p.name] = p.displayName
                        if (p.isDefault) labels[""] = p.displayName
                    }
                    cachedProfileLabels = labels
                    return@withContext list
                }
            } else if (botsRes.code == 401 || botsRes.code == 403) {
                val detail = extractServerErrorMessage(botsRes.body?.string().orEmpty())
                val suffix = if (detail != null) ": $detail" else ""
                throw HermesAuthException("Bot 一覧取得失敗 (HTTP ${botsRes.code}$suffix)", botsRes.code, botsRes.code == 401)
            }
        }

        // 2. Fallback to legacy Hermes /api/profiles
        executeAuthenticated(cleanBase, "$cleanBase/api/profiles") { it.get() }.use { res ->
            if (!res.isSuccessful) {
                throw HermesAuthException("プロファイル一覧取得失敗 (HTTP ${res.code})", res.code, res.code == 401)
            }
            val body = res.body?.string().orEmpty()
            val obj = json.parseToJsonElement(body).jsonObject
            val arr = obj["profiles"]?.jsonArray ?: return@withContext emptyList()
            val list = arr.mapNotNull { el ->
                val p = el as? JsonObject ?: return@mapNotNull null
                val name = p["name"]?.jsonPrimitive?.contentOrNull ?: return@mapNotNull null
                HermesProfile(
                    name = name,
                    displayName = p["display_name"]?.jsonPrimitive?.contentOrNull.orEmpty().ifBlank { name },
                    isDefault = p["is_default"]?.jsonPrimitive?.booleanOrNull ?: (name == "default"),
                    model = p["model"]?.jsonPrimitive?.contentOrNull.orEmpty(),
                    provider = p["provider"]?.jsonPrimitive?.contentOrNull.orEmpty(),
                    description = p["description"]?.jsonPrimitive?.contentOrNull.orEmpty(),
                )
            }
            cachedProfileLabels = list.associate { it.effectiveProfileParam to it.displayName.ifBlank { it.name } }
            list
        }
    }

    suspend fun getModelOptions(
        baseUrl: String,
        profileName: String = "",
    ): List<HermesProviderOption> = withContext(Dispatchers.IO) {
        val cleanBase = baseUrl.trimEnd('/')

        // 1. Try Karakuri /v1/models
        executeAuthenticated(cleanBase, "$cleanBase/v1/models") { it.get() }.use { modelsRes ->
            if (modelsRes.isSuccessful) {
                val modelsBody = modelsRes.body?.string().orEmpty()
                val modelsArr = runCatching { json.parseToJsonElement(modelsBody).jsonArray }.getOrNull()
                if (modelsArr != null) {
                    val grouped = LinkedHashMap<String, MutableList<Pair<String, Boolean>>>()
                    for (el in modelsArr) {
                        val m = el as? JsonObject ?: continue
                        val id = m["id"]?.jsonPrimitive?.contentOrNull ?: continue
                        val providerId = m["providerId"]?.jsonPrimitive?.contentOrNull.orEmpty()
                            .ifBlank { id.substringBefore('/', "default") }
                        val reasoning = m["reasoning"]?.jsonPrimitive?.booleanOrNull ?: false
                        grouped.getOrPut(providerId) { ArrayList() }.add(id to reasoning)
                    }
                    return@withContext grouped.entries.mapIndexed { idx, (providerId, items) ->
                        HermesProviderOption(
                            slug = providerId,
                            name = providerId,
                            isCurrent = idx == 0,
                            authenticated = true,
                            models = items.map { it.first },
                            capabilities = items.associate { (id, reasoning) ->
                                id to HermesModelCapability(reasoning = reasoning, fast = false)
                            },
                        )
                    }
                }
            } else if (modelsRes.code == 401 || modelsRes.code == 403) {
                val detail = extractServerErrorMessage(modelsRes.body?.string().orEmpty())
                val suffix = if (detail != null) ": $detail" else ""
                throw HermesAuthException("モデル一覧取得失敗 (HTTP ${modelsRes.code}$suffix)", modelsRes.code, modelsRes.code == 401)
            }
        }

        // 2. Fallback to legacy Hermes /api/model/options
        val url = buildString {
            append("$cleanBase/api/model/options?explicit_only=1")
            if (profileName.isNotBlank() && profileName != "default") {
                append("&profile=${urlEncode(profileName)}")
            }
        }
        executeAuthenticated(cleanBase, url) { it.get() }.use { res ->
            if (!res.isSuccessful) {
                throw HermesAuthException("モデル一覧取得失敗 (HTTP ${res.code})", res.code, res.code == 401)
            }
            val body = res.body?.string().orEmpty()
            val obj = json.parseToJsonElement(body).jsonObject
            val providersEl = obj["providers"] ?: return@withContext emptyList()
            when (providersEl) {
                is JsonArray -> providersEl.mapNotNull { parseProviderObject(it as? JsonObject) }
                is JsonObject -> providersEl.entries.mapNotNull { (slug, value) ->
                    parseProviderObject(value as? JsonObject, fallbackSlug = slug)
                }
                else -> emptyList()
            }
        }
    }

    suspend fun getModelInfo(
        baseUrl: String,
        profileName: String = "",
    ): HermesModelInfo = withContext(Dispatchers.IO) {
        val cleanBase = baseUrl.trimEnd('/')
        val url = buildString {
            append("$cleanBase/api/model/info")
            if (profileName.isNotBlank() && profileName != "default") {
                append("?profile=${urlEncode(profileName)}")
            }
        }
        executeAuthenticated(cleanBase, url) { it.get() }.use { res ->
            if (!res.isSuccessful) return@withContext HermesModelInfo()
            val obj = json.parseToJsonElement(res.body?.string().orEmpty()).jsonObject
            HermesModelInfo(
                model = obj["model"]?.jsonPrimitive?.contentOrNull.orEmpty(),
                provider = obj["provider"]?.jsonPrimitive?.contentOrNull.orEmpty(),
            )
        }
    }

    private fun parseProviderObject(
        obj: JsonObject?,
        fallbackSlug: String = "",
    ): HermesProviderOption? {
        if (obj == null) return null
        val slug = obj["slug"]?.jsonPrimitive?.contentOrNull ?: fallbackSlug
        if (slug.isBlank()) return null
        val models = obj["models"]?.jsonArray?.mapNotNull { it.jsonPrimitive.contentOrNull } ?: emptyList()
        val caps = LinkedHashMap<String, HermesModelCapability>()
        (obj["capabilities"] as? JsonObject)?.forEach { (modelId, capEl) ->
            val capObj = capEl as? JsonObject ?: return@forEach
            caps[modelId] = HermesModelCapability(
                reasoning = capObj["reasoning"]?.jsonPrimitive?.booleanOrNull ?: false,
                fast = capObj["fast"]?.jsonPrimitive?.booleanOrNull ?: false,
            )
        }
        return HermesProviderOption(
            slug = slug,
            name = obj["name"]?.jsonPrimitive?.contentOrNull.orEmpty().ifBlank { slug },
            isCurrent = obj["is_current"]?.jsonPrimitive?.booleanOrNull ?: false,
            authenticated = obj["authenticated"]?.jsonPrimitive?.booleanOrNull ?: false,
            models = models,
            capabilities = caps,
        )
    }

    private suspend fun executeAuthenticated(
        cleanBase: String,
        url: String,
        customize: (Request.Builder) -> Request.Builder,
    ): Response {
        refreshOAuthIfNeeded(cleanBase, force = false)
        val firstReq = customize(buildRequest(url, includeHermesAuth = true)).build()
        val firstRes = okHttpClient.newCall(firstReq).execute()
        checkCloudflareIntercept(firstRes)
        ingestSetCookies(firstRes)

        if (firstRes.code == 401 && authStore.currentState.authMode == AuthMode.NATIVE_PKCE) {
            firstRes.close()
            refreshOAuthIfNeeded(cleanBase, force = true)
            val retryReq = customize(buildRequest(url, includeHermesAuth = true)).build()
            val retryRes = okHttpClient.newCall(retryReq).execute()
            checkCloudflareIntercept(retryRes)
            ingestSetCookies(retryRes)
            return retryRes
        }
        return firstRes
    }

    fun buildRequest(url: String, includeHermesAuth: Boolean): Request.Builder {
        val state = authStore.currentState
        val builder = Request.Builder()
            .url(url)
            .header("Accept", "application/json")

        if (state.hasCloudflareServiceToken) {
            builder.header("CF-Access-Client-Id", state.cfAccessClientId!!)
            builder.header("CF-Access-Client-Secret", state.cfAccessClientSecret!!)
        }

        val cookies = LinkedHashMap<String, String>()
        cookies.putAll(state.cloudflareCookies)
        if (includeHermesAuth) {
            when (state.authMode) {
                AuthMode.API_TOKEN -> {
                    state.apiToken?.takeIf { it.isNotBlank() }?.let { token ->
                        builder.header("Authorization", "Bearer $token")
                    }
                    cookies.putAll(state.hermesCookies)
                }
                AuthMode.NATIVE_PKCE -> {
                    state.oauthSession?.accessToken?.takeIf { it.isNotBlank() }?.let { token ->
                        builder.header("Authorization", "Bearer $token")
                    }
                    cookies.putAll(state.hermesCookies)
                }
                AuthMode.COOKIE_SESSION -> {
                    cookies.putAll(state.hermesCookies)
                    state.sessionToken?.takeIf { it.isNotBlank() }?.let { token ->
                        builder.header("X-Hermes-Session-Token", token)
                    }
                }
                AuthMode.SESSION_TOKEN -> {
                    state.sessionToken?.takeIf { it.isNotBlank() }?.let { token ->
                        builder.header("X-Hermes-Session-Token", token)
                    }
                    cookies.putAll(state.hermesCookies)
                }
                AuthMode.NONE -> {
                    state.apiToken?.takeIf { it.isNotBlank() }?.let { token ->
                        builder.header("Authorization", "Bearer $token")
                    }
                    cookies.putAll(state.hermesCookies)
                    state.sessionToken?.takeIf { it.isNotBlank() }?.let { token ->
                        builder.header("X-Hermes-Session-Token", token)
                    }
                }
            }
        }
        if (cookies.isNotEmpty()) {
            builder.header("Cookie", cookies.entries.joinToString("; ") { "${it.key}=${it.value}" })
            if (cookies.containsKey("krk_session")) {
                extractOrigin(url)?.let { builder.header("Origin", it) }
            }
        }
        return builder
    }

    fun buildKarakuriVoiceWsRequest(baseUrl: String): Request {
        val cleanBase = baseUrl.trimEnd('/')
        val wsBase = when {
            cleanBase.startsWith("https://") -> "wss://" + cleanBase.removePrefix("https://")
            cleanBase.startsWith("http://") -> "ws://" + cleanBase.removePrefix("http://")
            else -> "wss://$cleanBase"
        }
        return buildWebSocketUpgradeRequest("$wsBase/v1/voice", originBaseUrl = cleanBase)
    }

    fun buildWebSocketUpgradeRequest(wsUrl: String, originBaseUrl: String? = null): Request {
        val state = authStore.currentState
        val builder = Request.Builder().url(wsUrl)
        if (state.hasCloudflareServiceToken) {
            builder.header("CF-Access-Client-Id", state.cfAccessClientId!!)
            builder.header("CF-Access-Client-Secret", state.cfAccessClientSecret!!)
        }
        val bearer = when {
            !state.apiToken.isNullOrBlank() -> state.apiToken
            state.authMode == AuthMode.NATIVE_PKCE -> state.oauthSession?.accessToken
            else -> null
        }
        if (!bearer.isNullOrBlank()) {
            builder.header("Authorization", "Bearer $bearer")
        }
        val combinedCookies = state.combinedCookieHeader()
        if (!combinedCookies.isNullOrBlank()) {
            builder.header("Cookie", combinedCookies)
        }
        val origin = originBaseUrl?.takeIf { it.isNotBlank() } ?: extractHttpOriginFromWs(wsUrl)
        if (!origin.isNullOrBlank()) {
            builder.header("Origin", origin)
        }
        return builder.build()
    }

    private fun checkCloudflareIntercept(res: Response) {
        if (res.code in 300..399) {
            val location = res.header("Location").orEmpty()
            if (isCloudflareAccessUrl(location)) {
                res.close()
                throw CloudflareAuthRequiredException(
                    message = "Cloudflare Access の再ログインが必要です",
                    redirectUrl = location,
                )
            }
        }
        val contentType = res.header("Content-Type").orEmpty()
        if (contentType.contains("text/html", ignoreCase = true) && res.code in listOf(401, 403)) {
            val peek = res.peekBody(2048).string()
            if (peek.contains("cdn-cgi/access", ignoreCase = true) ||
                peek.contains("cloudflareaccess", ignoreCase = true)
            ) {
                res.close()
                throw CloudflareAuthRequiredException("Cloudflare Access の認証が必要です")
            }
        }
    }

    private fun ingestSetCookies(res: Response) {
        val headers = res.headers("Set-Cookie")
        if (headers.isEmpty()) return
        val hermesUpdates = LinkedHashMap<String, String>()
        val cfUpdates = LinkedHashMap<String, String>()

        for (header in headers) {
            HERMES_COOKIE_REGEX.find(header)?.let { m ->
                hermesUpdates[m.groupValues[1]] = m.groupValues[2]
            }
            CF_COOKIE_REGEX.find(header)?.let { m ->
                cfUpdates[m.groupValues[1]] = m.groupValues[2]
            }
        }
        if (hermesUpdates.isNotEmpty() || cfUpdates.isNotEmpty()) {
            authStore.update { state ->
                state.copy(
                    cloudflareCookies = state.cloudflareCookies + cfUpdates,
                    hermesCookies = state.hermesCookies + hermesUpdates,
                )
            }
        }
    }

    private fun extractHermesSessionCookies(res: Response): Map<String, String> {
        val result = LinkedHashMap<String, String>()
        for (header in res.headers("Set-Cookie")) {
            HERMES_COOKIE_REGEX.find(header)?.let { m ->
                result[m.groupValues[1]] = m.groupValues[2]
            }
        }
        return result
    }

    private fun randomBase64Url(bytesCount: Int): String {
        val bytes = ByteArray(bytesCount)
        random.nextBytes(bytes)
        return Base64.encodeToString(bytes, Base64.URL_SAFE or Base64.NO_WRAP or Base64.NO_PADDING)
    }

    private fun sha256Base64Url(input: String): String {
        val digest = MessageDigest.getInstance("SHA-256").digest(input.toByteArray(Charsets.US_ASCII))
        return Base64.encodeToString(digest, Base64.URL_SAFE or Base64.NO_WRAP or Base64.NO_PADDING)
    }

    private fun extractServerErrorMessage(body: String): String? {
        if (body.isBlank()) return null
        val obj = runCatching { json.parseToJsonElement(body).jsonObject }.getOrNull() ?: return null
        val nested = (obj["error"] as? JsonObject)?.get("message")?.jsonPrimitive?.contentOrNull
        if (!nested.isNullOrBlank()) return nested
        return obj["message"]?.jsonPrimitive?.contentOrNull?.takeIf { it.isNotBlank() }
            ?: obj["detail"]?.jsonPrimitive?.contentOrNull?.takeIf { it.isNotBlank() }
    }

    private fun extractOrigin(url: String): String? = runCatching {
        val u = URI(url)
        val scheme = u.scheme ?: return@runCatching null
        val host = u.host ?: return@runCatching null
        val port = if (u.port > 0) ":${u.port}" else ""
        "$scheme://$host$port"
    }.getOrNull()

    private fun extractHttpOriginFromWs(wsUrl: String): String? {
        val httpUrl = when {
            wsUrl.startsWith("wss://") -> "https://" + wsUrl.removePrefix("wss://")
            wsUrl.startsWith("ws://") -> "http://" + wsUrl.removePrefix("ws://")
            else -> wsUrl
        }
        return extractOrigin(httpUrl)
    }

    private fun urlEncode(value: String): String = URLEncoder.encode(value, "UTF-8")

    private fun extractQueryParam(url: String, key: String): String? {
        val query = url.substringAfter('?', "")
        if (query.isEmpty()) return null
        return query.split('&')
            .mapNotNull { part ->
                val idx = part.indexOf('=')
                if (idx <= 0) null else part.substring(0, idx) to part.substring(idx + 1)
            }
            .firstOrNull { it.first == key }
            ?.second
    }

    companion object {
        private const val TAG = "HermesHttpClient"
        private val JSON_MEDIA_TYPE = "application/json; charset=utf-8".toMediaType()
        private val SESSION_TOKEN_REGEX = Regex("""window\.__HERMES_SESSION_TOKEN__\s*=\s*"([^"]+)"""")
        private val HERMES_COOKIE_REGEX = Regex("""(krk_session|(?:__Host-|__Secure-)?hermes_session_(?:at|rt|pkce|provider))=([^;,\s]*)""")
        private val CF_COOKIE_REGEX = Regex("""(CF_Authorization|CF_AppSession)=([^;,\s]*)""")

        fun isCloudflareAccessUrl(url: String): Boolean {
            return url.contains("cdn-cgi/access", ignoreCase = true) ||
                url.contains("cloudflareaccess.com", ignoreCase = true)
        }

        fun parseCookieString(cookieHeader: String): Pair<Map<String, String>, Map<String, String>> {
            val originCookies = LinkedHashMap<String, String>()
            val hermes = LinkedHashMap<String, String>()
            for (part in cookieHeader.split(';')) {
                val trimmed = part.trim()
                val idx = trimmed.indexOf('=')
                if (idx <= 0) continue
                val name = trimmed.substring(0, idx).trim()
                val value = trimmed.substring(idx + 1).trim()
                if (name.equals("krk_session", ignoreCase = true) || name.contains("hermes_session_", ignoreCase = true)) {
                    hermes[name] = value
                } else {
                    originCookies[name] = value
                }
            }
            return originCookies to hermes
        }
    }
}
