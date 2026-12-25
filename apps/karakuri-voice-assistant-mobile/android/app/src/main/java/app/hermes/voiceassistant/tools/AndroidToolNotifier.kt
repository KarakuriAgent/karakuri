package app.hermes.voiceassistant.tools

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import androidx.core.app.NotificationCompat
import app.hermes.voiceassistant.HermesVoiceApplication
import app.hermes.voiceassistant.R
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch

/** Bot が操作している間、「止める」の付いた通知を出す */
class AndroidToolNotifier(private val context: Context) {
    private val manager = context.getSystemService(NotificationManager::class.java)

    fun show() {
        manager.createNotificationChannel(
            NotificationChannel(CHANNEL_ID, "Bot によるスマホの操作", NotificationManager.IMPORTANCE_LOW),
        )
        val stop = PendingIntent.getBroadcast(
            context,
            0,
            Intent(context, AndroidToolStopReceiver::class.java),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
        val notification = NotificationCompat.Builder(context, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_mic_notification)
            .setContentTitle("Bot がスマホを操作しています")
            .setContentText("止めると、操作の許可もオフになります")
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            // 続けて操作する間は出し直されて残り、終わればひとりでに消える
            .setTimeoutAfter(SHOWN_MS)
            .addAction(0, "止める", stop)
            .build()
        manager.notify(NOTIFICATION_ID, notification)
    }

    fun hide() = manager.cancel(NOTIFICATION_ID)

    companion object {
        private const val CHANNEL_ID = "karakuri_android_tools"
        private const val NOTIFICATION_ID = 48_210
        private const val SHOWN_MS = 20_000L
    }
}

class AndroidToolStopReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val app = context.applicationContext as? HermesVoiceApplication ?: return
        app.androidToolExecutor.stopActions()
        val pending = goAsync()
        CoroutineScope(Dispatchers.IO).launch {
            try {
                app.settingsRepository.updateCompanionAllowTier2Tools(false)
            } finally {
                pending.finish()
            }
        }
    }
}
