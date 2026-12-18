package app.hermes.voiceassistant.companion

import android.Manifest
import android.app.KeyguardManager
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.media.AudioAttributes
import android.media.AudioDeviceInfo
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.os.Build
import android.os.PowerManager
import android.os.SystemClock
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.RemoteInput
import androidx.core.content.ContextCompat
import app.hermes.voiceassistant.R
import app.hermes.voiceassistant.assistant.AssistantActivity
import app.hermes.voiceassistant.assistant.AssistantSessionBridge
import app.hermes.voiceassistant.data.AppSettings
import app.hermes.voiceassistant.data.SettingsRepository
import app.hermes.voiceassistant.eveng2.EvenG2BleManager
import app.hermes.voiceassistant.voice.TextToSpeechWrapper
import app.hermes.voiceassistant.voice.VoicePromptProcessor
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.decodeFromString
import kotlinx.serialization.encodeToString

data class PendingReplyContext(
    val profile: String,
    val profileLabel: String,
    val sessionId: String,
    val eventId: Long,
    val expiresAtElapsedMs: Long,
)

/**
 * Coordinates proactive notifications arriving from Companion Bridge:
 * 1. Always posts an Android BigTextStyle notification (full text preserved + tap/RemoteInput reply)
 * 2. Caches recent Bot Chat history locally for instant EarFun left-tap replay
 * 3. Arbitrates Even G2 HUD + Earphone TTS (with audio ducking, no accidental phone speaker blast)
 * 4. Defers proactive G2/TTS while voice mode is active, and suppresses duplicate active-session turns
 */
class HermesNotificationDispatcher(
    private val context: Context,
    private val settingsRepository: SettingsRepository,
    private val evenG2Manager: EvenG2BleManager,
) {
    private val appContext = context.applicationContext
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val prefs = appContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
    private val playbackMutex = Mutex()
    private val deferredLock = Any()
    private val deferredWhileVoiceActive = ArrayDeque<CompanionNotification>()

    @Volatile
    private var ttsWrapper: TextToSpeechWrapper? = null

    @Volatile
    private var activePlaybackJob: Job? = null

    @Volatile
    private var pendingReplyContext: PendingReplyContext? = null

    private val _isPlayingProactive = MutableStateFlow(false)
    val isPlayingProactive: StateFlow<Boolean> = _isPlayingProactive.asStateFlow()

    private val _recentHistory = MutableStateFlow(loadHistory())
    val recentHistory: StateFlow<List<CompanionNotification>> = _recentHistory.asStateFlow()

    fun buildDeviceState(): CompanionDeviceState {
        val am = appContext.getSystemService(AudioManager::class.java)
        val km = appContext.getSystemService(KeyguardManager::class.java)
        return CompanionDeviceState(
            evenG2Connected = evenG2Manager.isReady,
            earphoneConnected = isEarphoneOutputConnected(),
            screenUnlocked = km?.isKeyguardLocked == false,
            inCall = isInVoiceCall(am),
            voiceModeActive = AssistantSessionBridge.isRunning.value,
            activeVoiceProfile = AssistantSessionBridge.activeProfileName,
            activeVoiceSessionId = AssistantSessionBridge.activeSessionId.orEmpty(),
        )
    }

    fun isEarphoneOutputConnected(): Boolean {
        val am = appContext.getSystemService(AudioManager::class.java) ?: return false
        val outputs = runCatching { am.getDevices(AudioManager.GET_DEVICES_OUTPUTS) }.getOrDefault(emptyArray())
        return outputs.any { dev ->
            dev.type == AudioDeviceInfo.TYPE_BLUETOOTH_A2DP ||
                dev.type == AudioDeviceInfo.TYPE_BLE_HEADSET ||
                dev.type == AudioDeviceInfo.TYPE_WIRED_HEADSET ||
                dev.type == AudioDeviceInfo.TYPE_WIRED_HEADPHONES ||
                dev.type == AudioDeviceInfo.TYPE_USB_HEADSET
        }
    }

    fun handleIncomingNotification(notification: CompanionNotification) {
        if (notification.body.isBlank()) return
        cacheHistoryEntry(notification)

        // If the user is actively talking in voice mode on this exact Bot Chat, VoiceAssistantController
        // already displays & speaks it live — avoid duplicate notification/TTS.
        if (AssistantSessionBridge.isRunning.value && isSameActiveVoiceSession(notification)) {
            Log.d(TAG, "Skipping proactive notification for active voice Bot Chat (eventId=${notification.eventId})")
            return
        }

        // 1. Always preserve full text in Android notification shade so nothing is ever lost
        postAndroidNotification(notification)

        // 2. If voice mode is active on another profile, defer G2/TTS until voice mode ends
        if (AssistantSessionBridge.isRunning.value) {
            synchronized(deferredLock) {
                while (deferredWhileVoiceActive.size >= MAX_DEFERRED) {
                    deferredWhileVoiceActive.removeFirst()
                }
                deferredWhileVoiceActive.addLast(notification)
            }
            return
        }

        scope.launch {
            val settings = settingsRepository.getSettings()
            deliverToWearables(notification, settings, forceReplay = false)
        }
    }

    fun flushDeferredAfterVoiceSession() {
        val next = synchronized(deferredLock) {
            if (deferredWhileVoiceActive.isEmpty()) null else deferredWhileVoiceActive.removeFirst()
        } ?: return

        scope.launch {
            delay(500L)
            if (AssistantSessionBridge.isRunning.value) return@launch
            val settings = settingsRepository.getSettings()
            deliverToWearables(next, settings, forceReplay = false)
        }
    }

    /**
     * Replays the latest Bot Chat message (e.g. from EarFun Left 1-tap or notification action).
     */
    fun replayLatestHistory(
        profileFilter: String? = null,
        fetchFallback: (suspend () -> List<CompanionNotification>)? = null,
    ) {
        scope.launch {
            val settings = settingsRepository.getSettings()
            val normFilter = profileFilter?.let { CompanionProtocol.normalizeProfile(it) }
            if (fetchFallback != null) {
                val fetched = withTimeoutOrNull(4_000L) {
                    runCatching { fetchFallback() }.getOrDefault(emptyList())
                }.orEmpty()
                if (fetched.isNotEmpty()) {
                    fetched.reversed().forEach { cacheHistoryEntry(it) }
                }
            }
            val target = findLatestCached(normFilter)
            if (target == null) {
                if (settings.evenG2Enabled && evenG2Manager.isReady) {
                    evenG2Manager.showNotificationDisplayAsync(
                        appLabel = "Karakuri",
                        body = "Bot Chat の受信履歴はまだありません",
                        durationSeconds = 5,
                        deferForAssistant = false,
                    )
                }
                return@launch
            }
            deliverToWearables(target, settings, forceReplay = true)
        }
    }

    fun replayNotificationById(eventId: Long) {
        scope.launch {
            val target = _recentHistory.value.firstOrNull { it.eventId == eventId } ?: return@launch
            val settings = settingsRepository.getSettings()
            deliverToWearables(target, settings, forceReplay = true)
        }
    }

    fun stopActivePlayback() {
        val job = activePlaybackJob
        activePlaybackJob = null
        job?.cancel()
        ttsWrapper?.stop()
        _isPlayingProactive.value = false
        evenG2Manager.dismissProactiveDisplayAsync()
    }

    fun consumeReplyWindowIfActive(): PendingReplyContext? {
        val current = pendingReplyContext ?: return null
        pendingReplyContext = null
        return if (SystemClock.elapsedRealtime() <= current.expiresAtElapsedMs) current else null
    }

    private suspend fun deliverToWearables(
        notification: CompanionNotification,
        settings: AppSettings,
        forceReplay: Boolean,
    ) {
        val am = appContext.getSystemService(AudioManager::class.java)
        val inCall = isInVoiceCall(am)
        val earphoneConnected = isEarphoneOutputConnected()

        val shouldShowG2 = settings.evenG2Enabled &&
            evenG2Manager.isReady &&
            (forceReplay || (settings.companionAutoEvenG2 && notification.wantsEvenG2))

        val allowSpeak = forceReplay || (settings.companionAutoEarphoneTts && notification.wantsEarphoneTts)
        val canRouteAudio = earphoneConnected ||
            (forceReplay && !inCall) ||
            (notification.isUrgent && settings.companionSpeakerFallbackUrgent)
        val shouldSpeak = allowSpeak && !inCall && canRouteAudio

        if (!shouldShowG2 && !shouldSpeak) {
            armReplyWindow(notification, settings)
            return
        }

        val effectiveText = prepareSpokenText(notification, settings.companionMaxSpokenChars)
        if (effectiveText.isBlank()) return

        // Cancel any previous proactive playback cleanly
        activePlaybackJob?.cancel()
        val job = scope.launch {
            playbackMutex.withLock {
                val wl = acquireWakeLock(35_000L)
                var focusReq: AudioFocusRequest? = null
                try {
                    _isPlayingProactive.value = true
                    if (shouldSpeak) {
                        val sentences = VoicePromptProcessor.splitIntoSentences(effectiveText)
                        if (sentences.isNotEmpty()) {
                            if (shouldShowG2) {
                                evenG2Manager.showProactiveTextAsync(
                                    header = notification.profileLabel,
                                    body = sentences.first(),
                                )
                            }
                            focusReq = requestDuckingAudioFocus(am)
                            val tts = getOrCreateTts()
                            val spokeOk = tts.speakSentences(
                                sentences = sentences,
                                speechRate = settings.ttsSpeechRate,
                                pitch = settings.ttsPitch,
                                languageTag = settings.languageTag,
                                useVoiceCommunicationStream = false,
                                onSentenceStart = { sentence, _ ->
                                    if (shouldShowG2) {
                                        evenG2Manager.showProactiveTextAsync(
                                            header = notification.profileLabel,
                                            body = sentence,
                                        )
                                    }
                                },
                            )
                            if (shouldShowG2) {
                                if (spokeOk) {
                                    delay(1_800L)
                                    evenG2Manager.dismissProactiveDisplayAsync()
                                } else {
                                    // TTS failed -> keep full text visible on G2 for configured duration
                                    evenG2Manager.showNotificationDisplayAsync(
                                        appLabel = notification.profileLabel,
                                        body = effectiveText,
                                        durationSeconds = settings.evenG2NotificationDurationSeconds,
                                        deferForAssistant = false,
                                    )
                                }
                            }
                        }
                    } else if (shouldShowG2) {
                        evenG2Manager.showNotificationDisplayAsync(
                            appLabel = notification.profileLabel,
                            body = effectiveText,
                            durationSeconds = settings.evenG2NotificationDurationSeconds,
                            deferForAssistant = false,
                        )
                    }
                    armReplyWindow(notification, settings)
                } catch (e: CancellationException) {
                    ttsWrapper?.stop()
                    evenG2Manager.dismissProactiveDisplayAsync()
                    throw e
                } finally {
                    _isPlayingProactive.value = false
                    abandonAudioFocus(am, focusReq)
                    releaseWakeLock(wl)
                }
            }
        }
        activePlaybackJob = job
    }

    private fun prepareSpokenText(notification: CompanionNotification, maxChars: Int): String {
        val raw = notification.spokenText.ifBlank { notification.body }
        val cleaned = VoicePromptProcessor.cleanForSpeechAndHud(raw)
        if (maxChars <= 0 || cleaned.length <= maxChars) return cleaned
        val cut = cleaned.take(maxChars).trimEnd()
        return "$cut…（続きは通知欄へ）"
    }

    private fun armReplyWindow(notification: CompanionNotification, settings: AppSettings) {
        val windowSec = if (notification.replyWindowSec > 0) {
            minOf(notification.replyWindowSec, settings.companionReplyWindowSeconds.coerceAtLeast(notification.replyWindowSec))
        } else {
            settings.companionReplyWindowSeconds
        }
        if (windowSec <= 0) {
            pendingReplyContext = null
            return
        }
        pendingReplyContext = PendingReplyContext(
            profile = notification.profile,
            profileLabel = notification.profileLabel,
            sessionId = notification.sessionId,
            eventId = notification.eventId,
            expiresAtElapsedMs = SystemClock.elapsedRealtime() + windowSec * 1_000L,
        )
    }

    private fun postAndroidNotification(notification: CompanionNotification) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            val granted = ContextCompat.checkSelfPermission(
                appContext,
                Manifest.permission.POST_NOTIFICATIONS,
            ) == PackageManager.PERMISSION_GRANTED
            if (!granted) return
        }

        ensureNotificationChannel()
        val nm = appContext.getSystemService(NotificationManager::class.java) ?: return
        val notifId = NOTIFICATION_ID_BASE + ((notification.eventId % 1000L).toInt().coerceAtLeast(1))

        val tapIntent = Intent(appContext, AssistantActivity::class.java).apply {
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
            putExtra(AssistantActivity.EXTRA_PROFILE_OVERRIDE, notification.profile)
        }
        val contentPi = PendingIntent.getActivity(
            appContext,
            notifId,
            tapIntent,
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )

        val replayIntent = Intent(appContext, CompanionNotificationActionReceiver::class.java).apply {
            action = CompanionNotificationActionReceiver.ACTION_REPLAY_NOTIFICATION
            putExtra(CompanionNotificationActionReceiver.EXTRA_EVENT_ID, notification.eventId)
        }
        val replayPi = PendingIntent.getBroadcast(
            appContext,
            notifId + 10_000,
            replayIntent,
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )

        val remoteInput = RemoteInput.Builder(CompanionNotificationActionReceiver.KEY_TEXT_REPLY)
            .setLabel("${notification.profileLabel} へ返信")
            .build()
        val replyIntent = Intent(appContext, CompanionNotificationActionReceiver::class.java).apply {
            action = CompanionNotificationActionReceiver.ACTION_DIRECT_REPLY
            putExtra(CompanionNotificationActionReceiver.EXTRA_EVENT_ID, notification.eventId)
            putExtra(CompanionNotificationActionReceiver.EXTRA_NOTIFICATION_ID, notifId)
            putExtra(CompanionNotificationActionReceiver.EXTRA_PROFILE, notification.profile)
            putExtra(CompanionNotificationActionReceiver.EXTRA_SESSION_ID, notification.sessionId)
            putExtra(CompanionNotificationActionReceiver.EXTRA_PROFILE_LABEL, notification.profileLabel)
        }
        val replyFlags = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            PendingIntent.FLAG_MUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        } else {
            PendingIntent.FLAG_UPDATE_CURRENT
        }
        val replyPi = PendingIntent.getBroadcast(
            appContext,
            notifId + 20_000,
            replyIntent,
            replyFlags,
        )
        val replyAction = NotificationCompat.Action.Builder(
            0,
            "テキスト返信",
            replyPi,
        ).addRemoteInput(remoteInput).build()

        val priority = if (notification.isUrgent) {
            NotificationCompat.PRIORITY_HIGH
        } else {
            NotificationCompat.PRIORITY_DEFAULT
        }

        val built = NotificationCompat.Builder(appContext, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_mic_notification)
            .setContentTitle(notification.title.ifBlank { notification.profileLabel })
            .setContentText(notification.body)
            .setStyle(NotificationCompat.BigTextStyle().bigText(notification.body))
            .setAutoCancel(true)
            .setPriority(priority)
            .setContentIntent(contentPi)
            .addAction(replyAction)
            .addAction(0, "G2・音声で再生", replayPi)
            .build()

        nm.notify(notifId, built)
    }

    private fun ensureNotificationChannel() {
        val nm = appContext.getSystemService(NotificationManager::class.java) ?: return
        val channel = NotificationChannel(
            CHANNEL_ID,
            "Karakuri 自律通知 (Bot Chat)",
            NotificationManager.IMPORTANCE_DEFAULT,
        ).apply {
            description = "Karakuri エージェントの自律発話・スケジュール結果を通知欄に保存します"
        }
        nm.createNotificationChannel(channel)
    }

    private fun isSameActiveVoiceSession(notification: CompanionNotification): Boolean {
        val activeSessionId = AssistantSessionBridge.activeSessionId
        if (!activeSessionId.isNullOrBlank() && notification.sessionId.isNotBlank() &&
            activeSessionId == notification.sessionId
        ) {
            return true
        }
        val activeProf = CompanionProtocol.normalizeProfile(AssistantSessionBridge.activeProfileName)
        return activeProf == CompanionProtocol.normalizeProfile(notification.profile)
    }

    private fun isInVoiceCall(am: AudioManager?): Boolean {
        val mode = am?.mode ?: return false
        return mode == AudioManager.MODE_IN_CALL ||
            mode == AudioManager.MODE_IN_COMMUNICATION ||
            mode == AudioManager.MODE_RINGTONE
    }

    private suspend fun getOrCreateTts(): TextToSpeechWrapper {
        val existing = ttsWrapper
        if (existing != null) return existing
        return withContext(Dispatchers.Main) {
            ttsWrapper ?: TextToSpeechWrapper(appContext).also { ttsWrapper = it }
        }
    }

    private fun requestDuckingAudioFocus(am: AudioManager?): AudioFocusRequest? {
        if (am == null) return null
        val attrs = AudioAttributes.Builder()
            .setUsage(AudioAttributes.USAGE_ASSISTANCE_ACCESSIBILITY)
            .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
            .build()
        val req = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK)
            .setAudioAttributes(attrs)
            .setAcceptsDelayedFocusGain(false)
            .build()
        runCatching { am.requestAudioFocus(req) }
        return req
    }

    private fun abandonAudioFocus(am: AudioManager?, req: AudioFocusRequest?) {
        if (am != null && req != null) {
            runCatching { am.abandonAudioFocusRequest(req) }
        }
    }

    private fun acquireWakeLock(timeoutMs: Long): PowerManager.WakeLock? {
        val pm = appContext.getSystemService(PowerManager::class.java) ?: return null
        return runCatching {
            pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "hermes:proactive_play").apply {
                setReferenceCounted(false)
                acquire(timeoutMs)
            }
        }.getOrNull()
    }

    private fun releaseWakeLock(wl: PowerManager.WakeLock?) {
        if (wl != null && wl.isHeld) {
            runCatching { wl.release() }
        }
    }

    private fun findLatestCached(normProfile: String?): CompanionNotification? {
        val list = _recentHistory.value
        if (normProfile == null) return list.firstOrNull()
        return list.firstOrNull { CompanionProtocol.normalizeProfile(it.profile) == normProfile }
            ?: list.firstOrNull()
    }

    @Synchronized
    private fun cacheHistoryEntry(entry: CompanionNotification) {
        val filtered = _recentHistory.value.filterNot {
            (entry.eventId > 0L && it.eventId == entry.eventId) ||
                (entry.eventId == 0L && it.body == entry.body && it.createdAtMs == entry.createdAtMs)
        }
        val updated = (listOf(entry) + filtered).take(MAX_HISTORY_ITEMS)
        _recentHistory.value = updated
        runCatching {
            prefs.edit().putString(KEY_HISTORY_JSON, CompanionProtocol.json.encodeToString(updated)).apply()
        }
    }

    private fun loadHistory(): List<CompanionNotification> {
        val raw = prefs.getString(KEY_HISTORY_JSON, null) ?: return emptyList()
        return runCatching {
            CompanionProtocol.json.decodeFromString<List<CompanionNotification>>(raw)
        }.getOrDefault(emptyList())
    }

    companion object {
        private const val TAG = "HermesNotifDispatcher"
        private const val PREFS_NAME = "hermes_companion_history"
        private const val KEY_HISTORY_JSON = "recent_notifications_v1"
        private const val CHANNEL_ID = "hermes_companion_notifications"
        private const val NOTIFICATION_ID_BASE = 4000
        private const val MAX_HISTORY_ITEMS = 20
        private const val MAX_DEFERRED = 10
    }
}
