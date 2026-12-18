package app.hermes.voiceassistant.companion

import android.content.Context
import android.os.Build
import android.util.Log
import app.hermes.voiceassistant.data.AuthMode
import app.hermes.voiceassistant.data.SecureAuthStore
import app.hermes.voiceassistant.data.SettingsRepository
import app.hermes.voiceassistant.hermes.HermesHttpClient
import app.hermes.voiceassistant.tools.AndroidToolExecutor
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicInteger

/**
 * Persistent bidirectional WebSocket client to Companion Bridge (`/ws/node`).
 * - Registers device capabilities, subscribed Bot Chat profile, and enabled Android tools
 * - Receives proactive `device.notify` pushes and acks them for durable queue tracking
 * - Executes incoming `tool.invoke` requests via [AndroidToolExecutor] and returns JSON-RPC results
 */
class CompanionNodeClient(
    context: Context,
    private val settingsRepository: SettingsRepository,
    private val authStore: SecureAuthStore,
    private val httpClient: HermesHttpClient,
    private val notificationDispatcher: HermesNotificationDispatcher,
    private val toolExecutor: AndroidToolExecutor,
) {
    private val appContext = context.applicationContext
    private val prefs = appContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    private val nextRpcId = AtomicInteger(1)
    private val pendingRpc = ConcurrentHashMap<Int, CompletableDeferred<JsonElement?>>()
    private val activeToolJobs = ConcurrentHashMap<String, Job>()

    @Volatile
    private var webSocket: WebSocket? = null

    private var heartbeatJob: Job? = null

    private val _connectionState = MutableStateFlow<CompanionConnectionState>(CompanionConnectionState.Disconnected)
    val connectionState: StateFlow<CompanionConnectionState> = _connectionState.asStateFlow()

    val isConnected: Boolean
        get() = webSocket != null && _connectionState.value is CompanionConnectionState.Connected

    private val deviceId: String by lazy {
        val existing = prefs.getString(KEY_DEVICE_ID, null)
        if (!existing.isNullOrBlank()) {
            existing
        } else {
            val modelSlug = Build.MODEL.lowercase().replace(Regex("[^a-z0-9]+"), "-").trim('-').take(16)
            val created = "android-${modelSlug.ifBlank { "node" }}-${UUID.randomUUID().toString().take(6)}"
            prefs.edit().putString(KEY_DEVICE_ID, created).apply()
            created
        }
    }

    private var lastAckEventId: Long
        get() = prefs.getLong(KEY_LAST_ACK_EVENT_ID, 0L)
        set(value) {
            if (value > prefs.getLong(KEY_LAST_ACK_EVENT_ID, 0L)) {
                prefs.edit().putLong(KEY_LAST_ACK_EVENT_ID, value).apply()
            }
        }

    suspend fun connectIfConfigured(): Boolean {
        val settings = settingsRepository.getSettings()
        val bridgeUrl = settings.effectiveCompanionBridgeUrl
        if (!settings.companionEnabled || bridgeUrl.isBlank()) {
            disconnect()
            return false
        }
        if (isConnected) return true

        closeInternal(setDisconnected = false)
        _connectionState.value = CompanionConnectionState.Connecting

        val hermesBaseUrl = settings.normalizedServerUrl
        val explicitToken = authStore.currentState.companionBridgeToken.orEmpty().trim()
        if (explicitToken.isBlank() && hermesBaseUrl.isNotBlank()) {
            runCatching { httpClient.refreshOAuthIfNeeded(hermesBaseUrl, force = false) }
        }

        val auth = authStore.currentState
        val wsUrl = CompanionProtocol.buildBridgeWsUrl(bridgeUrl, explicitToken)

        val reqBuilder = Request.Builder().url(wsUrl)
        if (explicitToken.isNotBlank()) {
            reqBuilder.header("Authorization", "Bearer $explicitToken")
        } else if (!auth.apiToken.isNullOrBlank()) {
            reqBuilder.header("Authorization", "Bearer ${auth.apiToken}")
        } else {
            when (auth.authMode) {
                AuthMode.API_TOKEN -> {
                    auth.apiToken?.takeIf { it.isNotBlank() }?.let { token ->
                        reqBuilder.header("Authorization", "Bearer $token")
                    }
                }
                AuthMode.NATIVE_PKCE -> {
                    auth.oauthSession?.accessToken?.takeIf { it.isNotBlank() }?.let { accessToken ->
                        reqBuilder.header("Authorization", "Bearer $accessToken")
                    }
                }
                AuthMode.SESSION_TOKEN, AuthMode.COOKIE_SESSION, AuthMode.NONE -> {
                    auth.sessionToken?.takeIf { it.isNotBlank() }?.let { sessionToken ->
                        reqBuilder.header("X-Hermes-Session-Token", sessionToken)
                    }
                }
            }
        }
        if (auth.hasCloudflareServiceToken) {
            reqBuilder.header("CF-Access-Client-Id", auth.cfAccessClientId!!)
            reqBuilder.header("CF-Access-Client-Secret", auth.cfAccessClientSecret!!)
        }
        val combinedCookies = auth.combinedCookieHeader()
        if (!combinedCookies.isNullOrBlank()) {
            reqBuilder.header("Cookie", combinedCookies)
        }

        val openedDeferred = CompletableDeferred<Boolean>()
        val ws = httpClient.okHttpClient.newWebSocket(
            reqBuilder.build(),
            object : WebSocketListener() {
                override fun onOpen(ws: WebSocket, response: Response) {
                    if (!openedDeferred.isCompleted) openedDeferred.complete(true)
                }

                override fun onMessage(ws: WebSocket, text: String) {
                    handleIncomingText(text)
                }

                override fun onFailure(ws: WebSocket, t: Throwable, response: Response?) {
                    val code = response?.code ?: 0
                    val msg = if (code > 0) "HTTP $code" else (t.message ?: t.javaClass.simpleName)
                    Log.w(TAG, "Companion Bridge WS failure: $msg")
                    if (code == 401 && explicitToken.isBlank() && hermesBaseUrl.isNotBlank()) {
                        scope.launch {
                            runCatching { httpClient.refreshOAuthIfNeeded(hermesBaseUrl, force = true) }
                        }
                    }
                    if (!openedDeferred.isCompleted) openedDeferred.complete(false)
                    if (webSocket === ws) {
                        webSocket = null
                        heartbeatJob?.cancel()
                        failAllPending(t)
                        _connectionState.value = CompanionConnectionState.Error(msg)
                    }
                }

                override fun onClosed(ws: WebSocket, code: Int, reason: String) {
                    Log.i(TAG, "Companion Bridge WS closed: code=$code reason=$reason")
                    if (code == 4401 && explicitToken.isBlank() && hermesBaseUrl.isNotBlank()) {
                        scope.launch {
                            runCatching { httpClient.refreshOAuthIfNeeded(hermesBaseUrl, force = true) }
                        }
                    }
                    if (!openedDeferred.isCompleted) openedDeferred.complete(false)
                    if (webSocket === ws) {
                        webSocket = null
                        heartbeatJob?.cancel()
                        failAllPending(IllegalStateException("Bridge closed ($code)"))
                        _connectionState.value = CompanionConnectionState.Disconnected
                    }
                }
            },
        )
        webSocket = ws

        val opened = runCatching { withTimeout(12_000L) { openedDeferred.await() } }.getOrDefault(false)
        if (!opened) {
            ws.cancel()
            if (webSocket === ws) webSocket = null
            if (_connectionState.value !is CompanionConnectionState.Error) {
                _connectionState.value = CompanionConnectionState.Error("接続タイムアウト")
            }
            return false
        }

        val registered = registerNodeNow()
        if (registered) {
            startHeartbeat()
        }
        return registered
    }

    suspend fun registerNodeNow(): Boolean {
        val ws = webSocket ?: return false
        val settings = settingsRepository.getSettings()
        val tools = toolExecutor.listExposedTools(settings)
        val subscribed = listOf(CompanionProtocol.normalizeProfile(settings.companionSubscribedProfile))
        val params = CompanionProtocol.buildRegisterParams(
            deviceId = deviceId,
            subscribedProfiles = subscribed,
            lastAckEventId = lastAckEventId,
            capabilities = notificationDispatcher.buildDeviceState(),
            tools = tools,
        )
        return try {
            sendRpc(ws, "node.register", params, timeoutMs = 10_000L)
            _connectionState.value = CompanionConnectionState.Connected(
                deviceId = deviceId,
                registeredToolCount = tools.size,
            )
            true
        } catch (e: Exception) {
            Log.w(TAG, "node.register failed: ${e.message}")
            _connectionState.value = CompanionConnectionState.Error(e.message ?: "登録失敗")
            false
        }
    }

    fun sendDeviceStateChangedAsync() {
        val ws = webSocket ?: return
        if (_connectionState.value !is CompanionConnectionState.Connected) return
        val frame = CompanionProtocol.buildDeviceStateChangedEvent(notificationDispatcher.buildDeviceState())
        ws.send(frame)
    }

    fun sendTextReplyAsync(profile: String, sessionId: String, eventId: Long, text: String): Boolean {
        val ws = webSocket ?: return false
        val frame = CompanionProtocol.buildNotificationTextReplyEvent(
            profile = profile,
            sessionId = sessionId,
            eventId = eventId,
            text = text,
        )
        return ws.send(frame)
    }

    suspend fun fetchLatestHistoryFromBridge(profile: String? = null, limit: Int = 5): List<CompanionNotification> {
        val ws = webSocket ?: return emptyList()
        val params = buildJsonObject {
            if (profile != null) put("profile", CompanionProtocol.normalizeProfile(profile))
            put("limit", limit)
        }
        return runCatching {
            val res = sendRpc(ws, "history.latest", params, timeoutMs = 8_000L)
            CompanionProtocol.parseHistoryItems(res)
        }.getOrDefault(emptyList())
    }

    fun disconnect() {
        closeInternal(setDisconnected = true)
    }

    private fun closeInternal(setDisconnected: Boolean) {
        heartbeatJob?.cancel()
        heartbeatJob = null
        val ws = webSocket
        webSocket = null
        ws?.close(1000, "Client disconnect")
        failAllPending(IllegalStateException("Companion client closed"))
        if (setDisconnected) {
            _connectionState.value = CompanionConnectionState.Disconnected
        }
    }

    private fun startHeartbeat() {
        heartbeatJob?.cancel()
        heartbeatJob = scope.launch {
            while (isActive) {
                delay(HEARTBEAT_INTERVAL_MS)
                val ws = webSocket ?: break
                val id = nextRpcId.getAndIncrement()
                val ok = ws.send(CompanionProtocol.buildRpcRequest(id, "node.ping", buildJsonObject {}))
                if (!ok) {
                    closeInternal(setDisconnected = true)
                    break
                }
            }
        }
    }

    private suspend fun sendRpc(
        ws: WebSocket,
        method: String,
        params: kotlinx.serialization.json.JsonObject,
        timeoutMs: Long,
    ): JsonElement? {
        val id = nextRpcId.getAndIncrement()
        val deferred = CompletableDeferred<JsonElement?>()
        pendingRpc[id] = deferred
        val payload = CompanionProtocol.buildRpcRequest(id, method, params)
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

    private fun handleIncomingText(raw: String) {
        when (val frame = CompanionProtocol.parseIncomingFrame(raw)) {
            is CompanionIncomingFrame.RpcResponse -> {
                val deferred = pendingRpc.remove(frame.id) ?: return
                if (frame.errorMessage != null) {
                    deferred.completeExceptionally(IllegalStateException(frame.errorMessage))
                } else {
                    deferred.complete(frame.result)
                }
            }

            is CompanionIncomingFrame.Notify -> {
                val notif = frame.notification
                if (notif.eventId > 0L) {
                    lastAckEventId = notif.eventId
                    webSocket?.send(CompanionProtocol.buildNotificationAckEvent(notif.eventId))
                }
                notificationDispatcher.handleIncomingNotification(notif)
            }

            is CompanionIncomingFrame.ToolInvoke -> {
                val call = frame.call
                val key = call.callId.toString()
                val job = scope.launch {
                    try {
                        val settings = settingsRepository.getSettings()
                        val result = toolExecutor.execute(call, settings)
                        webSocket?.send(CompanionProtocol.buildRpcResult(call.callId, result))
                    } catch (e: Exception) {
                        webSocket?.send(
                            CompanionProtocol.buildRpcError(
                                id = call.callId,
                                code = -32000,
                                message = e.message ?: "Tool execution failed",
                            ),
                        )
                    } finally {
                        activeToolJobs.remove(key)
                    }
                }
                activeToolJobs[key] = job
            }

            is CompanionIncomingFrame.ToolCancel -> {
                activeToolJobs.remove(frame.callId)?.cancel()
            }

            CompanionIncomingFrame.Ignored -> Unit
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
        private const val TAG = "CompanionNodeClient"
        private const val PREFS_NAME = "hermes_companion_node"
        private const val KEY_DEVICE_ID = "device_id"
        private const val KEY_LAST_ACK_EVENT_ID = "last_ack_event_id"
        private const val HEARTBEAT_INTERVAL_MS = 25_000L
    }
}
