package app.hermes.voiceassistant.notification

import android.app.Notification
import android.content.Context
import android.os.SystemClock
import android.service.notification.NotificationListenerService
import android.service.notification.StatusBarNotification
import android.util.Log
import androidx.core.app.NotificationManagerCompat
import app.hermes.voiceassistant.HermesVoiceApplication
import app.hermes.voiceassistant.assistant.AssistantSessionBridge
import app.hermes.voiceassistant.data.AppSettings
import app.hermes.voiceassistant.eveng2.EvenG2KeepAliveService
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import java.util.concurrent.ConcurrentHashMap

data class ActiveNotificationItem(
    val packageName: String,
    val appLabel: String,
    val title: String,
    val body: String,
    val postedAtMs: Long,
)

/**
 * Strictly read-only NotificationListenerService that mirrors notifications from
 * user-selected apps exclusively to Even Realities G2 for the configured duration.
 *
 * - Never cancels, dismisses, or modifies any original phone notification
 * - Never posts an additional phone notification and never speaks via TTS
 * - Never interrupts an active Hermes Voice Assistant session
 */
class EvenG2NotificationListenerService : NotificationListenerService() {

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    private val appLabelCache = ConcurrentHashMap<String, String>()

    @Volatile
    private var latestSettings: AppSettings = AppSettings()

    @Volatile
    private var lastSignature: String = ""

    @Volatile
    private var lastShownElapsedMs: Long = 0L

    override fun onCreate() {
        super.onCreate()
        val app = application as? HermesVoiceApplication ?: return
        scope.launch {
            app.settingsRepository.settingsFlow.collect { settings ->
                latestSettings = settings
            }
        }
    }

    override fun onListenerConnected() {
        super.onListenerConnected()
        activeInstance = this
        val app = application as? HermesVoiceApplication ?: return
        scope.launch {
            val settings = app.settingsRepository.getSettings()
            latestSettings = settings
            val hasAnyBt = app.evenG2BleManager.hasBlePermissions() ||
                app.earFunClip2SppManager.hasBluetoothConnectPermission()
            if ((settings.needsBluetoothKeepAliveService && hasAnyBt) || settings.needsCompanionKeepAlive) {
                EvenG2KeepAliveService.start(this@EvenG2NotificationListenerService)
            }
        }
    }

    override fun onListenerDisconnected() {
        if (activeInstance === this) {
            activeInstance = null
        }
        super.onListenerDisconnected()
    }

    override fun onDestroy() {
        if (activeInstance === this) {
            activeInstance = null
        }
        scope.cancel()
        super.onDestroy()
    }

    override fun onNotificationPosted(sbn: StatusBarNotification?) {
        if (sbn == null) return
        val pkg = sbn.packageName ?: return
        if (pkg == packageName) return

        // Skip ongoing/persistent service notifications and group container summaries
        val notification = sbn.notification ?: return
        if (sbn.isOngoing) return
        if ((notification.flags and Notification.FLAG_GROUP_SUMMARY) != 0) return

        val settings = latestSettings
        if (!settings.evenG2Enabled || !settings.evenG2NotificationsEnabled) return
        if (!settings.evenG2NotificationPackages.contains(pkg)) return

        val app = application as? HermesVoiceApplication ?: return
        if (!app.evenG2BleManager.isReady) {
            if (settings.hasPairedEvenG2 && app.evenG2BleManager.hasBlePermissions()) {
                EvenG2KeepAliveService.start(this)
            }
            return
        }

        val extras = notification.extras
        val body = NotificationContentFormatter.formatBody(
            title = extras?.getCharSequence(Notification.EXTRA_TITLE),
            text = extras?.getCharSequence(Notification.EXTRA_TEXT),
            bigText = extras?.getCharSequence(Notification.EXTRA_BIG_TEXT),
            subText = extras?.getCharSequence(Notification.EXTRA_SUB_TEXT),
            ticker = notification.tickerText,
        ) ?: return

        // Deduplicate rapid identical updates from the same app
        val now = SystemClock.elapsedRealtime()
        val signature = "$pkg|$body"
        if (signature == lastSignature && (now - lastShownElapsedMs) < DUPLICATE_WINDOW_MS) {
            return
        }
        lastSignature = signature
        lastShownElapsedMs = now

        val deferForAssistant = AssistantSessionBridge.isRunning.value
        val appLabel = resolveAppLabel(pkg)
        Log.i(
            TAG,
            "Forwarding notification to Even G2: pkg=$pkg defer=$deferForAssistant duration=${settings.evenG2NotificationDurationSeconds}s",
        )
        app.evenG2BleManager.showNotificationDisplayAsync(
            appLabel = appLabel,
            body = body,
            durationSeconds = settings.evenG2NotificationDurationSeconds,
            deferForAssistant = deferForAssistant,
        )
    }

    private fun resolveAppLabel(pkg: String): String {
        return appLabelCache.getOrPut(pkg) {
            runCatching {
                val info = packageManager.getApplicationInfo(pkg, 0)
                packageManager.getApplicationLabel(info).toString().trim()
            }.getOrDefault("").ifBlank { pkg.substringAfterLast('.') }
        }
    }

    private fun snapshotActiveNotifications(limit: Int): List<ActiveNotificationItem> {
        val current = runCatching { activeNotifications }.getOrNull() ?: return emptyList()
        val result = ArrayList<ActiveNotificationItem>()
        for (sbn in current.sortedByDescending { it.postTime }) {
            if (result.size >= limit) break
            val pkg = sbn.packageName ?: continue
            if (pkg == packageName || sbn.isOngoing) continue
            val notif = sbn.notification ?: continue
            if ((notif.flags and Notification.FLAG_GROUP_SUMMARY) != 0) continue
            val extras = notif.extras
            val title = extras?.getCharSequence(Notification.EXTRA_TITLE)?.toString().orEmpty().trim()
            val body = NotificationContentFormatter.formatBody(
                title = extras?.getCharSequence(Notification.EXTRA_TITLE),
                text = extras?.getCharSequence(Notification.EXTRA_TEXT),
                bigText = extras?.getCharSequence(Notification.EXTRA_BIG_TEXT),
                subText = extras?.getCharSequence(Notification.EXTRA_SUB_TEXT),
                ticker = notif.tickerText,
            ) ?: continue
            result.add(
                ActiveNotificationItem(
                    packageName = pkg,
                    appLabel = resolveAppLabel(pkg),
                    title = title,
                    body = body,
                    postedAtMs = sbn.postTime,
                ),
            )
        }
        return result
    }

    companion object {
        private const val TAG = "EvenG2NotifListener"
        private const val DUPLICATE_WINDOW_MS = 3_000L

        @Volatile
        private var activeInstance: EvenG2NotificationListenerService? = null

        fun getActiveNotificationsSnapshot(limit: Int = 10): List<ActiveNotificationItem> {
            return activeInstance?.snapshotActiveNotifications(limit) ?: emptyList()
        }

        fun isNotificationAccessGranted(context: Context): Boolean {
            return runCatching {
                NotificationManagerCompat.getEnabledListenerPackages(context).contains(context.packageName)
            }.getOrDefault(false)
        }
    }
}
