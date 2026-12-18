package app.hermes.voiceassistant.voice

import android.annotation.SuppressLint
import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.AudioTrack
import android.media.MediaRecorder
import android.media.audiofx.AcousticEchoCanceler
import android.media.audiofx.NoiseSuppressor
import android.util.Log
import app.hermes.voiceassistant.eveng2.EvenG2AudioStreamDecoder
import app.hermes.voiceassistant.eveng2.EvenG2BleManager
import app.hermes.voiceassistant.eveng2.NativeLc3FrameDecoderBackend
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import java.util.concurrent.ConcurrentLinkedQueue
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicLong

/**
 * Full-duplex audio engine for Karakuri `WS /v1/voice`:
 * - Continuous 16 kHz s16le mono microphone capture (from Even G2 BLE LC3 or Android `AudioRecord`
 *   with hardware `AcousticEchoCanceler` + `NoiseSuppressor`), active even while AI TTS plays.
 * - Gapless `AudioTrack` PCM streaming playback with exact frame-offset tracking so Even G2 HUD
 *   subtitles and `tts.played` / `tts.playback_finished` events fire in sync with heard audio.
 * - Instant `< 10 ms` `clearPlaybackImmediate()` on `tts.clear` barge-in.
 */
class KarakuriAudioEngine(
    private val evenG2Manager: EvenG2BleManager,
) {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    private var micJob: Job? = null
    private var playWriterJob: Job? = null
    private var playMonitorJob: Job? = null

    @Volatile
    private var audioRecord: AudioRecord? = null

    @Volatile
    private var echoCanceler: AcousticEchoCanceler? = null

    @Volatile
    private var noiseSuppressor: NoiseSuppressor? = null

    @Volatile
    private var audioTrack: AudioTrack? = null

    @Volatile
    private var audioTrackRate: Int = 0

    @Volatile
    private var useVoiceCommUsage: Boolean = false

    private val trackLock = Any()
    private val playGeneration = AtomicInteger(0)
    private val writtenFrames = AtomicLong(0L)
    private val muted = AtomicBoolean(false)

    private sealed interface PlayCmd {
        data class StartSegment(
            val gen: Int,
            val segmentId: Int,
            val text: String,
            val sampleRate: Int,
        ) : PlayCmd

        data class Pcm(
            val gen: Int,
            val bytes: ByteArray,
        ) : PlayCmd

        data class EndSegment(
            val gen: Int,
            val segmentId: Int,
        ) : PlayCmd
    }

    private data class TrackedSegment(
        val segmentId: Int,
        val text: String,
        val startFrame: Long,
        @Volatile var endFrame: Long = Long.MAX_VALUE,
        @Volatile var endedFromServer: Boolean = false,
        val playedNotified: AtomicBoolean = AtomicBoolean(false),
        val finishedNotified: AtomicBoolean = AtomicBoolean(false),
    )

    private var playChannel = Channel<PlayCmd>(Channel.UNLIMITED)
    private val trackedSegments = ConcurrentLinkedQueue<TrackedSegment>()

    var onSegmentPlaybackStarted: ((segmentId: Int, text: String, level: Float) -> Unit)? = null
    var onSegmentPlaybackFinished: ((segmentId: Int) -> Unit)? = null
    var onPlaybackAmplitude: ((level: Float) -> Unit)? = null

    fun setMicMuted(isMuted: Boolean) {
        muted.set(isMuted)
    }

    fun startEvenG2Microphone(
        g2Header: String,
        onPcmFrame: (pcm16kLe: ByteArray, amplitudeNormalized: Float) -> Unit,
        onFallbackNeeded: (reason: String) -> Unit,
    ) {
        stopMicrophone()
        val lc3Backend = NativeLc3FrameDecoderBackend()
        if (!lc3Backend.isReady) {
            lc3Backend.close()
            onFallbackNeeded("G2 LC3デコーダ初期化失敗のため本体マイクを使用中")
            return
        }
        val decoder = EvenG2AudioStreamDecoder(lc3Backend)

        micJob = scope.launch {
            val packetCount = AtomicInteger(0)
            var watchdogJob: Job? = null
            try {
                val started = evenG2Manager.startMicrophone(
                    initialPromptText = "聞いています...",
                    header = g2Header,
                )
                if (!started) {
                    onFallbackNeeded("Even G2 マイク未接続のため本体マイクを使用中")
                    return@launch
                }
                watchdogJob = launch {
                    delay(750L)
                    if (packetCount.get() == 0 && isActive) {
                        evenG2Manager.retriggerMicrophoneEdge()
                    }
                    delay(1_100L)
                    if (packetCount.get() == 0 && isActive) {
                        onFallbackNeeded("Even G2 音声ストリーム無応答のため本体マイクを使用中")
                    }
                }
                evenG2Manager.audioPackets.collect { rawPacket ->
                    if (!isActive) return@collect
                    packetCount.incrementAndGet()
                    decoder.feedPacket(rawPacket) { chunk ->
                        if (muted.get()) return@feedPacket
                        val norm = ((chunk.rmsDb + 2f) / 12f).coerceIn(0f, 1f)
                        onPcmFrame(chunk.pcmBytesLe, norm)
                    }
                }
            } catch (e: Exception) {
                Log.w(TAG, "Even G2 mic stream ended", e)
            } finally {
                watchdogJob?.cancel()
                runCatching { decoder.close() }
                evenG2Manager.stopMicrophoneAsync()
            }
        }
    }

    @SuppressLint("MissingPermission")
    fun startSystemMicrophone(
        onPcmFrame: (pcm16kLe: ByteArray, amplitudeNormalized: Float) -> Unit,
        onError: (message: String) -> Unit,
    ) {
        stopMicrophone()
        micJob = scope.launch {
            val minBuf = AudioRecord.getMinBufferSize(
                INPUT_SAMPLE_RATE,
                AudioFormat.CHANNEL_IN_MONO,
                AudioFormat.ENCODING_PCM_16BIT,
            )
            if (minBuf <= 0) {
                onError("マイクバッファの初期化に失敗しました")
                return@launch
            }
            val bufferSize = maxOf(minBuf * 2, FRAME_BYTES_20MS * 4)
            val record = runCatching {
                AudioRecord(
                    MediaRecorder.AudioSource.VOICE_COMMUNICATION,
                    INPUT_SAMPLE_RATE,
                    AudioFormat.CHANNEL_IN_MONO,
                    AudioFormat.ENCODING_PCM_16BIT,
                    bufferSize,
                )
            }.getOrNull()

            if (record == null || record.state != AudioRecord.STATE_INITIALIZED) {
                runCatching { record?.release() }
                onError("マイクの初期化に失敗しました（録音権限を確認してください）")
                return@launch
            }

            audioRecord = record
            val sessionId = record.audioSessionId
            if (AcousticEchoCanceler.isAvailable()) {
                echoCanceler = runCatching {
                    AcousticEchoCanceler.create(sessionId)?.apply { enabled = true }
                }.getOrNull()
            }
            if (NoiseSuppressor.isAvailable()) {
                noiseSuppressor = runCatching {
                    NoiseSuppressor.create(sessionId)?.apply { enabled = true }
                }.getOrNull()
            }

            val readBuf = ByteArray(FRAME_BYTES_20MS)
            try {
                record.startRecording()
                while (isActive) {
                    val read = record.read(readBuf, 0, readBuf.size)
                    if (read > 0) {
                        if (muted.get()) continue
                        val evenBytes = read and 0x7FFFFFFE
                        if (evenBytes <= 0) continue
                        val copy = readBuf.copyOf(evenBytes)
                        val amp = KarakuriVoiceProtocol.computePcm16LeRmsNormalized(copy, evenBytes)
                        onPcmFrame(copy, amp)
                    } else if (read < 0) {
                        delay(20L)
                    }
                }
            } catch (e: Exception) {
                Log.w(TAG, "AudioRecord capture error", e)
            } finally {
                releaseAudioRecordInternal()
            }
        }
    }

    fun stopMicrophone() {
        micJob?.cancel()
        micJob = null
        releaseAudioRecordInternal()
        evenG2Manager.stopMicrophoneAsync()
    }

    private fun releaseAudioRecordInternal() {
        runCatching { echoCanceler?.release() }
        echoCanceler = null
        runCatching { noiseSuppressor?.release() }
        noiseSuppressor = null
        val rec = audioRecord
        audioRecord = null
        if (rec != null) {
            runCatching {
                if (rec.recordingState == AudioRecord.RECORDSTATE_RECORDING) {
                    rec.stop()
                }
            }
            runCatching { rec.release() }
        }
    }

    fun startPlaybackPipeline(useVoiceCommunicationStream: Boolean) {
        useVoiceCommUsage = useVoiceCommunicationStream
        stopPlaybackPipeline()
        val ch = Channel<PlayCmd>(Channel.UNLIMITED)
        playChannel = ch
        val startGen = playGeneration.incrementAndGet()

        playWriterJob = scope.launch {
            var activeSeg: TrackedSegment? = null
            var carryByte: Byte? = null

            for (cmd in ch) {
                if (!isActive) break
                when (cmd) {
                    is PlayCmd.StartSegment -> {
                        if (cmd.gen != playGeneration.get()) continue
                        carryByte = null
                        val track = ensureAudioTrack(cmd.sampleRate) ?: continue
                        val startFrame = writtenFrames.get()
                        val seg = TrackedSegment(
                            segmentId = cmd.segmentId,
                            text = cmd.text,
                            startFrame = startFrame,
                        )
                        activeSeg = seg
                        trackedSegments.add(seg)
                        if (track.playState != AudioTrack.PLAYSTATE_PLAYING) {
                            runCatching { track.play() }
                        }
                    }

                    is PlayCmd.Pcm -> {
                        if (cmd.gen != playGeneration.get()) continue
                        val track = audioTrack ?: ensureAudioTrack(DEFAULT_OUTPUT_RATE) ?: continue
                        val raw = cmd.bytes
                        if (raw.isEmpty()) continue

                        val aligned: ByteArray
                        val prevCarry = carryByte
                        if (prevCarry != null) {
                            val total = 1 + raw.size
                            val even = total and 0x7FFFFFFE
                            aligned = ByteArray(even)
                            if (even > 0) {
                                aligned[0] = prevCarry
                                System.arraycopy(raw, 0, aligned, 1, even - 1)
                            }
                            carryByte = if ((total and 1) != 0) raw[raw.size - 1] else null
                        } else {
                            val even = raw.size and 0x7FFFFFFE
                            aligned = if (even == raw.size) raw else raw.copyOf(even)
                            carryByte = if ((raw.size and 1) != 0) raw[raw.size - 1] else null
                        }

                        if (aligned.isEmpty()) continue
                        onPlaybackAmplitude?.invoke(KarakuriVoiceProtocol.computePcm16LeRmsNormalized(aligned))

                        var offset = 0
                        while (offset < aligned.size && cmd.gen == playGeneration.get() && isActive) {
                            val written = synchronized(trackLock) {
                                if (cmd.gen != playGeneration.get()) -1
                                else track.write(aligned, offset, aligned.size - offset)
                            }
                            if (written <= 0) break
                            offset += written
                            writtenFrames.addAndGet((written ushr 1).toLong())
                        }
                    }

                    is PlayCmd.EndSegment -> {
                        if (cmd.gen != playGeneration.get()) continue
                        val seg = activeSeg?.takeIf { it.segmentId == cmd.segmentId }
                            ?: trackedSegments.firstOrNull { it.segmentId == cmd.segmentId }
                        if (seg != null) {
                            seg.endFrame = writtenFrames.get()
                            seg.endedFromServer = true
                        }
                        if (activeSeg?.segmentId == cmd.segmentId) {
                            activeSeg = null
                        }
                        carryByte = null
                    }
                }
            }
        }

        playMonitorJob = scope.launch {
            while (isActive) {
                delay(25L)
                val gen = playGeneration.get()
                if (gen < startGen) continue
                val headFrames = synchronized(trackLock) {
                    val t = audioTrack ?: return@synchronized -1L
                    if (t.playState != AudioTrack.PLAYSTATE_PLAYING) return@synchronized -1L
                    t.playbackHeadPosition.toLong() and 0xFFFFFFFFL
                }
                if (headFrames < 0L) continue

                val iter = trackedSegments.iterator()
                while (iter.hasNext()) {
                    val seg = iter.next()
                    if (headFrames >= seg.startFrame && seg.playedNotified.compareAndSet(false, true)) {
                        onSegmentPlaybackStarted?.invoke(seg.segmentId, seg.text, 0.5f)
                    }
                    if (seg.endedFromServer && headFrames >= seg.endFrame) {
                        if (seg.playedNotified.compareAndSet(false, true)) {
                            onSegmentPlaybackStarted?.invoke(seg.segmentId, seg.text, 0.5f)
                        }
                        if (seg.finishedNotified.compareAndSet(false, true)) {
                            onSegmentPlaybackFinished?.invoke(seg.segmentId)
                        }
                        iter.remove()
                    }
                }
            }
        }
    }

    fun enqueueSegmentStart(segmentId: Int, text: String, sampleRate: Int) {
        playChannel.trySend(PlayCmd.StartSegment(playGeneration.get(), segmentId, text, sampleRate))
    }

    fun enqueuePcmChunk(pcmBytes: ByteArray) {
        playChannel.trySend(PlayCmd.Pcm(playGeneration.get(), pcmBytes))
    }

    fun enqueueSegmentEnd(segmentId: Int) {
        playChannel.trySend(PlayCmd.EndSegment(playGeneration.get(), segmentId))
    }

    fun clearPlaybackImmediate() {
        playGeneration.incrementAndGet()
        trackedSegments.clear()
        synchronized(trackLock) {
            val t = audioTrack
            if (t != null) {
                runCatching {
                    if (t.playState == AudioTrack.PLAYSTATE_PLAYING) {
                        t.pause()
                    }
                    t.flush()
                    writtenFrames.set(0L)
                    t.play()
                }
            } else {
                writtenFrames.set(0L)
            }
        }
        onPlaybackAmplitude?.invoke(0f)
    }

    fun stopPlaybackPipeline() {
        playGeneration.incrementAndGet()
        playWriterJob?.cancel()
        playWriterJob = null
        playMonitorJob?.cancel()
        playMonitorJob = null
        playChannel.close()
        trackedSegments.clear()
        synchronized(trackLock) {
            val t = audioTrack
            audioTrack = null
            audioTrackRate = 0
            writtenFrames.set(0L)
            if (t != null) {
                runCatching { t.pause() }
                runCatching { t.flush() }
                runCatching { t.release() }
            }
        }
    }

    private fun ensureAudioTrack(sampleRate: Int): AudioTrack? {
        val rate = if (sampleRate > 0) sampleRate else DEFAULT_OUTPUT_RATE
        synchronized(trackLock) {
            val existing = audioTrack
            if (existing != null && audioTrackRate == rate) {
                return existing
            }
            if (existing != null) {
                runCatching { existing.stop() }
                runCatching { existing.release() }
                audioTrack = null
            }
            val minBuf = AudioTrack.getMinBufferSize(
                rate,
                AudioFormat.CHANNEL_OUT_MONO,
                AudioFormat.ENCODING_PCM_16BIT,
            )
            if (minBuf <= 0) return null
            val attrs = AudioAttributes.Builder()
                .setUsage(
                    if (useVoiceCommUsage) {
                        AudioAttributes.USAGE_VOICE_COMMUNICATION
                    } else {
                        AudioAttributes.USAGE_MEDIA
                    },
                )
                .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                .build()
            val format = AudioFormat.Builder()
                .setSampleRate(rate)
                .setChannelMask(AudioFormat.CHANNEL_OUT_MONO)
                .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                .build()
            val created = runCatching {
                AudioTrack.Builder()
                    .setAudioAttributes(attrs)
                    .setAudioFormat(format)
                    .setBufferSizeInBytes(maxOf(minBuf * 2, rate * 2 / 5))
                    .setTransferMode(AudioTrack.MODE_STREAM)
                    .build()
            }.getOrNull() ?: return null

            created.play()
            audioTrack = created
            audioTrackRate = rate
            writtenFrames.set(0L)
            return created
        }
    }

    fun release() {
        stopMicrophone()
        stopPlaybackPipeline()
        scope.cancel()
    }

    companion object {
        private const val TAG = "KarakuriAudioEngine"
        const val INPUT_SAMPLE_RATE = 16_000
        private const val DEFAULT_OUTPUT_RATE = 24_000
        private const val FRAME_BYTES_20MS = 640 // 320 samples @ 16kHz * 2 bytes
    }
}
