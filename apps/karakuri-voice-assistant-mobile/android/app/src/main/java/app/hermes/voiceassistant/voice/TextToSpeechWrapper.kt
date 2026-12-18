package app.hermes.voiceassistant.voice

import android.content.Context
import android.media.AudioAttributes
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import android.util.Log
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import java.util.Locale
import java.util.UUID
import kotlin.coroutines.resume

/**
 * Android TextToSpeech wrapper supporting sentence-by-sentence playback with exact
 * UtteranceProgressListener.onStart hooks for Even G2 display synchronization.
 */
class TextToSpeechWrapper(private val context: Context) {

    @Volatile
    private var engine: TextToSpeech? = null

    private val readyDeferred = CompletableDeferred<Boolean>()

    init {
        engine = TextToSpeech(context.applicationContext) { status ->
            val ok = status == TextToSpeech.SUCCESS
            if (!readyDeferred.isCompleted) {
                readyDeferred.complete(ok)
            }
        }
    }

    private suspend fun awaitReady(): Boolean {
        return withTimeoutOrNull(4_000L) { readyDeferred.await() } ?: false
    }

    suspend fun speakSentences(
        sentences: List<String>,
        speechRate: Float = 1.0f,
        pitch: Float = 1.0f,
        languageTag: String = "ja-JP",
        useVoiceCommunicationStream: Boolean = false,
        onSentenceStart: (sentence: String, index: Int) -> Unit = { _, _ -> },
    ): Boolean {
        if (sentences.isEmpty()) return true
        if (!awaitReady()) {
            Log.w(TAG, "TTS engine not ready")
            return false
        }
        val tts = engine ?: return false
        withContext(Dispatchers.Main) {
            val attrs = AudioAttributes.Builder()
                .setUsage(
                    if (useVoiceCommunicationStream) {
                        AudioAttributes.USAGE_VOICE_COMMUNICATION
                    } else {
                        AudioAttributes.USAGE_MEDIA
                    },
                )
                .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                .build()
            runCatching { tts.setAudioAttributes(attrs) }
            val locale = Locale.forLanguageTag(languageTag.ifBlank { "ja-JP" })
            val langResult = tts.setLanguage(locale)
            if (langResult == TextToSpeech.LANG_MISSING_DATA || langResult == TextToSpeech.LANG_NOT_SUPPORTED) {
                Log.w(TAG, "Locale $languageTag unavailable, keeping default")
            }
            tts.setSpeechRate(speechRate.coerceIn(0.5f, 2.0f))
            tts.setPitch(pitch.coerceIn(0.5f, 2.0f))
        }

        for ((index, sentence) in sentences.withIndex()) {
            if (sentence.isBlank()) continue
            val ok = speakSingle(tts, sentence) {
                onSentenceStart(sentence, index)
            }
            if (!ok) return false
        }
        return true
    }

    private suspend fun speakSingle(
        tts: TextToSpeech,
        text: String,
        onStart: () -> Unit,
    ): Boolean = suspendCancellableCoroutine { cont ->
        val utteranceId = UUID.randomUUID().toString()
        tts.setOnUtteranceProgressListener(
            object : UtteranceProgressListener() {
                override fun onStart(id: String?) {
                    if (id == utteranceId) {
                        onStart()
                    }
                }

                override fun onDone(id: String?) {
                    if (id == utteranceId && cont.isActive) {
                        cont.resume(true)
                    }
                }

                @Deprecated("Deprecated in Java")
                override fun onError(id: String?) {
                    if (id == utteranceId && cont.isActive) {
                        cont.resume(false)
                    }
                }

                override fun onError(id: String?, errorCode: Int) {
                    if (id == utteranceId && cont.isActive) {
                        cont.resume(false)
                    }
                }
            },
        )
        cont.invokeOnCancellation {
            runCatching { tts.stop() }
        }
        val res = tts.speak(text, TextToSpeech.QUEUE_FLUSH, null, utteranceId)
        if (res != TextToSpeech.SUCCESS && cont.isActive) {
            cont.resume(false)
        }
    }

    fun stop() {
        runCatching { engine?.stop() }
    }

    fun shutdown() {
        runCatching {
            engine?.stop()
            engine?.shutdown()
        }
        engine = null
    }

    companion object {
        private const val TAG = "TextToSpeechWrapper"
    }
}
