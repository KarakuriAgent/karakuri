package app.hermes.voiceassistant.accessibility

import android.app.Activity
import android.app.KeyguardManager
import android.os.Bundle

/**
 * ロックの解除を頼むための、見えない画面。スワイプだけのロックならそのまま外れ、
 * PIN のロックなら入力の画面が出る（入力は [DeviceUnlocker] が行う）。
 */
class UnlockActivity : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setShowWhenLocked(true)
        setTurnScreenOn(true)
        val keyguard = getSystemService(KeyguardManager::class.java)
        if (keyguard == null || !keyguard.isKeyguardLocked) {
            finish()
            return
        }
        keyguard.requestDismissKeyguard(
            this,
            object : KeyguardManager.KeyguardDismissCallback() {
                override fun onDismissSucceeded() = finish()
                override fun onDismissCancelled() = finish()
                override fun onDismissError() = finish()
            },
        )
    }
}
