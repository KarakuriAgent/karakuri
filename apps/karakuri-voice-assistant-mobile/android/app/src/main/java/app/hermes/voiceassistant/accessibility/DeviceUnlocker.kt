package app.hermes.voiceassistant.accessibility

import android.app.KeyguardManager
import android.content.Context
import android.content.Intent
import android.os.PowerManager
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/** 画面を点け、ロックを解除する。自分で解除したときだけ、使い終わってしばらくしたらロックし直す */
class DeviceUnlocker(private val context: Context, private val secrets: UnlockSecretStore) {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    private val keyguard = context.getSystemService(KeyguardManager::class.java)
    private val power = context.getSystemService(PowerManager::class.java)

    @Suppress("DEPRECATION") // 裏から画面を点ける方法が、ほかにない
    private val wakeLock = power.newWakeLock(
        PowerManager.SCREEN_BRIGHT_WAKE_LOCK or PowerManager.ACQUIRE_CAUSES_WAKEUP,
        "karakuri:android-tools",
    ).apply { setReferenceCounted(false) }

    @Volatile
    private var unlockedByUs = false
    private var relock: Job? = null

    fun isUnlocked(): Boolean = power.isInteractive && !keyguard.isKeyguardLocked

    suspend fun unlock(): Boolean {
        val service = KarakuriAccessibilityService.instance ?: return false
        val needsSecret = keyguard.isKeyguardLocked && keyguard.isDeviceLocked
        val secret = if (needsSecret) secrets.load() else null
        // 解除できないと分かっているときは、画面も点けない
        if (needsSecret && (secret == null || secrets.blocked)) return false

        wakeLock.acquire(RELOCK_MS)
        waitUntil(WAKE_MS) { power.isInteractive }
        if (!isUnlocked()) {
            val intent = Intent(service, UnlockActivity::class.java)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_NO_ANIMATION)
            if (runCatching { service.startActivity(intent) }.isFailure) return false
            if (secret != null) {
                if (!enter(service, secret)) return false
            } else if (!waitUntil(DISMISS_MS) { isUnlocked() }) {
                return false
            }
            unlockedByUs = true
        }
        touched()
        return isUnlocked()
    }

    @Synchronized
    fun touched() {
        if (!unlockedByUs) return
        wakeLock.acquire(RELOCK_MS)
        relock?.cancel()
        relock = scope.launch {
            delay(RELOCK_MS)
            unlockedByUs = false
            if (isUnlocked()) KarakuriAccessibilityService.instance?.lockScreen()
        }
    }

    private suspend fun enter(service: KarakuriAccessibilityService, secret: String): Boolean {
        // 顔や指紋で先に外れることもある
        if (!waitUntil(PAD_MS) { isUnlocked() || service.canEnterSecret(secret) }) return false
        if (isUnlocked()) return true
        secrets.blocked = true
        if (!service.enterSecret(secret)) return false
        if (!waitUntil(ACCEPT_MS) { !keyguard.isKeyguardLocked }) return false
        secrets.blocked = false
        return true
    }

    private suspend fun waitUntil(timeoutMs: Long, done: () -> Boolean): Boolean {
        var waited = 0L
        while (!done()) {
            if (waited >= timeoutMs) return false
            delay(POLL_MS)
            waited += POLL_MS
        }
        return true
    }

    companion object {
        private const val RELOCK_MS = 60_000L
        private const val WAKE_MS = 2_000L
        private const val DISMISS_MS = 3_000L
        private const val PAD_MS = 4_000L
        private const val ACCEPT_MS = 3_000L
        private const val POLL_MS = 100L
    }
}
