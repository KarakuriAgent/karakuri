package app.hermes.voiceassistant.hermes

import android.util.Log
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import java.net.URLEncoder
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicInteger

/**
 * Pure JSON-RPC 2.0 payload builder and event parser matching hermes-console's TuiGatewayClient.
 */
object HermesJsonRpcCodec {

    private val json = Json {
        ignoreUnknownKeys = true
        isLenient = true
    }

    fun buildWsUrl(baseUrl: String, credential: WsAuthCredential): String {
        val clean = baseUrl.trimEnd('/')
        val wsBase = when {
            clean.startsWith("https://") -> "wss://${clean.removePrefix("https://")}"
            clean.startsWith("http://") -> "ws://${clean.removePrefix("http://")}"
            else -> "wss://$clean"
        }
        return when (credential) {
            is WsAuthCredential.Ticket -> "$wsBase/api/ws?ticket=${URLEncoder.encode(credential.ticket, "UTF-8")}"
            is WsAuthCredential.LegacyToken -> "$wsBase/api/ws?token=${URLEncoder.encode(credential.token, "UTF-8")}"
        }
    }

    fun buildRpcRequest(id: Int, method: String, params: JsonObject): String {
        return buildJsonObject {
            put("jsonrpc", "2.0")
            put("id", id)
            put("method", method)
            put("params", params)
        }.toString()
    }

    const val BOT_CHAT_TITLE = "Bot Chat"

    fun buildCreateSessionParams(
        canonical: Boolean,
        profileName: String,
        modelId: String,
        providerSlug: String,
        reasoningEffort: String,
        title: String? = null,
        hidden: Boolean = false,
        followProfileConfig: Boolean = false,
        includeFollowProfileConfig: Boolean = true,
        requestId: String = "sub-${UUID.randomUUID()}",
    ): JsonObject = buildJsonObject {
        if (canonical) {
            put("source", "gui")
            put("request_id", requestId)
        } else {
            put("source", "desktop")
            put("close_on_disconnect", false)
        }
        if (profileName.isNotBlank() && profileName != "default") {
            put("profile", profileName)
        }
        if (!title.isNullOrBlank()) {
            put("title", title)
        }
        put("hidden", hidden)
        if (includeFollowProfileConfig) {
            put("follow_profile_config", followProfileConfig)
        }
        if (modelId.isNotBlank() && modelId != "hermes-agent") {
            put("model", modelId)
        }
        if (providerSlug.isNotBlank()) {
            put("provider", providerSlug)
        }
        if (reasoningEffort.isNotBlank()) {
            if (canonical) {
                put("reasoning", reasoningEffort)
            } else {
                put("reasoning_effort", reasoningEffort)
            }
        }
    }

    fun buildResumeSessionParams(
        sessionId: String,
        profileName: String = "",
        omitMessages: Boolean = true,
        deferHistory: Boolean = true,
    ): JsonObject = buildJsonObject {
        put("session_id", sessionId)
        put("source", "desktop")
        if (profileName.isNotBlank() && profileName != "default") {
            put("profile", profileName)
        }
        if (omitMessages) put("omit_messages", true)
        if (deferHistory) put("defer_history", true)
    }

    fun extractCanonicalBotChatIdFromProfiles(
        result: JsonElement?,
        profileName: String,
    ): String? {
        val profiles = (result as? JsonObject)?.get("profiles") as? JsonArray ?: return null
        val targetOwner = profileName.trim().ifBlank { "default" }
        val matched = profiles.mapNotNull { it as? JsonObject }.firstOrNull { p ->
            val name = p["name"]?.jsonPrimitive?.contentOrNull.orEmpty()
            val isDefault = p["is_default"]?.jsonPrimitive?.booleanOrNull ?: false
            name == targetOwner || (targetOwner == "default" && isDefault)
        } ?: return null

        val canonical = matched["canonical_session"] as? JsonObject
        val resolved = canonical?.get("resolved_id")?.jsonPrimitive?.contentOrNull?.takeIf { it.isNotBlank() }
        val id = canonical?.get("id")?.jsonPrimitive?.contentOrNull?.takeIf { it.isNotBlank() }
        return resolved ?: id
    }

    fun extractBotChatIdFromSessionList(result: JsonElement?): String? {
        val sessions = (result as? JsonObject)?.get("sessions") as? JsonArray ?: return null
        for (el in sessions) {
            val row = el as? JsonObject ?: continue
            val title = row["title"]?.jsonPrimitive?.contentOrNull.orEmpty()
            if (title != BOT_CHAT_TITLE) continue
            val resolved = row["resolved_id"]?.jsonPrimitive?.contentOrNull?.takeIf { it.isNotBlank() }
            val id = row["id"]?.jsonPrimitive?.contentOrNull?.takeIf { it.isNotBlank() }
            if (resolved != null) return resolved
            if (id != null) return id
        }
        return null
    }

    fun buildPromptSubmitParams(
        canonical: Boolean,
        sessionId: String,
        text: String,
        profileName: String,
        turnId: String = "voice-${UUID.randomUUID()}",
    ): JsonObject = buildJsonObject {
        put("session_id", sessionId)
        put("text", text)
        put("queued", false)
        put("surface", "voice-live")
        put("voice_turn", true)
        if (canonical) {
            put("submission_id", turnId)
            if (profileName.isNotBlank() && profileName != "default") {
                put("profile", profileName)
            }
        } else {
            put("client_turn_id", turnId)
        }
    }

    sealed interface IncomingFrame {
        data class RpcResponse(val id: Int, val result: JsonElement?, val error: HermesRpcException?) : IncomingFrame
        data class GatewayEvent(
            val type: String,
            val sessionId: String,
            val payload: JsonObject,
        ) : IncomingFrame
        data class ServerRequest(val id: JsonElement, val method: String, val params: JsonObject) : IncomingFrame
        data object Ignored : IncomingFrame
    }

    fun parseIncomingFrame(raw: String): IncomingFrame {
        val obj = runCatching { json.parseToJsonElement(raw).jsonObject }.getOrNull()
            ?: return IncomingFrame.Ignored

        val method = obj["method"]?.jsonPrimitive?.contentOrNull
        val idEl = obj["id"]

        // Server-initiated JSON-RPC notification ("method": "event")
        if (method == "event" && idEl == null) {
            val params = obj["params"] as? JsonObject ?: return IncomingFrame.Ignored
            val type = params["type"]?.jsonPrimitive?.contentOrNull.orEmpty()
            val sessionId = params["session_id"]?.jsonPrimitive?.contentOrNull.orEmpty()
            val payload = params["payload"] as? JsonObject ?: buildJsonObject {}
            return IncomingFrame.GatewayEvent(type = type, sessionId = sessionId, payload = payload)
        }

        // Server-initiated request (e.g. approval/clarify)
        if (method != null && idEl != null) {
            val params = obj["params"] as? JsonObject ?: buildJsonObject {}
            return IncomingFrame.ServerRequest(id = idEl, method = method, params = params)
        }

        // Client RPC response
        if (idEl != null) {
            val id = idEl.jsonPrimitive.intOrNull ?: return IncomingFrame.Ignored
            val errorObj = obj["error"] as? JsonObject
            if (errorObj != null) {
                val code = errorObj["code"]?.jsonPrimitive?.intOrNull ?: -1
                val msg = errorObj["message"]?.jsonPrimitive?.contentOrNull ?: "Unknown RPC error"
                return IncomingFrame.RpcResponse(id = id, result = null, error = HermesRpcException(code, msg))
            }
            return IncomingFrame.RpcResponse(id = id, result = obj["result"], error = null)
        }

        return IncomingFrame.Ignored
    }

    fun parseGatewayReady(payload: JsonObject): GatewayReadyInfo = GatewayReadyInfo(
        sessionAuthority = payload["session_authority"]?.jsonPrimitive?.booleanOrNull ?: false,
        heartbeat = payload["heartbeat"]?.jsonPrimitive?.booleanOrNull ?: false,
        replayEpoch = payload["replay_epoch"]?.jsonPrimitive?.contentOrNull,
    )

    fun parseCreatedSession(result: JsonElement?): CreatedSessionInfo {
        val obj = result as? JsonObject ?: throw HermesRpcException(-1, "Invalid session.create result")
        val runtimeId = obj["session_id"]?.jsonPrimitive?.contentOrNull
            ?: throw HermesRpcException(-1, "Missing session_id in session.create response")
        val info = obj["info"] as? JsonObject
        return CreatedSessionInfo(
            runtimeSessionId = runtimeId,
            storedSessionId = obj["stored_session_id"]?.jsonPrimitive?.contentOrNull.orEmpty(),
            model = info?.get("model")?.jsonPrimitive?.contentOrNull.orEmpty(),
            provider = info?.get("provider")?.jsonPrimitive?.contentOrNull.orEmpty(),
            reasoningEffort = info?.get("reasoning_effort")?.jsonPrimitive?.contentOrNull.orEmpty(),
        )
    }

    fun mapSessionEvent(type: String, payload: JsonObject): HermesStreamEvent? {
        return when (type) {
            "message.start" -> HermesStreamEvent.TurnStart
            "reasoning.delta" -> {
                val text = payload["text"]?.jsonPrimitive?.contentOrNull
                    ?: payload["delta"]?.jsonPrimitive?.contentOrNull
                text?.takeIf { it.isNotEmpty() }?.let { HermesStreamEvent.ReasoningDelta(it) }
            }
            "reasoning.available" -> {
                val text = payload["text"]?.jsonPrimitive?.contentOrNull
                    ?: payload["reasoning"]?.jsonPrimitive?.contentOrNull
                text?.takeIf { it.isNotBlank() }?.let { HermesStreamEvent.ReasoningComplete(it) }
            }
            "thinking.delta" -> {
                val text = payload["text"]?.jsonPrimitive?.contentOrNull
                    ?: payload["delta"]?.jsonPrimitive?.contentOrNull
                text?.takeIf { it.isNotBlank() }?.let { HermesStreamEvent.Status(it) }
            }
            "tool.start", "tool.generating", "tool.progress" -> {
                val name = payload["name"]?.jsonPrimitive?.contentOrNull
                    ?: payload["tool"]?.jsonPrimitive?.contentOrNull
                    ?: payload["tool_id"]?.jsonPrimitive?.contentOrNull
                    ?: ""
                val preview = extractCompactPreview(payload["preview"] ?: payload["input"])
                val label = if (name.isNotBlank()) "ツール実行中: $name" else "ツール実行中…"
                HermesStreamEvent.ToolStart(toolName = name, label = label, preview = preview)
            }
            "tool.complete" -> {
                val name = payload["name"]?.jsonPrimitive?.contentOrNull
                    ?: payload["tool"]?.jsonPrimitive?.contentOrNull
                    ?: payload["tool_id"]?.jsonPrimitive?.contentOrNull
                    ?: ""
                val preview = extractCompactPreview(
                    payload["preview"] ?: payload["result"] ?: payload["output"] ?: payload["content"],
                )
                val label = if (name.isNotBlank()) "ツール完了: $name" else "ツール完了"
                HermesStreamEvent.ToolComplete(toolName = name, label = label, preview = preview)
            }
            "status.update" -> {
                val text = payload["text"]?.jsonPrimitive?.contentOrNull
                    ?: payload["status"]?.jsonPrimitive?.contentOrNull
                    ?: payload["kind"]?.jsonPrimitive?.contentOrNull
                text?.takeIf { it.isNotBlank() }?.let { HermesStreamEvent.Status(it) }
            }
            "message.delta" -> {
                val text = payload["text"]?.jsonPrimitive?.contentOrNull.orEmpty()
                if (text.isNotEmpty()) HermesStreamEvent.Delta(text) else null
            }
            "message.interim" -> {
                val text = payload["text"]?.jsonPrimitive?.contentOrNull.orEmpty()
                if (text.isNotEmpty()) HermesStreamEvent.Interim(text) else null
            }
            "message.complete" -> {
                val status = payload["status"]?.jsonPrimitive?.contentOrNull
                if (status == "error") {
                    val err = payload["error"]?.jsonPrimitive?.contentOrNull
                        ?: payload["message"]?.jsonPrimitive?.contentOrNull
                        ?: "エージェント処理でエラーが発生しました"
                    HermesStreamEvent.Error(err)
                } else {
                    val text = payload["text"]?.jsonPrimitive?.contentOrNull
                        ?: payload["rendered"]?.jsonPrimitive?.contentOrNull
                        ?: ""
                    HermesStreamEvent.Complete(text)
                }
            }
            "error" -> {
                val msg = payload["message"]?.jsonPrimitive?.contentOrNull ?: "エラーが発生しました"
                HermesStreamEvent.Error(msg)
            }
            else -> {
                if (type.startsWith("subagent.")) {
                    val detail = payload["text"]?.jsonPrimitive?.contentOrNull
                        ?: payload["name"]?.jsonPrimitive?.contentOrNull
                        ?: payload["tool"]?.jsonPrimitive?.contentOrNull
                        ?: type.removePrefix("subagent.")
                    HermesStreamEvent.Status("サブエージェント: $detail")
                } else {
                    null
                }
            }
        }
    }

    private fun extractCompactPreview(el: JsonElement?): String {
        if (el == null) return ""
        val raw = runCatching { el.jsonPrimitive.contentOrNull }.getOrNull() ?: el.toString()
        return raw.replace('\n', ' ').trim().take(120)
    }
}

class HermesGatewayClient(
    private val httpClient: HermesHttpClient,
) {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val nextRpcId = AtomicInteger(1)
    private val nextPingId = AtomicInteger(-1)
    private val pendingRpc = ConcurrentHashMap<Int, CompletableDeferred<JsonElement?>>()

    @Volatile
    private var webSocket: WebSocket? = null

    @Volatile
    private var readyInfo: GatewayReadyInfo = GatewayReadyInfo()

    private val _sessionEvents = MutableSharedFlow<SessionGatewayEvent>(extraBufferCapacity = 256)
    val sessionEvents: SharedFlow<SessionGatewayEvent> = _sessionEvents.asSharedFlow()

    private var heartbeatJob: Job? = null

    val isConnected: Boolean
        get() = webSocket != null

    suspend fun connect(baseUrl: String): GatewayReadyInfo {
        close()
        val credential = httpClient.mintWsTicket(baseUrl)
        return connectWithCredential(baseUrl, credential, allowRetry = true)
    }

    private suspend fun connectWithCredential(
        baseUrl: String,
        credential: WsAuthCredential,
        allowRetry: Boolean,
    ): GatewayReadyInfo {
        val wsUrl = HermesJsonRpcCodec.buildWsUrl(baseUrl, credential)
        val upgradeReq = httpClient.buildWebSocketUpgradeRequest(wsUrl)
        val readyDeferred = CompletableDeferred<GatewayReadyInfo>()

        val ws = httpClient.okHttpClient.newWebSocket(
            upgradeReq,
            object : WebSocketListener() {
                override fun onMessage(webSocket: WebSocket, text: String) {
                    handleIncomingText(text, readyDeferred)
                }

                override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                    val code = response?.code ?: 0
                    val location = response?.header("Location").orEmpty()
                    val err: Throwable = if (code in 300..399 && HermesHttpClient.isCloudflareAccessUrl(location)) {
                        CloudflareAuthRequiredException("Cloudflare Access の再ログインが必要です", location)
                    } else if (code == 401 || code == 403) {
                        HermesAuthException("WebSocket 認証に失敗しました (HTTP $code)", code, loginRequired = true)
                    } else {
                        t
                    }
                    Log.w(TAG, "WebSocket failure (code=$code, type=${err.javaClass.simpleName})")
                    if (!readyDeferred.isCompleted) {
                        readyDeferred.completeExceptionally(err)
                    }
                    failAllPending(err)
                    this@HermesGatewayClient.webSocket = null
                }

                override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                    Log.i(TAG, "WebSocket closed: code=$code reason=$reason")
                    val err = IllegalStateException("接続が切断されました ($code)")
                    if (!readyDeferred.isCompleted) {
                        readyDeferred.completeExceptionally(err)
                    }
                    failAllPending(err)
                    this@HermesGatewayClient.webSocket = null
                }
            },
        )
        webSocket = ws

        val ready = try {
            withTimeout(12_000L) { readyDeferred.await() }
        } catch (e: HermesAuthException) {
            ws.cancel()
            webSocket = null
            if (allowRetry && credential is WsAuthCredential.Ticket) {
                val fresh = httpClient.mintWsTicket(baseUrl)
                return connectWithCredential(baseUrl, fresh, allowRetry = false)
            }
            throw e
        } catch (e: Exception) {
            ws.cancel()
            webSocket = null
            throw e
        }

        readyInfo = ready
        // Advertise capabilities (best effort, ignore -32601 on older servers)
        runCatching {
            sendRpc("client.capabilities", buildJsonObject { put("server_requests", true) }, timeoutMs = 5_000L)
        }
        if (ready.heartbeat) {
            startHeartbeat()
        }
        return ready
    }

    /**
     * Resolves and attaches to the profile's canonical "Bot Chat" session so Hermes injects
     * the team bot roster and `message_agent` inter-bot tool. Creates "Bot Chat" if missing.
     */
    suspend fun openBotChatSession(
        profileName: String,
        modelId: String,
        providerSlug: String,
        reasoningEffort: String,
    ): CreatedSessionInfo {
        val owner = profileName.trim().ifBlank { "default" }

        // 1. Try profiles.list(include_sessions=true) -> canonical_session
        var botChatId = runCatching {
            val profilesRes = sendRpc(
                "profiles.list",
                buildJsonObject { put("include_sessions", true) },
                timeoutMs = 15_000L,
            )
            HermesJsonRpcCodec.extractCanonicalBotChatIdFromProfiles(profilesRes, owner)
        }.getOrNull()

        // 2. Fallback: window-free registry lookup session.list { title: "Bot Chat", include_hidden: true, profile }
        if (botChatId.isNullOrBlank()) {
            botChatId = runCatching {
                val listRes = sendRpc(
                    "session.list",
                    buildJsonObject {
                        put("title", HermesJsonRpcCodec.BOT_CHAT_TITLE)
                        put("include_hidden", true)
                        put("profile", owner)
                    },
                    timeoutMs = 15_000L,
                )
                HermesJsonRpcCodec.extractBotChatIdFromSessionList(listRes)
            }.getOrNull()
        }

        // 3. Resume canonical Bot Chat if found
        if (!botChatId.isNullOrBlank()) {
            val resumeParams = HermesJsonRpcCodec.buildResumeSessionParams(
                sessionId = botChatId,
                profileName = profileName,
                omitMessages = true,
                deferHistory = true,
            )
            val resumed = runCatching {
                val res = sendRpc("session.resume", resumeParams, timeoutMs = 20_000L)
                HermesJsonRpcCodec.parseCreatedSession(res)
            }.getOrNull()

            if (resumed != null) {
                applySessionOverrides(
                    runtimeSessionId = resumed.runtimeSessionId,
                    modelId = modelId,
                    providerSlug = providerSlug,
                    reasoningEffort = reasoningEffort,
                )
                return resumed
            }
        }

        // 4. No canonical Bot Chat exists yet -> create titled "Bot Chat" (hidden, follow_profile_config)
        val created = createSession(
            profileName = profileName,
            modelId = modelId,
            providerSlug = providerSlug,
            reasoningEffort = reasoningEffort,
            title = HermesJsonRpcCodec.BOT_CHAT_TITLE,
            hidden = true,
            followProfileConfig = true,
        )
        // Best-effort metadata persistence for Desktop / hermes-console parity
        runCatching {
            sendRpc(
                "session.title",
                buildJsonObject {
                    put("session_id", created.runtimeSessionId)
                    put("title", HermesJsonRpcCodec.BOT_CHAT_TITLE)
                },
                timeoutMs = 5_000L,
            )
        }
        runCatching {
            sendRpc(
                "session.set_hidden",
                buildJsonObject {
                    put("session_id", created.runtimeSessionId)
                    put("hidden", true)
                },
                timeoutMs = 5_000L,
            )
        }
        return created
    }

    private suspend fun applySessionOverrides(
        runtimeSessionId: String,
        modelId: String,
        providerSlug: String,
        reasoningEffort: String,
    ) {
        if (modelId.isNotBlank() && modelId != "hermes-agent") {
            val value = if (providerSlug.isNotBlank()) {
                "$modelId --provider $providerSlug --session"
            } else {
                "$modelId --session"
            }
            runCatching {
                sendRpc(
                    "config.set",
                    buildJsonObject {
                        put("session_id", runtimeSessionId)
                        put("key", "model")
                        put("value", value)
                        put("confirm_expensive_model", false)
                    },
                    timeoutMs = 10_000L,
                )
            }
        }
        if (reasoningEffort.isNotBlank()) {
            runCatching {
                sendRpc(
                    "config.set",
                    buildJsonObject {
                        put("session_id", runtimeSessionId)
                        put("key", "reasoning")
                        put("value", reasoningEffort)
                    },
                    timeoutMs = 10_000L,
                )
            }
        }
    }

    suspend fun createSession(
        profileName: String,
        modelId: String,
        providerSlug: String,
        reasoningEffort: String,
        title: String? = null,
        hidden: Boolean = false,
        followProfileConfig: Boolean = false,
    ): CreatedSessionInfo {
        val canonical = readyInfo.sessionAuthority
        val params = HermesJsonRpcCodec.buildCreateSessionParams(
            canonical = canonical,
            profileName = profileName,
            modelId = modelId,
            providerSlug = providerSlug,
            reasoningEffort = reasoningEffort,
            title = title,
            hidden = hidden,
            followProfileConfig = followProfileConfig,
            includeFollowProfileConfig = true,
        )
        val result = try {
            sendRpc("session.create", params, timeoutMs = 20_000L)
        } catch (e: HermesRpcException) {
            if (e.code == -32602) {
                val retryParams = HermesJsonRpcCodec.buildCreateSessionParams(
                    canonical = canonical,
                    profileName = profileName,
                    modelId = modelId,
                    providerSlug = providerSlug,
                    reasoningEffort = reasoningEffort,
                    title = title,
                    hidden = hidden,
                    followProfileConfig = followProfileConfig,
                    includeFollowProfileConfig = false,
                )
                sendRpc("session.create", retryParams, timeoutMs = 20_000L)
            } else {
                throw e
            }
        }
        return HermesJsonRpcCodec.parseCreatedSession(result)
    }

    suspend fun submitPrompt(
        sessionId: String,
        text: String,
        profileName: String,
    ) {
        val params = HermesJsonRpcCodec.buildPromptSubmitParams(
            canonical = readyInfo.sessionAuthority,
            sessionId = sessionId,
            text = text,
            profileName = profileName,
        )
        sendRpc("prompt.submit", params, timeoutMs = 30_000L)
    }

    suspend fun interruptSession(sessionId: String, profileName: String) {
        val params = buildJsonObject {
            put("session_id", sessionId)
            if (profileName.isNotBlank() && profileName != "default") {
                put("profile", profileName)
            }
        }
        runCatching { sendRpc("session.interrupt", params, timeoutMs = 5_000L) }
    }

    fun close() {
        heartbeatJob?.cancel()
        heartbeatJob = null
        val ws = webSocket
        webSocket = null
        ws?.close(1000, "Session finished")
        failAllPending(IllegalStateException("Client closed"))
    }

    fun destroy() {
        close()
        scope.cancel()
    }

    private suspend fun sendRpc(
        method: String,
        params: JsonObject,
        timeoutMs: Long = 20_000L,
    ): JsonElement? {
        val ws = webSocket ?: throw IllegalStateException("Hermes WebSocket 未接続です")
        val id = nextRpcId.getAndIncrement()
        val deferred = CompletableDeferred<JsonElement?>()
        pendingRpc[id] = deferred

        val payload = HermesJsonRpcCodec.buildRpcRequest(id, method, params)
        if (!ws.send(payload)) {
            pendingRpc.remove(id)
            throw IllegalStateException("WebSocket 送信に失敗しました")
        }
        return try {
            withTimeout(timeoutMs) { deferred.await() }
        } finally {
            pendingRpc.remove(id)
        }
    }

    private fun startHeartbeat() {
        heartbeatJob?.cancel()
        heartbeatJob = scope.launch {
            while (isActive) {
                delay(15_000L)
                val ws = webSocket ?: break
                val id = nextPingId.getAndDecrement()
                val ping = HermesJsonRpcCodec.buildRpcRequest(id, "gateway.ping", buildJsonObject {})
                ws.send(ping)
            }
        }
    }

    private fun handleIncomingText(
        raw: String,
        readyDeferred: CompletableDeferred<GatewayReadyInfo>,
    ) {
        when (val frame = HermesJsonRpcCodec.parseIncomingFrame(raw)) {
            is HermesJsonRpcCodec.IncomingFrame.RpcResponse -> {
                val deferred = pendingRpc.remove(frame.id) ?: return
                if (frame.error != null) {
                    deferred.completeExceptionally(frame.error)
                } else {
                    deferred.complete(frame.result)
                }
            }
            is HermesJsonRpcCodec.IncomingFrame.GatewayEvent -> {
                if (frame.type == "gateway.ready") {
                    if (!readyDeferred.isCompleted) {
                        readyDeferred.complete(HermesJsonRpcCodec.parseGatewayReady(frame.payload))
                    }
                    return
                }
                val mapped = HermesJsonRpcCodec.mapSessionEvent(frame.type, frame.payload) ?: return
                _sessionEvents.tryEmit(SessionGatewayEvent(sessionId = frame.sessionId, event = mapped))
            }
            is HermesJsonRpcCodec.IncomingFrame.ServerRequest -> {
                // Voice assistant doesn't support interactive terminal approvals; politely decline so agent doesn't hang.
                val ws = webSocket ?: return
                val decline = buildJsonObject {
                    put("jsonrpc", "2.0")
                    put("id", frame.id)
                    put(
                        "result",
                        buildJsonObject {
                            put("approved", false)
                            put("reason", "音声アシスタントモードでは対話承認に対応していません")
                        },
                    )
                }.toString()
                ws.send(decline)
            }
            HermesJsonRpcCodec.IncomingFrame.Ignored -> Unit
        }
    }

    private fun failAllPending(error: Throwable) {
        val entries = pendingRpc.entries.toList()
        pendingRpc.clear()
        for ((_, deferred) in entries) {
            if (!deferred.isCompleted) {
                deferred.completeExceptionally(error)
            }
        }
    }

    companion object {
        private const val TAG = "HermesGatewayClient"
    }
}
