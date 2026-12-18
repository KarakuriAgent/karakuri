package app.hermes.voiceassistant.voice

import android.content.Context
import android.content.Intent
import android.media.AudioFormat
import android.os.Build
import android.os.Bundle
import android.os.ParcelFileDescriptor
import android.os.SystemClock
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import androidx.annotation.RequiresApi
import app.hermes.voiceassistant.eveng2.EvenG2AudioStreamDecoder
import app.hermes.voiceassistant.eveng2.EvenG2BleManager
import app.hermes.voiceassistant.eveng2.NativeLc3FrameDecoderBackend
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.channels.awaitClose
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.callbackFlow
import kotlinx.coroutines.flow.flowOn
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import java.io.OutputStream
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicLong
import java.util.concurrent.atomic.AtomicReference

sealed interface SttResult {
    data class RmsChanged(val rmsDb: Float) : SttResult
    data class Partial(val text: String) : SttResult
    data class Final(val text: String) : SttResult
    data class Error(val code: Int) : SttResult
    data class FallbackToSystemMic(val reason: String) : SttResult
}

/**
 * ClawDroid-aligned SpeechRecognizer wrapper exposing a lifecycle-safe Flow on Dispatchers.Main:
 * - [startListening]: captures from Android's active audio route (built-in mic or Bluetooth HFP/BLE headset).
 * - [startListeningFromEvenG2]: streams Even G2 BLE `0x6402` LC3 audio, decodes to 16 kHz s16le PCM,
 *   and pipes it into `SpeechRecognizer` via `RecognizerIntent.EXTRA_AUDIO_SOURCE` (Android 13+).
 */
class SpeechRecognizerWrapper(private val context: Context) {

    fun startListening(languageTag: String = "ja-JP"): Flow<SttResult> = callbackFlow {
        if (!SpeechRecognizer.isRecognitionAvailable(context)) {
            trySend(SttResult.Error(SpeechRecognizer.ERROR_CLIENT))
            close()
            return@callbackFlow
        }

        val recognizer = SpeechRecognizer.createSpeechRecognizer(context)
        recognizer.setRecognitionListener(
            object : RecognitionListener {
                override fun onReadyForSpeech(params: Bundle?) = Unit
                override fun onBeginningOfSpeech() = Unit

                override fun onRmsChanged(rmsdB: Float) {
                    trySend(SttResult.RmsChanged(rmsdB))
                }

                override fun onBufferReceived(buffer: ByteArray?) = Unit
                override fun onEndOfSpeech() = Unit

                override fun onError(error: Int) {
                    trySend(SttResult.Error(error))
                    close()
                }

                override fun onResults(results: Bundle?) {
                    val matches = results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)
                    val best = matches?.firstOrNull().orEmpty()
                    trySend(SttResult.Final(best))
                    close()
                }

                override fun onPartialResults(partialResults: Bundle?) {
                    val matches = partialResults?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)
                    val best = matches?.firstOrNull().orEmpty()
                    if (best.isNotBlank()) {
                        trySend(SttResult.Partial(best))
                    }
                }

                override fun onEvent(eventType: Int, params: Bundle?) = Unit
            },
        )

        val intent = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
            putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
            putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
            putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1)
            if (languageTag.isNotBlank()) {
                putExtra(RecognizerIntent.EXTRA_LANGUAGE, languageTag)
                putExtra(RecognizerIntent.EXTRA_LANGUAGE_PREFERENCE, languageTag)
            }
        }
        recognizer.startListening(intent)

        awaitClose {
            runCatching { recognizer.cancel() }
            runCatching { recognizer.destroy() }
        }
    }.flowOn(Dispatchers.Main)

    @RequiresApi(Build.VERSION_CODES.TIRAMISU)
    fun startListeningFromEvenG2(
        languageTag: String = "ja-JP",
        evenG2Manager: EvenG2BleManager,
        g2Header: String = "Karakuri",
    ): Flow<SttResult> = callbackFlow {
        if (!SpeechRecognizer.isRecognitionAvailable(context)) {
            trySend(SttResult.Error(SpeechRecognizer.ERROR_CLIENT))
            close()
            return@callbackFlow
        }

        val lc3Backend = NativeLc3FrameDecoderBackend()
        if (!lc3Backend.isReady) {
            lc3Backend.close()
            trySend(SttResult.FallbackToSystemMic("G2 LC3デコーダ初期化失敗のため本体マイクを使用中"))
            close()
            return@callbackFlow
        }
        val streamDecoder = EvenG2AudioStreamDecoder(lc3Backend)

        val micStarted = evenG2Manager.startMicrophone(
            initialPromptText = "聞いています...",
            header = g2Header,
        )
        if (!micStarted) {
            streamDecoder.close()
            trySend(SttResult.FallbackToSystemMic("Even G2 マイク未準備のため本体マイクを使用中"))
            close()
            return@callbackFlow
        }

        val pipe = runCatching { ParcelFileDescriptor.createPipe() }.getOrNull()
        if (pipe == null || pipe.size < 2) {
            streamDecoder.close()
            evenG2Manager.stopMicrophoneAsync()
            trySend(SttResult.FallbackToSystemMic("音声パイプ作成失敗のため本体マイクを使用中"))
            close()
            return@callbackFlow
        }
        val readSide = pipe[0]
        val writeSide = pipe[1]
        val writeStream: OutputStream = ParcelFileDescriptor.AutoCloseOutputStream(writeSide)
        val writeClosed = AtomicBoolean(false)
        val writeLock = Any()

        fun closeWritePipeOnce() {
            if (writeClosed.compareAndSet(false, true)) {
                synchronized(writeLock) {
                    runCatching { writeStream.flush() }
                    runCatching { writeStream.close() }
                }
            }
        }

        val startedAtMs = SystemClock.elapsedRealtime()
        val packetCount = AtomicInteger(0)
        val speechDetected = AtomicBoolean(false)
        val lastVoiceActivityMs = AtomicLong(startedAtMs)
        val lastPartialText = AtomicReference("")
        val lastPartialChangedMs = AtomicLong(0L)

        val recognizer = SpeechRecognizer.createSpeechRecognizer(context)
        recognizer.setRecognitionListener(
            object : RecognitionListener {
                override fun onReadyForSpeech(params: Bundle?) = Unit

                override fun onBeginningOfSpeech() {
                    speechDetected.set(true)
                    lastVoiceActivityMs.set(SystemClock.elapsedRealtime())
                }

                override fun onRmsChanged(rmsdB: Float) = Unit
                override fun onBufferReceived(buffer: ByteArray?) = Unit
                override fun onEndOfSpeech() = Unit

                override fun onError(error: Int) {
                    val savedPartial = lastPartialText.get()
                    if ((error == SpeechRecognizer.ERROR_NO_MATCH || error == SpeechRecognizer.ERROR_SPEECH_TIMEOUT) &&
                        savedPartial.isNotBlank()
                    ) {
                        trySend(SttResult.Final(savedPartial))
                    } else {
                        trySend(SttResult.Error(error))
                    }
                    close()
                }

                override fun onResults(results: Bundle?) {
                    val matches = results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)
                    val best = matches?.firstOrNull().orEmpty().ifBlank { lastPartialText.get() }
                    trySend(SttResult.Final(best))
                    close()
                }

                override fun onPartialResults(partialResults: Bundle?) {
                    val matches = partialResults?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)
                    val best = matches?.firstOrNull().orEmpty()
                    if (best.isNotBlank()) {
                        speechDetected.set(true)
                        val now = SystemClock.elapsedRealtime()
                        if (best != lastPartialText.get()) {
                            lastPartialText.set(best)
                            lastPartialChangedMs.set(now)
                            lastVoiceActivityMs.set(now)
                        }
                        trySend(SttResult.Partial(best))
                    }
                }

                override fun onEvent(eventType: Int, params: Bundle?) = Unit
            },
        )

        val intent = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
            putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
            putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
            putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1)
            putExtra(RecognizerIntent.EXTRA_AUDIO_SOURCE, readSide)
            putExtra(RecognizerIntent.EXTRA_AUDIO_SOURCE_CHANNEL_COUNT, 1)
            putExtra(RecognizerIntent.EXTRA_AUDIO_SOURCE_ENCODING, AudioFormat.ENCODING_PCM_16BIT)
            putExtra(RecognizerIntent.EXTRA_AUDIO_SOURCE_SAMPLING_RATE, EvenG2AudioStreamDecoder.LC3_SR_HZ)
            if (languageTag.isNotBlank()) {
                putExtra(RecognizerIntent.EXTRA_LANGUAGE, languageTag)
                putExtra(RecognizerIntent.EXTRA_LANGUAGE_PREFERENCE, languageTag)
            }
        }
        recognizer.startListening(intent)

        val audioPumpJob = launch(Dispatchers.IO) {
            var noiseFloorDb = -1.0f
            var consecutiveSpeechFrames = 0

            evenG2Manager.audioPackets.collect { rawPacket ->
                if (writeClosed.get()) return@collect
                packetCount.incrementAndGet()

                streamDecoder.feedPacket(rawPacket) { chunk ->
                    if (writeClosed.get()) return@feedPacket
                    trySend(SttResult.RmsChanged(chunk.rmsDb))

                    val speechThreshold = (noiseFloorDb + 3.0f).coerceAtLeast(1.2f)
                    if (chunk.rmsDb >= speechThreshold) {
                        consecutiveSpeechFrames += 1
                        if (consecutiveSpeechFrames >= 2 || speechDetected.get()) {
                            speechDetected.set(true)
                            lastVoiceActivityMs.set(SystemClock.elapsedRealtime())
                        }
                    } else {
                        consecutiveSpeechFrames = 0
                        if (!speechDetected.get()) {
                            noiseFloorDb = (0.90f * noiseFloorDb + 0.10f * chunk.rmsDb).coerceIn(-2.0f, 4.0f)
                        }
                    }

                    val wroteOk = synchronized(writeLock) {
                        if (writeClosed.get()) {
                            false
                        } else {
                            runCatching {
                                writeStream.write(chunk.pcmBytesLe)
                                writeStream.flush()
                                true
                            }.getOrDefault(false)
                        }
                    }
                    if (!wroteOk) {
                        closeWritePipeOnce()
                    }
                }
            }
        }

        val vadTickerJob = launch(Dispatchers.IO) {
            var retriggeredEdge = false
            while (isActive && !writeClosed.get()) {
                delay(100L)
                val now = SystemClock.elapsedRealtime()
                val elapsed = now - startedAtMs
                val seen = packetCount.get()

                if (seen == 0 && !retriggeredEdge && elapsed >= 500L) {
                    retriggeredEdge = true
                    evenG2Manager.retriggerMicrophoneEdge()
                }
                if (seen == 0 && elapsed >= 1_800L) {
                    closeWritePipeOnce()
                    trySend(SttResult.FallbackToSystemMic("Even G2 音声ストリーム無応答のため本体マイクを使用中"))
                    close()
                    return@launch
                }

                if (speechDetected.get()) {
                    val quietForMs = now - lastVoiceActivityMs.get()
                    val lastPartialAt = lastPartialChangedMs.get()
                    val partialSettled = lastPartialAt == 0L || (now - lastPartialAt) >= 650L
                    if ((quietForMs >= VAD_POST_SPEECH_SILENCE_MS && partialSettled) ||
                        elapsed >= VAD_MAX_UTTERANCE_MS
                    ) {
                        closeWritePipeOnce()
                        return@launch
                    }
                } else if (elapsed >= VAD_NO_SPEECH_WINDOW_MS) {
                    closeWritePipeOnce()
                    return@launch
                }
            }
        }

        awaitClose {
            vadTickerJob.cancel()
            audioPumpJob.cancel()
            closeWritePipeOnce()
            runCatching { readSide.close() }
            runCatching { streamDecoder.close() }
            evenG2Manager.stopMicrophoneAsync()
            runCatching { recognizer.cancel() }
            runCatching { recognizer.destroy() }
        }
    }.flowOn(Dispatchers.Main)

    companion object {
        private const val VAD_POST_SPEECH_SILENCE_MS = 1_100L
        private const val VAD_NO_SPEECH_WINDOW_MS = 5_500L
        private const val VAD_MAX_UTTERANCE_MS = 25_000L
    }
}
