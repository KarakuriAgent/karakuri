package app.hermes.voiceassistant.assistant

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.content.res.Configuration
import android.graphics.PixelFormat
import android.os.Build
import android.os.IBinder
import android.provider.Settings
import android.util.Log
import android.view.Gravity
import android.view.View
import android.view.WindowManager
import android.widget.FrameLayout
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.platform.ComposeView
import androidx.core.app.NotificationCompat
import androidx.lifecycle.LifecycleService
import androidx.lifecycle.setViewTreeLifecycleOwner
import androidx.savedstate.SavedStateRegistry
import androidx.savedstate.SavedStateRegistryController
import androidx.savedstate.SavedStateRegistryOwner
import androidx.savedstate.setViewTreeSavedStateRegistryOwner
import app.hermes.voiceassistant.HermesVoiceApplication
import app.hermes.voiceassistant.MainActivity
import app.hermes.voiceassistant.R
import app.hermes.voiceassistant.data.AgentTriggerSlot
import app.hermes.voiceassistant.data.MicInputSource
import app.hermes.voiceassistant.eveng2.EvenG2KeepAliveService
import app.hermes.voiceassistant.ui.assistant.AssistantPillBar
import app.hermes.voiceassistant.voice.AudioInputRouter
import app.hermes.voiceassistant.voice.KarakuriApprovalDecision
import app.hermes.voiceassistant.voice.KarakuriVoiceApproval
import app.hermes.voiceassistant.voice.SpeechRecognizerWrapper
import app.hermes.voiceassistant.voice.TextToSpeechWrapper
import app.hermes.voiceassistant.voice.VoiceAssistantController
import app.hermes.voiceassistant.voice.VoiceModeState
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/**
 * Shared live session state so lockscreen AssistantActivity can render the exact same
 * AssistantPillBar while AssistantService owns the foreground microphone/Hermes/TTS/G2 loop.
 */
object AssistantSessionBridge {
    private val _isRunning = MutableStateFlow(false)
    val isRunning: StateFlow<Boolean> = _isRunning.asStateFlow()

    @Volatile
    var controller: VoiceAssistantController? = null
        internal set

    @Volatile
    var activeProfileName: String = ""
        internal set

    @Volatile
    var activeSessionId: String? = null
        internal set

    private val _uiHidden = MutableStateFlow(false)

    /** Bot がスマホを操作している間は true。通話は続け、画面だけを隠す */
    val uiHidden: StateFlow<Boolean> = _uiHidden.asStateFlow()

    /** ロック画面から始めた通話で、[AssistantActivity] が画面を出しているか */
    @Volatile
    internal var shownInActivity = false

    /** 通話の画面が消えるまで待つ */
    suspend fun hideUi() {
        if (!_isRunning.value) return
        // 隠す処理と同じメインスレッドで待ち、必ず隠した後に進む
        withContext(Dispatchers.Main) {
            val waitMs = if (shownInActivity) ACTIVITY_HIDE_WAIT_MS else OVERLAY_HIDE_WAIT_MS
            _uiHidden.value = true
            delay(waitMs)
        }
    }

    fun showUi() {
        _uiHidden.value = false
    }

    internal fun setRunning(running: Boolean) {
        _isRunning.value = running
        if (!running) {
            activeSessionId = null
            _uiHidden.value = false
            shownInActivity = false
        }
    }

    private const val OVERLAY_HIDE_WAIT_MS = 150L
    private const val ACTIVITY_HIDE_WAIT_MS = 600L
}

class AssistantService : LifecycleService(), SavedStateRegistryOwner {

    private val savedStateRegistryController = SavedStateRegistryController.create(this)
    override val savedStateRegistry: SavedStateRegistry
        get() = savedStateRegistryController.savedStateRegistry

    private val serviceScope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)

    private var windowManager: WindowManager? = null
    private var overlayWrapper: FrameLayout? = null
    private var overlayParams: WindowManager.LayoutParams? = null
    private val isAtTopState = mutableStateOf(false)

    private lateinit var controller: VoiceAssistantController
    private var renderInActivity = false
    private var movedFromActivity = false

    @Volatile
    private var launchedFromVoiceCommand = false

    @Volatile
    private var preferredBtAddress = ""

    override fun onCreate() {
        savedStateRegistryController.performAttach()
        savedStateRegistryController.performRestore(null)
        super.onCreate()

        val app = application as HermesVoiceApplication
        controller = VoiceAssistantController(
            settingsRepository = app.settingsRepository,
            httpClient = app.hermesHttpClient,
            sttWrapper = SpeechRecognizerWrapper(this),
            ttsWrapper = TextToSpeechWrapper(this),
            audioRouter = AudioInputRouter(this),
            evenG2Manager = app.evenG2BleManager,
            onSessionFinished = { shutdown() },
        )
        AssistantSessionBridge.controller = controller

        serviceScope.launch {
            AssistantSessionBridge.uiHidden.collectLatest { hidden ->
                // 続けて操作するときに、出たり消えたりしないようにする
                if (!hidden) delay(UI_RETURN_DELAY_MS)
                applyUiHidden(hidden)
            }
        }

        // 承認待ちが変わるたびに承認通知を出し直す（画面が消えている・ロック中でも答えられるように）
        serviceScope.launch {
            controller.state
                .map { it.activeApproval }
                .distinctUntilChanged()
                .collect { approval -> updateApprovalNotification(approval) }
        }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        super.onStartCommand(intent, flags, startId)
        if (intent?.action == ACTION_STOP) {
            controller.stopAndShutdown()
            return START_NOT_STICKY
        }
        if (intent?.action == ACTION_APPROVAL_DECIDE) {
            val approvalId = intent.getStringExtra(EXTRA_APPROVAL_ID).orEmpty()
            val decision = KarakuriApprovalDecision.entries
                .firstOrNull { it.name == intent.getStringExtra(EXTRA_APPROVAL_DECISION) }
            if (approvalId.isNotEmpty() && decision != null) {
                controller.decideApproval(approvalId, decision)
            }
            if (!AssistantSessionBridge.isRunning.value) {
                // 通話が終わった後に古い通知のボタンが押された場合。何もせず止める
                cancelApprovalNotification()
                stopSelf(startId)
            }
            return START_NOT_STICKY
        }

        renderInActivity = intent?.getBooleanExtra(EXTRA_RENDER_IN_ACTIVITY, false) ?: false
        AssistantSessionBridge.shownInActivity = renderInActivity

        ensureNotificationChannel()
        val notification = buildForegroundNotification()
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            startForeground(
                NOTIFICATION_ID,
                notification,
                ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE or ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE,
            )
        } else {
            startForeground(NOTIFICATION_ID, notification)
        }

        AssistantSessionBridge.setRunning(true)
        (application as? HermesVoiceApplication)?.let { app ->
            app.hermesNotificationDispatcher.stopActivePlayback()
            app.companionNodeClient.sendDeviceStateChangedAsync()
        }

        val fromVoiceCommand = intent?.getBooleanExtra(EXTRA_FROM_VOICE_COMMAND, false) ?: false
        if (fromVoiceCommand) {
            launchedFromVoiceCommand = true
        }

        serviceScope.launch {
            val app = application as HermesVoiceApplication
            val settings = app.settingsRepository.getSettings()
            preferredBtAddress = settings.earFunDeviceAddress
            if (fromVoiceCommand && settings.micInputSource != MicInputSource.BLUETOOTH) {
                // Release HFP VR immediately when not using the Bluetooth mic so A2DP & built-in/G2 mic stay clean
                app.earFunClip2SppManager.stopHfpVoiceRecognitionBestEffort(settings.earFunDeviceAddress)
                launchedFromVoiceCommand = false
            }
            val hasAnyBtPerm = app.evenG2BleManager.hasBlePermissions() ||
                app.earFunClip2SppManager.hasBluetoothConnectPermission()
            if ((settings.needsBluetoothKeepAliveService && hasAnyBtPerm) || settings.needsCompanionKeepAlive) {
                EvenG2KeepAliveService.start(this@AssistantService)
            }
            if (!renderInActivity && overlayWrapper == null && Settings.canDrawOverlays(this@AssistantService)) {
                isAtTopState.value = settings.overlayAtTop
                addOverlayWindow(settings.overlayAtTop)
            }
        }

        val triggerSlot = AgentTriggerSlot.fromNameOrNull(intent?.getStringExtra(EXTRA_TRIGGER_SLOT))
            ?: AgentTriggerSlot.VOICE_COMMAND
        val profileOverride = if (intent?.hasExtra(EXTRA_PROFILE_OVERRIDE) == true) {
            intent.getStringExtra(EXTRA_PROFILE_OVERRIDE) ?: ""
        } else {
            null
        }
        controller.start(
            triggerSlot = triggerSlot,
            externalProfileOverride = profileOverride,
        )
        return START_NOT_STICKY
    }

    /** 通話の画面を隠す・戻す。[AssistantActivity] は隠すときに自分で閉じるので、戻すときは重ねる窓で出す */
    private suspend fun applyUiHidden(hidden: Boolean) {
        if (hidden) {
            if (renderInActivity) {
                renderInActivity = false
                AssistantSessionBridge.shownInActivity = false
                movedFromActivity = true
            }
            setOverlayShown(false)
            return
        }
        setOverlayShown(true)
        if (movedFromActivity) {
            // ここで次の操作が始まると取り消されるので、読み終えてから印を消す
            val atTop = (application as HermesVoiceApplication).settingsRepository.getSettings().overlayAtTop
            movedFromActivity = false
            if (AssistantSessionBridge.isRunning.value && !renderInActivity && overlayWrapper == null &&
                Settings.canDrawOverlays(this)
            ) {
                isAtTopState.value = atTop
                addOverlayWindow(atTop)
            }
        }
    }

    /** 隠している間は、窓がタッチを受けないようにもする */
    private fun setOverlayShown(shown: Boolean) {
        val wrapper = overlayWrapper ?: return
        val lp = overlayParams ?: return
        wrapper.visibility = if (shown) View.VISIBLE else View.INVISIBLE
        lp.flags = if (shown) {
            lp.flags and WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE.inv()
        } else {
            lp.flags or WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE
        }
        runCatching { windowManager?.updateViewLayout(wrapper, lp) }
    }

    private fun overlayMarginPx(): Int = (OVERLAY_MARGIN_DP * resources.displayMetrics.density).toInt()

    private fun overlayWidthPx(wm: WindowManager): Int =
        wm.maximumWindowMetrics.bounds.width() - overlayMarginPx() * 2

    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        val wrapper = overlayWrapper ?: return
        val lp = overlayParams ?: return
        val wm = windowManager ?: return
        lp.width = overlayWidthPx(wm)
        lp.y = overlayMarginPx()
        runCatching { wm.updateViewLayout(wrapper, lp) }
    }

    /**
     * 窓は、見えているバーと同じ大きさにする。透明な部分があると、タッチを無視しても
     * 後ろのアプリには渡らず、そこが押せなくなる。余白は窓の位置で空ける。
     */
    private fun addOverlayWindow(atTop: Boolean) {
        val wm = getSystemService(Context.WINDOW_SERVICE) as WindowManager
        windowManager = wm
        val lp = WindowManager.LayoutParams(
            overlayWidthPx(wm),
            WindowManager.LayoutParams.WRAP_CONTENT,
            WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
            WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL or
                WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or
                WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN or
                WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON,
            PixelFormat.TRANSLUCENT,
        ).apply {
            gravity = overlayGravity(atTop)
            y = overlayMarginPx()
        }
        overlayParams = lp

        val wrapper = FrameLayout(this).apply {
            setViewTreeLifecycleOwner(this@AssistantService)
            setViewTreeSavedStateRegistryOwner(this@AssistantService)
        }

        val composeView = ComposeView(this).apply {
            setViewTreeLifecycleOwner(this@AssistantService)
            setViewTreeSavedStateRegistryOwner(this@AssistantService)
            setContent {
                val voiceState: VoiceModeState by controller.state.collectAsState()
                val topMode = isAtTopState.value
                AssistantPillBar(
                    state = voiceState,
                    isAtTop = topMode,
                    showPositionToggle = true,
                    onTogglePause = { controller.togglePause() },
                    onInterrupt = { controller.interrupt() },
                    onTogglePosition = { toggleOverlayPosition() },
                    onClose = { controller.stopAndShutdown() },
                    fillsWindow = true,
                    onApprovalDecision = { id, decision -> controller.decideApproval(id, decision) },
                )
            }
        }

        wrapper.addView(
            composeView,
            FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.WRAP_CONTENT),
        )

        runCatching {
            wm.addView(wrapper, lp)
            overlayWrapper = wrapper
            if (AssistantSessionBridge.uiHidden.value) setOverlayShown(false)
        }.onFailure { err ->
            Log.e(TAG, "Failed to attach overlay window", err)
        }
    }

    private fun overlayGravity(atTop: Boolean): Int =
        (if (atTop) Gravity.TOP else Gravity.BOTTOM) or Gravity.CENTER_HORIZONTAL

    private fun toggleOverlayPosition() {
        val nextTop = !isAtTopState.value
        isAtTopState.value = nextTop
        val lp = overlayParams ?: return
        val wrapper = overlayWrapper ?: return
        val wm = windowManager ?: return
        lp.gravity = overlayGravity(nextTop)
        runCatching { wm.updateViewLayout(wrapper, lp) }
        serviceScope.launch {
            (application as HermesVoiceApplication).settingsRepository.updateOverlayAtTop(nextTop)
        }
    }

    private fun removeOverlayWindow() {
        val wrapper = overlayWrapper ?: return
        overlayWrapper = null
        runCatching { windowManager?.removeView(wrapper) }
    }

    private fun releaseHfpVrIfNeeded() {
        if (!launchedFromVoiceCommand) return
        launchedFromVoiceCommand = false
        (application as? HermesVoiceApplication)
            ?.earFunClip2SppManager
            ?.stopHfpVoiceRecognitionBestEffort(preferredBtAddress)
    }

    private fun shutdown() {
        cancelApprovalNotification()
        releaseHfpVrIfNeeded()
        removeOverlayWindow()
        AssistantSessionBridge.setRunning(false)
        (application as? HermesVoiceApplication)?.let { app ->
            app.companionNodeClient.sendDeviceStateChangedAsync()
            app.hermesNotificationDispatcher.flushDeferredAfterVoiceSession()
        }
        stopForeground(STOP_FOREGROUND_REMOVE)
        stopSelf()
    }

    override fun onDestroy() {
        cancelApprovalNotification()
        releaseHfpVrIfNeeded()
        removeOverlayWindow()
        AssistantSessionBridge.setRunning(false)
        if (AssistantSessionBridge.controller === controller) {
            AssistantSessionBridge.controller = null
        }
        (application as? HermesVoiceApplication)?.let { app ->
            app.companionNodeClient.sendDeviceStateChangedAsync()
            app.hermesNotificationDispatcher.flushDeferredAfterVoiceSession()
        }
        controller.release()
        serviceScope.cancel()
        super.onDestroy()
    }

    override fun onBind(intent: Intent): IBinder? {
        super.onBind(intent)
        return null
    }

    private fun ensureNotificationChannel() {
        val nm = getSystemService(NotificationManager::class.java)
        val channel = NotificationChannel(
            CHANNEL_ID,
            getString(R.string.notification_channel_assistant),
            NotificationManager.IMPORTANCE_LOW,
        ).apply {
            description = getString(R.string.notification_channel_assistant_desc)
            setShowBadge(false)
        }
        nm.createNotificationChannel(channel)
    }

    /**
     * 承認依頼を音声通話の通知とは別に、目立つ通知（ヘッドアップ・ロック画面）として出す。
     * ボタンは「承認」「拒否」の 2 つだけ。承認はロック中なら解除を求める（拒否はそのまま押せる）。
     */
    private fun updateApprovalNotification(approval: KarakuriVoiceApproval?) {
        if (approval == null) {
            cancelApprovalNotification()
            return
        }
        val nm = getSystemService(NotificationManager::class.java) ?: return
        if (!nm.areNotificationsEnabled()) return
        nm.createNotificationChannel(
            NotificationChannel(
                APPROVAL_CHANNEL_ID,
                "道具の承認（音声通話中）",
                NotificationManager.IMPORTANCE_HIGH,
            ).apply {
                description = "音声通話中に Bot が道具の承認を求めたときの通知"
                setShowBadge(false)
                lockscreenVisibility = Notification.VISIBILITY_PUBLIC
                // 通話の音声（読み上げ・マイク）に通知音が混ざらないよう、音は鳴らさず振動だけにする
                setSound(null, null)
                enableVibration(true)
            },
        )

        val title = buildString {
            append("承認待ち")
            if (approval.agentName.isNotBlank()) append(" · ${approval.agentName}")
        }
        val body = listOfNotNull(approval.title, approval.detail).joinToString("\n")
        val openIntent = PendingIntent.getActivity(
            this,
            0,
            Intent(this, MainActivity::class.java),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
        val approveAction = NotificationCompat.Action.Builder(
            0,
            "承認",
            approvalDecisionIntent(approval.id, KarakuriApprovalDecision.APPROVE),
        ).setAuthenticationRequired(true).build()
        val denyAction = NotificationCompat.Action.Builder(
            0,
            "拒否",
            approvalDecisionIntent(approval.id, KarakuriApprovalDecision.DENY),
        ).build()

        val notification = NotificationCompat.Builder(this, APPROVAL_CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_mic_notification)
            .setContentTitle(title)
            .setContentText(approval.title)
            .setStyle(NotificationCompat.BigTextStyle().bigText(body))
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setOngoing(true)
            .setContentIntent(openIntent)
            .addAction(denyAction)
            .addAction(approveAction)
            .build()
        runCatching { nm.notify(APPROVAL_NOTIFICATION_ID, notification) }
            .onFailure { err -> Log.w(TAG, "Failed to post approval notification", err) }
    }

    private fun approvalDecisionIntent(approvalId: String, decision: KarakuriApprovalDecision): PendingIntent {
        val intent = Intent(this, AssistantService::class.java)
            .setAction(ACTION_APPROVAL_DECIDE)
            .putExtra(EXTRA_APPROVAL_ID, approvalId)
            .putExtra(EXTRA_APPROVAL_DECISION, decision.name)
        // 依頼ごと・答えごとに別の PendingIntent にして、古い通知のボタンが新しい依頼に答えないようにする
        val requestCode = (approvalId + decision.name).hashCode()
        return PendingIntent.getService(
            this,
            requestCode,
            intent,
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
    }

    private fun cancelApprovalNotification() {
        getSystemService(NotificationManager::class.java)?.cancel(APPROVAL_NOTIFICATION_ID)
    }

    private fun buildForegroundNotification(): Notification {
        val openSettingsIntent = PendingIntent.getActivity(
            this,
            0,
            Intent(this, MainActivity::class.java),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
        val stopIntent = PendingIntent.getService(
            this,
            1,
            Intent(this, AssistantService::class.java).setAction(ACTION_STOP),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
        return NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_mic_notification)
            .setContentTitle(getString(R.string.notification_assistant_title))
            .setContentText(getString(R.string.notification_assistant_text))
            .setOngoing(true)
            .setContentIntent(openSettingsIntent)
            .addAction(0, "終了", stopIntent)
            .build()
    }

    companion object {
        private const val TAG = "AssistantService"
        private const val UI_RETURN_DELAY_MS = 700L
        private const val OVERLAY_MARGIN_DP = 10
        private const val CHANNEL_ID = "hermes_voice_assistant"
        private const val NOTIFICATION_ID = 2001
        private const val APPROVAL_CHANNEL_ID = "karakuri_voice_approval"
        private const val APPROVAL_NOTIFICATION_ID = 2002
        const val EXTRA_RENDER_IN_ACTIVITY = "extra_render_in_activity"
        const val EXTRA_TRIGGER_SLOT = "extra_trigger_slot"
        const val EXTRA_PROFILE_OVERRIDE = "extra_profile_override"
        const val EXTRA_FROM_VOICE_COMMAND = "extra_from_voice_command"
        const val ACTION_STOP = "app.hermes.voiceassistant.ACTION_STOP"
        const val ACTION_APPROVAL_DECIDE = "app.hermes.voiceassistant.ACTION_APPROVAL_DECIDE"
        const val EXTRA_APPROVAL_ID = "extra_approval_id"
        const val EXTRA_APPROVAL_DECISION = "extra_approval_decision"
    }
}
