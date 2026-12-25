package app.hermes.voiceassistant.voice

import android.util.Log
import app.hermes.voiceassistant.assistant.AssistantSessionBridge
import app.hermes.voiceassistant.data.AgentPreset
import app.hermes.voiceassistant.data.AgentTriggerSlot
import app.hermes.voiceassistant.data.AppSettings
import app.hermes.voiceassistant.data.MicInputSource
import app.hermes.voiceassistant.data.SettingsRepository
import app.hermes.voiceassistant.eveng2.EvenG2BleManager
import app.hermes.voiceassistant.eveng2.EvenG2ConnectionState
import app.hermes.voiceassistant.hermes.CloudflareAuthRequiredException
import app.hermes.voiceassistant.hermes.HermesAuthException
import app.hermes.voiceassistant.hermes.HermesHttpClient
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okio.ByteString
import okio.ByteString.Companion.toByteString
import java.util.concurrent.atomic.AtomicBoolean

enum class VoicePhase {
    IDLE,
    LISTENING,
    PAUSED,
    SENDING,
    THINKING,
    SPEAKING,
    ERROR;

    val isInterruptable: Boolean
        get() = this == SENDING || this == THINKING || this == SPEAKING
}

data class ChatTurn(
    val role: String, // "user" | "assistant"
    val text: String,
)

data class VoiceModeState(
    val isActive: Boolean = false,
    val phase: VoicePhase = VoicePhase.IDLE,
    val recognizedText: String = "",
    val responseText: String = "",
    val statusText: String? = null,
    val errorMessage: String? = null,
    val amplitudeNormalized: Float = 0f,
    val chatHistory: List<ChatTurn> = emptyList(),
    val evenG2Connected: Boolean = false,
    val profileLabel: String = "",
    /** 答えを待っている道具の承認依頼（届いた順）。通話が終わると空にする */
    val pendingApprovals: List<KarakuriVoiceApproval> = emptyList(),
) {
    /** 画面・通知で尋ねる承認依頼。サーバーは 1 件ずつ尋ねるので先頭を出す */
    val activeApproval: KarakuriVoiceApproval?
        get() = pendingApprovals.firstOrNull()
}

/**
 * Full-duplex continuous voice call controller connected to Karakuri `WS /v1/voice`:
 * - Streams 16 kHz s16le mono PCM continuously from Even G2 LC3 BLE mic or Android `AudioRecord`
 *   (with hardware AEC) even while AI TTS plays, enabling instant server-side VAD barge-in & steering.
 * - Streams server-synthesized `speech.cpp` PCM into `AudioTrack` and updates Even G2 HUD subtitles
 *   at the exact sample frame each sentence begins playing.
 */
class VoiceAssistantController(
    private val settingsRepository: SettingsRepository,
    private val httpClient: HermesHttpClient,
    private val sttWrapper: SpeechRecognizerWrapper,
    private val ttsWrapper: TextToSpeechWrapper,
    private val audioRouter: AudioInputRouter,
    private val evenG2Manager: EvenG2BleManager,
    private val onSessionFinished: () -> Unit,
) {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private val audioEngine = KarakuriAudioEngine(evenG2Manager)

    private val _state = MutableStateFlow(VoiceModeState())
    val state: StateFlow<VoiceModeState> = _state.asStateFlow()

    private var sessionJob: Job? = null
    private var g2ObserverJob: Job? = null

    @Volatile
    private var webSocket: WebSocket? = null

    private val shuttingDown = AtomicBoolean(false)
    private val isPaused = AtomicBoolean(false)

    @Volatile
    private var currentSettings: AppSettings = AppSettings()

    @Volatile
    private var activeTriggerSlot: AgentTriggerSlot = AgentTriggerSlot.VOICE_COMMAND

    @Volatile
    private var activePreset: AgentPreset = AgentPreset()

    @Volatile
    private var activeProfileName: String = ""

    @Volatile
    private var activeProfileDisplayName: String = "メイン"

    @Volatile
    private var hasActiveProfile: Boolean = false

    @Volatile
    private var bluetoothCommActive: Boolean = false

    @Volatile
    private var micFallbackStatusHint: String? = null

    private val currentTurnAssistantText = StringBuilder()

    init {
        audioEngine.onSegmentPlaybackStarted = { segId, text, _ ->
            sendWsText(KarakuriVoiceProtocol.encodeTtsPlayed(segId))
            scope.launch {
                val joined = synchronized(currentTurnAssistantText) {
                    if (currentTurnAssistantText.isNotEmpty()) currentTurnAssistantText.append(" ")
                    currentTurnAssistantText.append(text)
                    currentTurnAssistantText.toString()
                }
                _state.update {
                    it.copy(
                        phase = VoicePhase.SPEAKING,
                        responseText = joined,
                        statusText = null,
                    )
                }
                evenG2Manager.postLiveText(text, header = g2Header())
            }
        }
        audioEngine.onSegmentPlaybackFinished = { segId ->
            sendWsText(KarakuriVoiceProtocol.encodeTtsPlaybackFinished(segId))
        }
        audioEngine.onPlaybackAmplitude = { level ->
            if (_state.value.phase == VoicePhase.SPEAKING) {
                _state.update { it.copy(amplitudeNormalized = level) }
            }
        }
    }

    private fun g2Header(tag: String? = null): String {
        val prof = activeProfileDisplayName.ifBlank { "メイン" }
        return if (tag.isNullOrBlank()) prof else "$prof · $tag"
    }

    fun start(
        triggerSlot: AgentTriggerSlot = AgentTriggerSlot.VOICE_COMMAND,
        externalProfileOverride: String? = null,
    ) {
        if (sessionJob?.isActive == true && webSocket != null) {
            val sameSlotAndProfile = hasActiveProfile &&
                triggerSlot == activeTriggerSlot &&
                (externalProfileOverride == null || externalProfileOverride == activeProfileName)
            if (sameSlotAndProfile) return
            closeActiveSocketAndAudio()
        }

        shuttingDown.set(false)
        isPaused.set(false)
        bluetoothCommActive = false
        micFallbackStatusHint = null
        synchronized(currentTurnAssistantText) { currentTurnAssistantText.clear() }

        g2ObserverJob?.cancel()
        g2ObserverJob = scope.launch {
            evenG2Manager.connectionState.collect { g2State ->
                _state.update { it.copy(evenG2Connected = g2State is EvenG2ConnectionState.Connected) }
            }
        }

        sessionJob?.cancel()
        sessionJob = scope.launch {
            currentSettings = settingsRepository.getSettings()
            val slotPreset = currentSettings.presetFor(triggerSlot)
            val resolvedPreset = if (externalProfileOverride != null) {
                val isCross = externalProfileOverride != slotPreset.profileName
                slotPreset.copy(
                    profileName = externalProfileOverride,
                    modelId = if (isCross) "" else slotPreset.modelId,
                    modelProvider = if (isCross) "" else slotPreset.modelProvider,
                )
            } else {
                slotPreset
            }

            activeTriggerSlot = triggerSlot
            activePreset = resolvedPreset
            activeProfileName = resolvedPreset.profileName
            AssistantSessionBridge.activeProfileName = resolvedPreset.profileName
            hasActiveProfile = true

            val cachedDisplay = httpClient.cachedProfileDisplayName(resolvedPreset.profileName)
            val initialLabel = cachedDisplay?.takeIf { it.isNotBlank() }
                ?: resolvedPreset.profileName.ifBlank { "メイン" }
            activeProfileDisplayName = initialLabel

            _state.value = VoiceModeState(
                isActive = true,
                phase = VoicePhase.LISTENING,
                statusText = "Karakuri に接続中…",
                evenG2Connected = evenG2Manager.isReady,
                profileLabel = initialLabel,
            )

            val baseUrl = currentSettings.normalizedServerUrl
            if (baseUrl.isBlank()) {
                failAndClose("設定画面で Karakuri のサーバー URL を設定してください")
                return@launch
            }

            // Prepare audio routing & Even G2 BLE display
            val useG2Mic = prepareAudioAndG2(currentSettings)

            // Resolve Karakuri target Bot ID or topic Chat
            val target: KarakuriVoiceTarget = try {
                if (resolvedPreset.useBotChat) {
                    val (botId, display) = withContext(Dispatchers.IO) {
                        httpClient.resolveTargetBotId(baseUrl, resolvedPreset.profileName)
                    }
                    if (botId.isBlank()) {
                        failAndClose("Karakuri に Bot が登録されていません。Web 画面で Bot を作成してください")
                        return@launch
                    }
                    if (display.isNotBlank()) {
                        activeProfileDisplayName = display
                        _state.update { it.copy(profileLabel = display) }
                    }
                    KarakuriVoiceTarget.Bot(botId)
                } else {
                    KarakuriVoiceTarget.Chat(null)
                }
            } catch (e: Exception) {
                failAndClose(formatFriendlyError(e))
                return@launch
            }

            // Use VOICE_COMMUNICATION stream when Bluetooth HFP mic is active OR when built-in mic needs hardware AEC
            val useVoiceCommPlayback = bluetoothCommActive ||
                (!useG2Mic && currentSettings.micInputSource == MicInputSource.BUILT_IN && !currentSettings.earFunEnabled)
            audioEngine.setMicMuted(false)
            audioEngine.startPlaybackPipeline(useVoiceCommPlayback)

            openVoiceWebSocket(baseUrl, target, resolvedPreset, useG2Mic)
        }
    }

    private fun openVoiceWebSocket(
        baseUrl: String,
        target: KarakuriVoiceTarget,
        preset: AgentPreset,
        useG2Mic: Boolean,
    ) {
        val req = httpClient.buildKarakuriVoiceWsRequest(baseUrl)
        val ws = httpClient.okHttpClient.newWebSocket(
            req,
            object : WebSocketListener() {
                override fun onOpen(webSocket: WebSocket, response: Response) {
                    val startPayload = KarakuriVoiceProtocol.encodeSessionStart(
                        target = target,
                        inputSampleRate = KarakuriAudioEngine.INPUT_SAMPLE_RATE,
                        preferredOutputSampleRate = 24_000,
                        modelId = preset.modelId,
                        modelProvider = preset.modelProvider,
                        reasoningEffort = preset.reasoningEffort,
                        handsFree = true,
                        silenceTimeoutSeconds = currentSettings.silenceTimeoutSeconds,
                    )
                    webSocket.send(startPayload)
                }

                override fun onMessage(webSocket: WebSocket, bytes: ByteString) {
                    audioEngine.enqueuePcmChunk(bytes.toByteArray())
                }

                override fun onMessage(webSocket: WebSocket, text: String) {
                    val ev = KarakuriVoiceProtocol.decodeServerEvent(text) ?: return
                    handleServerEvent(webSocket, ev, useG2Mic)
                }

                override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                    if (shuttingDown.get() || this@VoiceAssistantController.webSocket !== webSocket) return
                    val code = response?.code ?: 0
                    val msg = when (code) {
                        401 -> "Karakuri の認証が必要です。設定画面で API トークン（krk_...）またはログインを設定してください"
                        403 -> "アクセスが拒否されました (HTTP 403)"
                        else -> t.message?.take(120) ?: "音声通話サーバーとの接続が切れました"
                    }
                    scope.launch { failAndClose(msg) }
                }

                override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                    if (shuttingDown.get() || this@VoiceAssistantController.webSocket !== webSocket) return
                    scope.launch { finishSessionCleanly() }
                }
            },
        )
        webSocket = ws
    }

    private fun handleServerEvent(ws: WebSocket, ev: KarakuriServerEvent, useG2Mic: Boolean) {
        if (shuttingDown.get() || webSocket !== ws) return
        when (ev) {
            is KarakuriServerEvent.SessionReady -> {
                AssistantSessionBridge.activeSessionId = ev.sessionId
                if (ev.agentName.isNotBlank()) {
                    activeProfileDisplayName = ev.agentName
                }
                scope.launch {
                    _state.update {
                        it.copy(
                            phase = if (isPaused.get()) VoicePhase.PAUSED else VoicePhase.LISTENING,
                            profileLabel = activeProfileDisplayName,
                            statusText = micFallbackStatusHint,
                            errorMessage = null,
                        )
                    }
                    evenG2Manager.postLiveText("聞いています...", header = g2Header())
                    startMicrophoneStreaming(ws, useG2Mic)
                }
            }

            KarakuriServerEvent.UserSpeechStarted -> {
                scope.launch {
                    if (_state.value.phase == VoicePhase.SPEAKING) {
                        audioEngine.clearPlaybackImmediate()
                    }
                    _state.update {
                        it.copy(
                            phase = VoicePhase.LISTENING,
                            statusText = "聞き取り中…",
                        )
                    }
                }
            }

            is KarakuriServerEvent.UserTranscript -> {
                scope.launch {
                    if (!ev.final) {
                        _state.update {
                            it.copy(
                                phase = VoicePhase.LISTENING,
                                recognizedText = ev.text,
                                statusText = "聞き取り中…",
                            )
                        }
                        if (ev.text.isNotBlank()) {
                            evenG2Manager.postLiveText(ev.text, header = g2Header("認識中"), followTail = true)
                        }
                    } else {
                        val clean = ev.text.trim()
                        if (clean.isEmpty()) {
                            _state.update { it.copy(recognizedText = "", statusText = micFallbackStatusHint) }
                        } else {
                            synchronized(currentTurnAssistantText) { currentTurnAssistantText.clear() }
                            _state.update {
                                it.copy(
                                    phase = VoicePhase.SENDING,
                                    recognizedText = clean,
                                    responseText = "",
                                    statusText = "考え中…",
                                    chatHistory = it.chatHistory + ChatTurn(role = "user", text = clean),
                                )
                            }
                            evenG2Manager.postLiveText(clean, header = g2Header("あなた"))
                        }
                    }
                }
            }

            is KarakuriServerEvent.AgentStatus -> {
                scope.launch {
                    when (ev.phase) {
                        "listening" -> {
                            val completedText = synchronized(currentTurnAssistantText) {
                                val s = currentTurnAssistantText.toString().trim()
                                currentTurnAssistantText.clear()
                                s
                            }
                            _state.update {
                                it.copy(
                                    phase = if (isPaused.get()) VoicePhase.PAUSED else VoicePhase.LISTENING,
                                    statusText = if (isPaused.get()) "一時停止中" else micFallbackStatusHint,
                                    amplitudeNormalized = 0f,
                                    chatHistory = if (completedText.isNotEmpty()) {
                                        it.chatHistory + ChatTurn(role = "assistant", text = completedText)
                                    } else {
                                        it.chatHistory
                                    },
                                )
                            }
                            if (!isPaused.get() && completedText.isEmpty()) {
                                evenG2Manager.postLiveText("聞いています...", header = g2Header())
                            }
                        }

                        "thinking" -> {
                            _state.update {
                                it.copy(
                                    phase = VoicePhase.THINKING,
                                    statusText = "考え中…",
                                )
                            }
                            evenG2Manager.postLiveText("考え中...", header = g2Header("思考中"))
                        }

                        "tool" -> {
                            val label = ev.label?.let { "ツール: $it" } ?: "ツール実行中…"
                            _state.update {
                                it.copy(
                                    phase = VoicePhase.THINKING,
                                    statusText = label,
                                )
                            }
                            evenG2Manager.postLiveText(label, header = g2Header("ツール"))
                        }

                        "speaking" -> {
                            _state.update {
                                it.copy(
                                    phase = VoicePhase.SPEAKING,
                                    statusText = null,
                                )
                            }
                        }

                        "waiting_approval" -> {
                            val label = ev.label?.let { "確認待ち: $it" } ?: "承認待ち（「承認」か「拒否」で答えてください）"
                            _state.update {
                                it.copy(
                                    phase = VoicePhase.THINKING,
                                    statusText = label,
                                )
                            }
                            evenG2Manager.postLiveText(label, header = g2Header("確認待ち"))
                        }
                    }
                }
            }

            is KarakuriServerEvent.TtsSegmentStart -> {
                audioEngine.enqueueSegmentStart(ev.segmentId, ev.text, ev.sampleRate)
            }

            is KarakuriServerEvent.TtsSegmentEnd -> {
                audioEngine.enqueueSegmentEnd(ev.segmentId)
            }

            is KarakuriServerEvent.TtsClear -> {
                audioEngine.clearPlaybackImmediate()
                synchronized(currentTurnAssistantText) { currentTurnAssistantText.clear() }
                scope.launch {
                    _state.update {
                        it.copy(
                            phase = if (isPaused.get()) VoicePhase.PAUSED else VoicePhase.LISTENING,
                            statusText = if (ev.reason == "barge_in") "聞き取り中…" else micFallbackStatusHint,
                            amplitudeNormalized = 0f,
                        )
                    }
                }
            }

            is KarakuriServerEvent.SessionEnded -> {
                scope.launch {
                    if (ev.reason == "error" && !ev.message.isNullOrBlank()) {
                        failAndClose(ev.message)
                    } else {
                        finishSessionCleanly()
                    }
                }
            }

            is KarakuriServerEvent.Error -> {
                Log.w(TAG, "Karakuri voice error (${ev.code}): ${ev.message}")
                scope.launch {
                    _state.update {
                        it.copy(
                            errorMessage = ev.message,
                            statusText = null,
                        )
                    }
                    evenG2Manager.postLiveText(ev.message, header = g2Header("エラー"))
                }
            }

            is KarakuriServerEvent.ApprovalPrompt -> {
                scope.launch {
                    val approval = ev.approval
                    _state.update { st ->
                        // 同じ id が再送されたら中身だけ差し替え、順番は保つ
                        val exists = st.pendingApprovals.any { it.id == approval.id }
                        st.copy(
                            pendingApprovals = if (exists) {
                                st.pendingApprovals.map { if (it.id == approval.id) approval else it }
                            } else {
                                st.pendingApprovals + approval
                            },
                        )
                    }
                    if (_state.value.activeApproval?.id == approval.id) {
                        evenG2Manager.postLiveText(
                            "${approval.title}\n「承認」か「拒否」で答えてください",
                            header = g2Header("承認待ち"),
                        )
                    }
                }
            }

            is KarakuriServerEvent.ApprovalClosed -> {
                scope.launch { removePendingApproval(ev.approvalId) }
            }

            is KarakuriServerEvent.Unknown -> Unit
        }
    }

    /**
     * 画面または通知のボタンで承認依頼に答える。答えは送ったらすぐ手元の一覧から外す
     * （サーバーからの `approval.closed` は既に外した id なら何もしない）。
     */
    fun decideApproval(approvalId: String, decision: KarakuriApprovalDecision) {
        if (_state.value.pendingApprovals.none { it.id == approvalId }) return
        sendWsText(KarakuriVoiceProtocol.encodeApprovalDecide(approvalId, decision))
        removePendingApproval(approvalId)
    }

    private fun removePendingApproval(approvalId: String) {
        _state.update { st ->
            st.copy(pendingApprovals = st.pendingApprovals.filterNot { it.id == approvalId })
        }
    }

    private fun startMicrophoneStreaming(ws: WebSocket, useG2Mic: Boolean) {
        val onFrame: (ByteArray, Float) -> Unit = { pcm, amp ->
            if (webSocket === ws && !shuttingDown.get() && !isPaused.get()) {
                ws.send(pcm.toByteString(0, pcm.size))
                if (_state.value.phase == VoicePhase.LISTENING) {
                    _state.update { it.copy(amplitudeNormalized = amp) }
                }
            }
        }

        if (useG2Mic) {
            audioEngine.startEvenG2Microphone(
                g2Header = g2Header(),
                onPcmFrame = onFrame,
                onFallbackNeeded = { reason ->
                    micFallbackStatusHint = reason
                    scope.launch {
                        _state.update { it.copy(statusText = reason) }
                    }
                    audioRouter.activateBuiltInMic()
                    audioEngine.startSystemMicrophone(
                        onPcmFrame = onFrame,
                        onError = { errMsg -> scope.launch { failAndClose(errMsg) } },
                    )
                },
            )
        } else {
            audioEngine.startSystemMicrophone(
                onPcmFrame = onFrame,
                onError = { errMsg -> scope.launch { failAndClose(errMsg) } },
            )
        }
    }

    private suspend fun prepareAudioAndG2(settings: AppSettings): Boolean {
        return when (settings.micInputSource) {
            MicInputSource.BUILT_IN -> {
                audioRouter.activateBuiltInMic()
                scope.launch(Dispatchers.IO) { prepareEvenG2DisplayIfEnabled(settings) }
                false
            }

            MicInputSource.BLUETOOTH -> {
                _state.update { it.copy(statusText = "Bluetoothマイク接続中…") }
                val routed = audioRouter.activateBluetoothMic(settings.earFunDeviceAddress)
                bluetoothCommActive = routed
                if (!routed) {
                    micFallbackStatusHint = "Bluetooth未接続のため本体マイクを使用中"
                }
                scope.launch(Dispatchers.IO) { prepareEvenG2DisplayIfEnabled(settings) }
                false
            }

            MicInputSource.EVEN_G2 -> {
                audioRouter.activateBuiltInMic()
                if (!settings.hasPairedEvenG2) {
                    micFallbackStatusHint = "Even G2 未設定のため本体マイクを使用中"
                    false
                } else {
                    _state.update { it.copy(statusText = "Even G2 マイク準備中…") }
                    val g2Ready = withContext(Dispatchers.IO) { prepareEvenG2ForMic(settings) }
                    _state.update { it.copy(evenG2Connected = evenG2Manager.isReady) }
                    if (!g2Ready) {
                        micFallbackStatusHint = "Even G2 マイク未接続のため本体マイクを使用中"
                    }
                    g2Ready
                }
            }
        }
    }

    private suspend fun prepareEvenG2DisplayIfEnabled(settings: AppSettings) {
        if (!settings.evenG2Enabled || !settings.hasPairedEvenG2) return
        runCatching {
            val connected = if (evenG2Manager.isReady) {
                true
            } else {
                evenG2Manager.connect(
                    leftAddress = settings.evenG2LeftAddress,
                    rightAddress = settings.evenG2RightAddress,
                    leftName = settings.evenG2LeftName,
                    rightName = settings.evenG2RightName,
                )
            }
            if (connected) {
                evenG2Manager.startSessionDisplay("聞いています...", header = g2Header())
            }
        }.onFailure { err ->
            Log.w(TAG, "Even G2 display preparation skipped", err)
        }
    }

    private suspend fun prepareEvenG2ForMic(settings: AppSettings): Boolean {
        if (!settings.hasPairedEvenG2) return false
        return runCatching {
            val needConnect = !evenG2Manager.hasAudioStreamCapability ||
                !evenG2Manager.isFullyHealthy(settings.evenG2LeftAddress, settings.evenG2RightAddress)
            if (needConnect) {
                evenG2Manager.connect(
                    leftAddress = settings.evenG2LeftAddress,
                    rightAddress = settings.evenG2RightAddress,
                    leftName = settings.evenG2LeftName,
                    rightName = settings.evenG2RightName,
                    forceDirect = true,
                )
            }
            if (evenG2Manager.isReady) {
                evenG2Manager.startSessionDisplay("聞いています...", header = g2Header())
            }
            evenG2Manager.hasAudioStreamCapability
        }.getOrElse { err ->
            Log.w(TAG, "Even G2 mic preparation failed", err)
            false
        }
    }

    fun togglePause() {
        val phase = _state.value.phase
        if (phase != VoicePhase.LISTENING && phase != VoicePhase.PAUSED) return
        val nextPaused = !isPaused.get()
        isPaused.set(nextPaused)
        audioEngine.setMicMuted(nextPaused)
        sendWsText(KarakuriVoiceProtocol.encodeInputMute(nextPaused))
        _state.update {
            it.copy(
                phase = if (nextPaused) VoicePhase.PAUSED else VoicePhase.LISTENING,
                amplitudeNormalized = 0f,
                statusText = if (nextPaused) "一時停止中" else micFallbackStatusHint,
            )
        }
        if (nextPaused) {
            evenG2Manager.postLiveText("一時停止中", header = g2Header("一時停止"))
        } else {
            evenG2Manager.postLiveText("聞いています...", header = g2Header())
        }
    }

    fun handleEarFunSingleTap() {
        val currentPhase = _state.value.phase
        if (currentPhase.isInterruptable) {
            Log.i(TAG, "EarFun single-tap during $currentPhase -> interrupt")
            interrupt()
        } else {
            Log.i(TAG, "EarFun single-tap during $currentPhase -> stopAndShutdown")
            stopAndShutdown()
        }
    }

    fun interrupt() {
        if (!_state.value.phase.isInterruptable) return
        audioEngine.clearPlaybackImmediate()
        ttsWrapper.stop()
        synchronized(currentTurnAssistantText) { currentTurnAssistantText.clear() }
        sendWsText(KarakuriVoiceProtocol.encodeInputInterrupt())
        isPaused.set(false)
        audioEngine.setMicMuted(false)
        _state.update {
            it.copy(
                phase = VoicePhase.LISTENING,
                recognizedText = "",
                statusText = micFallbackStatusHint,
                errorMessage = null,
                amplitudeNormalized = 0f,
            )
        }
        evenG2Manager.postLiveText("聞いています...", header = g2Header())
    }

    private suspend fun failAndClose(message: String) {
        shuttingDown.set(true)
        closeActiveSocketAndAudio()
        _state.update {
            it.copy(
                phase = VoicePhase.ERROR,
                pendingApprovals = emptyList(),
                errorMessage = message,
                statusText = null,
                amplitudeNormalized = 0f,
            )
        }
        evenG2Manager.postLiveText(message, header = g2Header("エラー"))
        delay(2_800L)
        finishSessionCleanly()
    }

    private fun closeActiveSocketAndAudio() {
        audioEngine.stopMicrophone()
        audioEngine.stopPlaybackPipeline()
        val ws = webSocket
        webSocket = null
        if (ws != null) {
            runCatching { ws.send(KarakuriVoiceProtocol.encodeSessionStop()) }
            runCatching { ws.close(1000, "closed") }
        }
    }

    private fun finishSessionCleanly() {
        shuttingDown.set(true)
        closeActiveSocketAndAudio()
        bluetoothCommActive = false
        audioRouter.resetRouting()
        evenG2Manager.endSessionDisplayAsync()
        _state.update {
            it.copy(
                isActive = false,
                phase = VoicePhase.IDLE,
                amplitudeNormalized = 0f,
                pendingApprovals = emptyList(),
            )
        }
        onSessionFinished()
    }

    /** ユーザーが通話を閉じる。Bot の作業も止める（通話だけを終えると、裏でスマホの操作などが続く） */
    fun stopAndShutdown() {
        shuttingDown.set(true)
        sendWsText(KarakuriVoiceProtocol.encodeInputInterrupt())
        sessionJob?.cancel()
        sessionJob = null
        g2ObserverJob?.cancel()
        g2ObserverJob = null
        ttsWrapper.stop()
        finishSessionCleanly()
    }

    fun release() {
        shuttingDown.set(true)
        sessionJob?.cancel()
        g2ObserverJob?.cancel()
        closeActiveSocketAndAudio()
        audioEngine.release()
        ttsWrapper.shutdown()
        bluetoothCommActive = false
        audioRouter.resetRouting()
        scope.cancel()
    }

    private fun sendWsText(jsonText: String) {
        val ws = webSocket ?: return
        runCatching { ws.send(jsonText) }
    }

    private fun formatFriendlyError(error: Throwable): String {
        return when (error) {
            is CloudflareAuthRequiredException -> "Cloudflare 認証切れです。設定画面から再ログインしてください"
            is HermesAuthException -> error.message ?: "Karakuri 認証エラーです。設定画面でログインを確認してください"
            else -> error.message?.take(120) ?: "通信エラーが発生しました"
        }
    }

    companion object {
        private const val TAG = "VoiceAssistantController"
    }
}
