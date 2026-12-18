package app.hermes.voiceassistant.eveng2

import java.io.Closeable
import kotlin.math.log10
import kotlin.math.sqrt

internal object EvenG2Lc3Native {
    val isAvailable: Boolean = runCatching {
        System.loadLibrary("g2_lc3")
        true
    }.getOrDefault(false)

    @JvmStatic
    external fun nativeCreateDecoder(dtUs: Int, srHz: Int): Long

    @JvmStatic
    external fun nativeDecodeFrame(
        handle: Long,
        inBytes: ByteArray?,
        inOffset: Int,
        inLength: Int,
        outPcm: ShortArray,
        outOffset: Int,
        frameSamples: Int,
    ): Int

    @JvmStatic
    external fun nativeDestroyDecoder(handle: Long)
}

interface Lc3FrameDecoderBackend : Closeable {
    fun decodeFrame(
        inBytes: ByteArray?,
        inOffset: Int,
        inLength: Int,
        outPcm: ShortArray,
        outOffset: Int,
    ): Boolean
}

class NativeLc3FrameDecoderBackend(
    dtUs: Int = EvenG2AudioStreamDecoder.LC3_DT_US,
    srHz: Int = EvenG2AudioStreamDecoder.LC3_SR_HZ,
    private val frameSamples: Int = EvenG2AudioStreamDecoder.LC3_FRAME_SAMPLES,
) : Lc3FrameDecoderBackend {

    private var handle: Long = if (EvenG2Lc3Native.isAvailable) {
        EvenG2Lc3Native.nativeCreateDecoder(dtUs, srHz)
    } else {
        0L
    }

    val isReady: Boolean
        get() = handle != 0L

    override fun decodeFrame(
        inBytes: ByteArray?,
        inOffset: Int,
        inLength: Int,
        outPcm: ShortArray,
        outOffset: Int,
    ): Boolean {
        val h = handle
        if (h == 0L) return false
        val rc = EvenG2Lc3Native.nativeDecodeFrame(
            h,
            inBytes,
            inOffset,
            inLength,
            outPcm,
            outOffset,
            frameSamples,
        )
        return rc >= 0
    }

    override fun close() {
        val h = handle
        handle = 0L
        if (h != 0L) {
            EvenG2Lc3Native.nativeDestroyDecoder(h)
        }
    }
}

data class DecodedG2PcmChunk(
    val pcmBytesLe: ByteArray,
    val rmsDb: Float,
    val sampleCount: Int,
)

/**
 * Decodes Even G2 raw BLE `0x6402` LC3 audio packets into 16 kHz 16-bit mono little-endian PCM:
 * - Standard G2 packet: 205 bytes = 5 × 40-byte LC3 frames (bytes 0..199, 50 ms = 800 samples)
 *   + 5-byte trailer where byte 204 is a mod-256 packet sequence counter.
 * - Handles smaller-MTU packets (< 200 bytes) by decoding all complete 40-byte frames.
 * - Deduplicates identical consecutive packets (e.g. if both arms notify) and conceals small
 *   1..6 packet gaps using liblc3's built-in PLC.
 */
class EvenG2AudioStreamDecoder(
    private val backend: Lc3FrameDecoderBackend = NativeLc3FrameDecoderBackend(),
    private val maxPlcPackets: Int = DEFAULT_MAX_PLC_PACKETS,
) : Closeable {

    private var lastCounter: Int = -1
    private var lastRawPacket: ByteArray? = null
    private val pcmScratch = ShortArray(SAMPLES_PER_FULL_PACKET)

    fun feedPacket(packet: ByteArray, onChunk: (DecodedG2PcmChunk) -> Unit) {
        val usableBytes = minOf(packet.size, MAX_LC3_PAYLOAD_BYTES)
        val frameCount = usableBytes / LC3_FRAME_BYTES
        if (frameCount <= 0) return

        val prevRaw = lastRawPacket
        if (prevRaw != null && prevRaw.contentEquals(packet)) {
            // Identical back-to-back chunk (e.g., mirrored L/R notify); drop duplicate
            return
        }
        lastRawPacket = packet.copyOf()

        if (packet.size >= FULL_PACKET_BYTES) {
            val counter = packet[COUNTER_BYTE_OFFSET].toInt() and 0xFF
            if (lastCounter >= 0) {
                val gap = (counter - lastCounter) and 0xFF
                if (gap == 0) {
                    return
                }
                val missing = gap - 1
                if (missing in 1..maxPlcPackets) {
                    repeat(missing) {
                        val plcSamples = FRAMES_PER_FULL_PACKET * LC3_FRAME_SAMPLES
                        if (decodePlcFrames(FRAMES_PER_FULL_PACKET)) {
                            onChunk(buildChunk(pcmScratch, plcSamples))
                        }
                    }
                }
            }
            lastCounter = counter
        }

        var decodedFrames = 0
        for (i in 0 until frameCount) {
            val ok = backend.decodeFrame(
                inBytes = packet,
                inOffset = i * LC3_FRAME_BYTES,
                inLength = LC3_FRAME_BYTES,
                outPcm = pcmScratch,
                outOffset = decodedFrames * LC3_FRAME_SAMPLES,
            )
            if (ok) {
                decodedFrames += 1
            }
        }

        val totalSamples = decodedFrames * LC3_FRAME_SAMPLES
        if (totalSamples > 0) {
            onChunk(buildChunk(pcmScratch, totalSamples))
        }
    }

    private fun decodePlcFrames(frames: Int): Boolean {
        var anyOk = false
        for (i in 0 until frames) {
            val ok = backend.decodeFrame(
                inBytes = null,
                inOffset = 0,
                inLength = 0,
                outPcm = pcmScratch,
                outOffset = i * LC3_FRAME_SAMPLES,
            )
            if (ok) anyOk = true
        }
        return anyOk
    }

    private fun buildChunk(samples: ShortArray, sampleCount: Int): DecodedG2PcmChunk {
        val bytes = ByteArray(sampleCount * 2)
        var sumSq = 0.0
        for (i in 0 until sampleCount) {
            val s = samples[i].toInt()
            bytes[i * 2] = (s and 0xFF).toByte()
            bytes[i * 2 + 1] = ((s ushr 8) and 0xFF).toByte()
            sumSq += s.toDouble() * s.toDouble()
        }
        val rmsDb = computeRmsDbFromSumSq(sumSq, sampleCount)
        return DecodedG2PcmChunk(
            pcmBytesLe = bytes,
            rmsDb = rmsDb,
            sampleCount = sampleCount,
        )
    }

    override fun close() {
        backend.close()
    }

    companion object {
        const val LC3_SR_HZ = 16_000
        const val LC3_DT_US = 10_000
        const val LC3_FRAME_BYTES = 40
        const val LC3_FRAME_SAMPLES = 160
        const val FRAMES_PER_FULL_PACKET = 5
        const val MAX_LC3_PAYLOAD_BYTES = FRAMES_PER_FULL_PACKET * LC3_FRAME_BYTES // 200
        const val FULL_PACKET_BYTES = 205
        const val COUNTER_BYTE_OFFSET = 204
        const val SAMPLES_PER_FULL_PACKET = FRAMES_PER_FULL_PACKET * LC3_FRAME_SAMPLES // 800
        private const val DEFAULT_MAX_PLC_PACKETS = 6

        /**
         * Maps 16-bit PCM RMS amplitude onto SpeechRecognizer-compatible rmsdB scale (~ -2..+10 dB)
         * so both AssistantPillBar waveform animation and VAD work naturally.
         */
        fun computeRmsDbFromSumSq(sumSq: Double, sampleCount: Int): Float {
            if (sampleCount <= 0 || sumSq <= 1.0) return -2f
            val rms = sqrt(sumSq / sampleCount)
            // SpeechRecognizer rmsdB typically reports ~ -2 dB for quiet ambient (~100/32768)
            // up to +10 dB for loud speech (~4000+/32768). Reference 120.0 gives:
            //   rms=120  ->  0.0 dB
            //   rms=380  -> +5.0 dB
            //   rms=1200 -> +10.0 dB
            val db = 10.0 * log10(rms / 120.0)
            return db.toFloat().coerceIn(-2f, 12f)
        }
    }
}
