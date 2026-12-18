package app.hermes.voiceassistant.voice

import android.content.Context
import android.media.AudioDeviceInfo
import android.media.AudioManager
import android.util.Log
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.delay
import kotlinx.coroutines.withTimeoutOrNull

/**
 * Manages Android 12+ (`minSdk = 31`) audio communication routing for microphone selection:
 * - [activateBuiltInMic]: ensures `MODE_NORMAL` and clears communication routing so Android
 *   `SpeechRecognizer` captures from the phone's built-in microphone while TTS plays via A2DP/media.
 * - [activateBluetoothMic]: switches to `MODE_IN_COMMUNICATION` and binds the active Bluetooth
 *   HFP (`TYPE_BLUETOOTH_SCO`) or LE Audio (`TYPE_BLE_HEADSET`) headset via `setCommunicationDevice`.
 */
class AudioInputRouter(context: Context) {

    private val appContext = context.applicationContext
    private val audioManager = appContext.getSystemService(AudioManager::class.java)

    fun activateBuiltInMic() {
        val am = audioManager ?: return
        runCatching { am.clearCommunicationDevice() }
        runCatching {
            if (am.mode != AudioManager.MODE_NORMAL) {
                am.mode = AudioManager.MODE_NORMAL
            }
        }
    }

    suspend fun activateBluetoothMic(preferredAddress: String = ""): Boolean {
        val am = audioManager ?: return false
        val cleanPreferred = preferredAddress.trim()

        val candidates = runCatching { am.availableCommunicationDevices }
            .getOrDefault(emptyList())
            .filter { dev ->
                dev.type == AudioDeviceInfo.TYPE_BLE_HEADSET ||
                    dev.type == AudioDeviceInfo.TYPE_BLUETOOTH_SCO
            }

        if (candidates.isEmpty()) {
            Log.i(TAG, "No Bluetooth communication headset available; falling back to built-in mic")
            activateBuiltInMic()
            return false
        }

        val target = candidates.firstOrNull { dev ->
            cleanPreferred.isNotBlank() &&
                runCatching { dev.address }.getOrNull()?.equals(cleanPreferred, ignoreCase = true) == true
        } ?: candidates.firstOrNull { it.type == AudioDeviceInfo.TYPE_BLE_HEADSET }
            ?: candidates.first()

        runCatching {
            if (am.mode != AudioManager.MODE_IN_COMMUNICATION) {
                am.mode = AudioManager.MODE_IN_COMMUNICATION
            }
        }

        if (runCatching { am.communicationDevice?.id == target.id }.getOrDefault(false)) {
            return true
        }

        val changedDeferred = CompletableDeferred<Boolean>()
        val listener = AudioManager.OnCommunicationDeviceChangedListener { activeDevice ->
            if (activeDevice?.id == target.id && !changedDeferred.isCompleted) {
                changedDeferred.complete(true)
            }
        }

        val registered = runCatching {
            am.addOnCommunicationDeviceChangedListener(appContext.mainExecutor, listener)
            true
        }.getOrDefault(false)

        return try {
            val requested = runCatching { am.setCommunicationDevice(target) }.getOrDefault(false)
            if (!requested) {
                Log.w(TAG, "setCommunicationDevice(${target.productName}) returned false")
                activateBuiltInMic()
                return false
            }
            if (registered) {
                withTimeoutOrNull(900L) { changedDeferred.await() }
            }
            // Brief settle pause on initial HFP/BLE voice channel bring-up to avoid clipping first syllable
            delay(160L)
            true
        } finally {
            if (registered) {
                runCatching { am.removeOnCommunicationDeviceChangedListener(listener) }
            }
        }
    }

    fun resetRouting() {
        activateBuiltInMic()
    }

    companion object {
        private const val TAG = "AudioInputRouter"
    }
}
