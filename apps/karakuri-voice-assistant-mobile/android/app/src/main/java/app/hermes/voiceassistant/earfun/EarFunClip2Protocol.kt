package app.hermes.voiceassistant.earfun

import java.util.UUID

enum class EarFunTapSide {
    LEFT,
    RIGHT,
}

data class EarFunFrame(
    val cmd1: Int,
    val cmd2: Int,
    val payload: ByteArray,
) {
    override fun equals(other: Any?): Boolean {
        if (this === other) return true
        if (other !is EarFunFrame) return false
        return cmd1 == other.cmd1 && cmd2 == other.cmd2 && payload.contentEquals(other.payload)
    }

    override fun hashCode(): Int {
        var result = cmd1
        result = 31 * result + cmd2
        result = 31 * result + payload.contentHashCode()
        return result
    }
}

/**
 * EarFun Clip 2 (CW200) proprietary SPP/RFCOMM frame protocol.
 *
 * Frame layout:
 *   EF <CMD1> <CMD2> <LEN> <PAYLOAD...> <CHK> FE
 *   CHK = (LEN + sum(PAYLOAD)) & 0xFF
 */
object EarFunClip2Protocol {
    val SPP_UUID: UUID = UUID.fromString("00001101-0000-1000-8000-00805F9B34FB")

    const val FRAME_START: Int = 0xEF
    const val FRAME_END: Int = 0xFE
    const val MAX_PAYLOAD_LEN: Int = 64

    const val CMD_VERSION_1: Int = 0x10
    const val CMD_VERSION_2: Int = 0x10

    const val CMD_READ_BUTTONS_1: Int = 0x20
    const val CMD_READ_BUTTONS_2: Int = 0x70

    const val CMD_WRITE_BUTTONS_1: Int = 0x20
    const val CMD_WRITE_BUTTONS_2: Int = 0x75

    const val CMD_SET_TAP_NOTIFY_1: Int = 0x23
    const val CMD_SET_TAP_NOTIFY_2: Int = 0x60

    const val CMD_TAP_EVENT_1: Int = 0x23
    const val CMD_TAP_EVENT_2: Int = 0x65

    const val TAP_MASK_OFF: Int = 0x00
    const val TAP_MASK_LEFT: Int = 0x01
    const val TAP_MASK_RIGHT: Int = 0x10
    const val TAP_MASK_BOTH: Int = 0x11

    const val BUTTON_CONFIG_LENGTH: Int = 12
    const val INDEX_LEFT_SINGLE_TAP: Int = 0
    const val INDEX_RIGHT_SINGLE_TAP: Int = 4
    const val FUNC_NONE: Byte = 0x00
    const val FUNC_DEFAULT_SINGLE_TAP: Byte = 0x01

    fun computeChecksum(length: Int, payload: ByteArray): Int {
        var sum = length and 0xFF
        for (b in payload) {
            sum = (sum + (b.toInt() and 0xFF)) and 0xFF
        }
        return sum and 0xFF
    }

    fun buildFrame(cmd1: Int, cmd2: Int, payload: ByteArray = ByteArray(0)): ByteArray {
        val len = payload.size and 0xFF
        val chk = computeChecksum(len, payload)
        val out = ByteArray(6 + payload.size)
        out[0] = FRAME_START.toByte()
        out[1] = (cmd1 and 0xFF).toByte()
        out[2] = (cmd2 and 0xFF).toByte()
        out[3] = len.toByte()
        if (payload.isNotEmpty()) {
            System.arraycopy(payload, 0, out, 4, payload.size)
        }
        out[4 + payload.size] = chk.toByte()
        out[5 + payload.size] = FRAME_END.toByte()
        return out
    }

    fun buildVersionFrame(): ByteArray =
        buildFrame(CMD_VERSION_1, CMD_VERSION_2)

    fun buildReadButtonConfigFrame(): ByteArray =
        buildFrame(CMD_READ_BUTTONS_1, CMD_READ_BUTTONS_2)

    fun buildWriteButtonConfigFrame(config12: ByteArray): ByteArray {
        require(config12.size == BUTTON_CONFIG_LENGTH) {
            "EarFun button config must be $BUTTON_CONFIG_LENGTH bytes, got ${config12.size}"
        }
        return buildFrame(CMD_WRITE_BUTTONS_1, CMD_WRITE_BUTTONS_2, config12)
    }

    fun buildDisableSingleTapConfig(
        original12: ByteArray,
        disableLeft: Boolean,
        disableRight: Boolean,
    ): ByteArray {
        require(original12.size == BUTTON_CONFIG_LENGTH) {
            "EarFun button config must be $BUTTON_CONFIG_LENGTH bytes"
        }
        val copy = original12.copyOf()
        if (disableLeft) copy[INDEX_LEFT_SINGLE_TAP] = FUNC_NONE
        if (disableRight) copy[INDEX_RIGHT_SINGLE_TAP] = FUNC_NONE
        return copy
    }

    /**
     * Computes the 12-byte button config to apply while connected:
     * - If [disableSingleTapMusic] is true, sets active sides to [FUNC_NONE] (0x00).
     * - Otherwise, ensures active sides that are currently [FUNC_NONE] (0x00) are temporarily
     *   set to [FUNC_DEFAULT_SINGLE_TAP] (0x01), because EarFun Clip 2 firmware suppresses
     *   `CMD 23 65` single-tap events on sides whose button slot is `0x00`.
     */
    fun buildEffectiveButtonConfig(
        original12: ByteArray,
        disableSingleTapMusic: Boolean,
        activeLeft: Boolean,
        activeRight: Boolean,
    ): ByteArray {
        require(original12.size == BUTTON_CONFIG_LENGTH) {
            "EarFun button config must be $BUTTON_CONFIG_LENGTH bytes"
        }
        val copy = original12.copyOf()
        if (disableSingleTapMusic) {
            if (activeLeft) copy[INDEX_LEFT_SINGLE_TAP] = FUNC_NONE
            if (activeRight) copy[INDEX_RIGHT_SINGLE_TAP] = FUNC_NONE
        } else {
            if (activeLeft && copy[INDEX_LEFT_SINGLE_TAP] == FUNC_NONE) {
                copy[INDEX_LEFT_SINGLE_TAP] = FUNC_DEFAULT_SINGLE_TAP
            }
            if (activeRight && copy[INDEX_RIGHT_SINGLE_TAP] == FUNC_NONE) {
                copy[INDEX_RIGHT_SINGLE_TAP] = FUNC_DEFAULT_SINGLE_TAP
            }
        }
        return copy
    }

    fun buildSetTapNotifyFrame(mask: Int): ByteArray =
        buildFrame(CMD_SET_TAP_NOTIFY_1, CMD_SET_TAP_NOTIFY_2, byteArrayOf((mask and 0xFF).toByte()))

    fun parseTapEvent(frame: EarFunFrame): EarFunTapSide? {
        if (frame.cmd1 != CMD_TAP_EVENT_1 || frame.cmd2 != CMD_TAP_EVENT_2) return null
        if (frame.payload.size != 1) return null
        return when (frame.payload[0].toInt() and 0xFF) {
            TAP_MASK_LEFT -> EarFunTapSide.LEFT
            TAP_MASK_RIGHT -> EarFunTapSide.RIGHT
            else -> null
        }
    }

    fun parseButtonConfig(frame: EarFunFrame): ByteArray? {
        if (frame.cmd1 != CMD_READ_BUTTONS_1 || frame.cmd2 != CMD_READ_BUTTONS_2) return null
        if (frame.payload.size != BUTTON_CONFIG_LENGTH) return null
        return frame.payload.copyOf()
    }

    fun parseVersion(frame: EarFunFrame): String? {
        if (frame.cmd1 != CMD_VERSION_1 || frame.cmd2 != CMD_VERSION_2) return null
        if (frame.payload.isEmpty()) return null
        val text = frame.payload.toString(Charsets.US_ASCII).trim { it <= ' ' || it == '\u0000' }
        return text.ifBlank { null }
    }
}

/**
 * Streaming parser for EarFun Clip 2 SPP frames that handles arbitrary read chunk boundaries
 * and resynchronizes on malformed bytes.
 */
class EarFunFrameParser {
    private val buffer = ArrayList<Byte>(128)

    fun feed(chunk: ByteArray, length: Int = chunk.size): List<EarFunFrame> {
        for (i in 0 until length) {
            buffer.add(chunk[i])
        }
        val frames = mutableListOf<EarFunFrame>()

        while (buffer.size >= 6) {
            val startIdx = buffer.indexOfFirst { (it.toInt() and 0xFF) == EarFunClip2Protocol.FRAME_START }
            if (startIdx < 0) {
                buffer.clear()
                break
            }
            if (startIdx > 0) {
                repeat(startIdx) { buffer.removeAt(0) }
            }
            if (buffer.size < 6) break

            val payloadLen = buffer[3].toInt() and 0xFF
            if (payloadLen > EarFunClip2Protocol.MAX_PAYLOAD_LEN) {
                // False sync byte; skip 0xEF and continue searching
                buffer.removeAt(0)
                continue
            }

            val totalLen = 6 + payloadLen
            if (buffer.size < totalLen) {
                // Wait for remaining bytes
                break
            }

            val endByte = buffer[totalLen - 1].toInt() and 0xFF
            val payload = ByteArray(payloadLen) { idx -> buffer[4 + idx] }
            val chk = buffer[4 + payloadLen].toInt() and 0xFF
            val expectedChk = EarFunClip2Protocol.computeChecksum(payloadLen, payload)

            if (endByte == EarFunClip2Protocol.FRAME_END && chk == expectedChk) {
                val cmd1 = buffer[1].toInt() and 0xFF
                val cmd2 = buffer[2].toInt() and 0xFF
                frames.add(EarFunFrame(cmd1 = cmd1, cmd2 = cmd2, payload = payload))
                repeat(totalLen) { buffer.removeAt(0) }
            } else {
                // Bad checksum or trailer; advance past the candidate 0xEF
                buffer.removeAt(0)
            }
        }

        // Prevent unbounded buffer growth if noise arrives without 0xEF
        if (buffer.size > 512) {
            buffer.clear()
        }

        return frames
    }

    fun reset() {
        buffer.clear()
    }
}
