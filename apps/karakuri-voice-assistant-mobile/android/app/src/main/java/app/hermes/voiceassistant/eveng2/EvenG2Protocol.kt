package app.hermes.voiceassistant.eveng2

import java.io.ByteArrayOutputStream
import java.util.TimeZone
import java.util.UUID

/**
 * Pixel-level EvenHub text container layout on the Even G2 576x288 micro-LED canvas.
 * Allows fine-grained X/Y offset, width/height, and padding adjustments beyond the
 * coarse hardware presets in the official Even app.
 */
data class EvenG2DisplayLayout(
    val x: Int = 0,
    val y: Int = 0,
    val width: Int = CANVAS_WIDTH,
    val height: Int = CANVAS_HEIGHT,
    val padding: Int = 0,
) {
    fun normalized(): EvenG2DisplayLayout {
        val clampedWidth = width.coerceIn(MIN_WIDTH, CANVAS_WIDTH)
        val clampedHeight = height.coerceIn(MIN_HEIGHT, CANVAS_HEIGHT)
        val clampedX = x.coerceIn(0, CANVAS_WIDTH - clampedWidth)
        val clampedY = y.coerceIn(0, CANVAS_HEIGHT - clampedHeight)
        val maxPadding = minOf(MAX_PADDING, minOf(clampedWidth, clampedHeight) / 4)
        val clampedPadding = padding.coerceIn(0, maxPadding)
        return EvenG2DisplayLayout(
            x = clampedX,
            y = clampedY,
            width = clampedWidth,
            height = clampedHeight,
            padding = clampedPadding,
        )
    }

    val isDefaultFullScreen: Boolean
        get() = x == 0 && y == 0 && width == CANVAS_WIDTH && height == CANVAS_HEIGHT && padding == 0

    companion object {
        const val CANVAS_WIDTH = 576
        const val CANVAS_HEIGHT = 288
        const val MIN_WIDTH = 160
        const val MIN_HEIGHT = 72
        const val MAX_PADDING = 32

        val DEFAULT = EvenG2DisplayLayout()
    }
}

/**
 * Hardware-level Even G2 display and brightness parameters sent via SID 0x09 (G2_SETTING).
 */
data class EvenG2HardwareDisplayConfig(
    val autoBrightness: Boolean = true,
    val brightnessLevel: Int = DEFAULT_BRIGHTNESS_LEVEL,
    val displayHeightLevel: Int = DEFAULT_DISPLAY_HEIGHT_LEVEL,
    val displayDepthLevel: Int = DEFAULT_DISPLAY_DEPTH_LEVEL,
    val headUpEnabled: Boolean = true,
    val headUpAngle: Int = DEFAULT_HEAD_UP_ANGLE,
    val syncOnConnect: Boolean = false,
) {
    fun normalized(): EvenG2HardwareDisplayConfig = copy(
        brightnessLevel = brightnessLevel.coerceIn(MIN_BRIGHTNESS_LEVEL, MAX_BRIGHTNESS_LEVEL),
        displayHeightLevel = displayHeightLevel.coerceIn(MIN_DISPLAY_HEIGHT_LEVEL, MAX_DISPLAY_HEIGHT_LEVEL),
        displayDepthLevel = displayDepthLevel.coerceIn(MIN_DISPLAY_DEPTH_LEVEL, MAX_DISPLAY_DEPTH_LEVEL),
        headUpAngle = headUpAngle.coerceIn(MIN_HEAD_UP_ANGLE, MAX_HEAD_UP_ANGLE),
    )

    companion object {
        const val MIN_BRIGHTNESS_LEVEL = 1
        const val MAX_BRIGHTNESS_LEVEL = 100
        const val DEFAULT_BRIGHTNESS_LEVEL = 50

        const val MIN_DISPLAY_HEIGHT_LEVEL = 0
        const val MAX_DISPLAY_HEIGHT_LEVEL = 12
        const val DEFAULT_DISPLAY_HEIGHT_LEVEL = 6

        const val MIN_DISPLAY_DEPTH_LEVEL = 0
        const val MAX_DISPLAY_DEPTH_LEVEL = 2
        const val DEFAULT_DISPLAY_DEPTH_LEVEL = 1

        const val MIN_HEAD_UP_ANGLE = 0
        const val MAX_HEAD_UP_ANGLE = 60
        const val DEFAULT_HEAD_UP_ANGLE = 20

        val DEFAULT = EvenG2HardwareDisplayConfig()
    }
}

/**
 * Pure Kotlin implementation of the live-confirmed Even Realities G2 BLE protocol:
 * - Service 0x5450, Write 0x5401, Notify 0x5402
 * - Multi-packet framing with CRC-16/CCITT-FALSE (little-endian across full payload)
 * - Session auth (SID 0x80)
 * - Hardware display & brightness settings (SID 0x09, G2_SETTING)
 * - EvenHub (SID 0xE0) prelude, text container create (cmd 0), rebuild (cmd 7),
 *   instant text upgrade (cmd 5), shutdown (cmd 9), heartbeat (cmd 12), and audio control (cmd 15)
 */
object EvenG2Protocol {

    val SERVICE_UUID: UUID = UUID.fromString("00002760-08c2-11e1-9073-0e8ac72e5450")
    val WRITE_CHAR_UUID: UUID = UUID.fromString("00002760-08c2-11e1-9073-0e8ac72e5401")
    val NOTIFY_CHAR_UUID: UUID = UUID.fromString("00002760-08c2-11e1-9073-0e8ac72e5402")
    val AUDIO_SERVICE_UUID: UUID = UUID.fromString("00002760-08c2-11e1-9073-0e8ac72e6450")
    val AUDIO_NOTIFY_CHAR_UUID: UUID = UUID.fromString("00002760-08c2-11e1-9073-0e8ac72e6402")
    val CCCD_UUID: UUID = UUID.fromString("00002902-0000-1000-8000-00805f9b34fb")

    const val MAGIC: Byte = 0xAA.toByte()
    const val TYPE_COMMAND: Byte = 0x21
    const val RECOMMENDED_MTU = 247
    const val MAX_WRITE_BYTES = 240
    const val CHUNK_SIZE = 232

    const val SID_APP_LAUNCH = 0x01
    const val SID_G2_SETTING = 0x09
    const val SID_AUTH = 0x80
    const val SID_EVENHUB = 0xE0
    const val FLAG_REQUEST = 0x20

    const val G2_SETTING_CMD_DEVICE_RECEIVE_INFO = 1
    const val G2_SETTING_CMD_DEVICE_RECEIVE_REQUEST = 2

    const val PRELUDE_ACK_MAGIC = 156
    const val PRELUDE_SEQ = 0x92
    const val DEFAULT_WIDGET_ID = 10000
    const val DEFAULT_CONTAINER_ID = 1
    const val DEFAULT_CONTAINER_NAME = "dashboard"
    const val CMD_REBUILD_PAGE = 7
    const val FIELD_REBUILD_PAGE = 7
    const val CMD_AUDIO_CTR = 15 // APP_REQUEST_AUDIO_CTR_PACKET
    const val FIELD_AUDIO_CTR_CMD = 18 // evenhub_main_msg_ctx.AudioCtrCommand

    const val DELAY_TEMPLE_MS = 10L
    const val DELAY_AUTH_PACKET_MS = 100L
    const val DELAY_POST_AUTH_MS = 350L
    const val DELAY_PRELUDE_MS = 450L
    const val DELAY_FRAGMENT_MS = 50L
    const val EVENHUB_HEARTBEAT_MS = 3_500L
    // Official Even App BTSnoop cadence for 80-00 BASE_CONNECT_HEART_BEAT is 15.00s per lens
    // (L -> +2s -> R); 12s keeps us safely below 15s even with minor Doze/scheduling jitter.
    const val BLE_KEEPALIVE_INTERVAL_MS = 12_000L
    const val BLE_KEEPALIVE_LEFT_LEAD_MS = 2_000L

    fun encodeSignedVarint(value: Long): ByteArray {
        val out = ByteArrayOutputStream(10)
        var v = value
        while (v.toULong() > 0x7FuL) {
            out.write(((v and 0x7FL) or 0x80L).toInt())
            v = v ushr 7
        }
        out.write((v and 0x7FL).toInt())
        return out.toByteArray()
    }

    /**
     * CRC-16/CCITT-FALSE (init 0xFFFF, poly 0x1021, no reflection, no final XOR).
     * Computed over protobuf payload bytes ONLY (excluding the 8-byte frame header).
     */
    fun crc16Ccitt(payload: ByteArray, init: Int = 0xFFFF): Int {
        var crc = init
        for (b in payload) {
            crc = crc xor ((b.toInt() and 0xFF) shl 8)
            repeat(8) {
                crc = if ((crc and 0x8000) != 0) {
                    ((crc shl 1) xor 0x1021) and 0xFFFF
                } else {
                    (crc shl 1) and 0xFFFF
                }
            }
        }
        return crc
    }

    fun encodeVarint(value: Long): ByteArray {
        require(value >= 0L) { "Varint value must be non-negative: $value" }
        val out = ByteArrayOutputStream(10)
        var v = value
        while (v > 0x7FL) {
            out.write(((v and 0x7FL) or 0x80L).toInt())
            v = v ushr 7
        }
        out.write((v and 0x7FL).toInt())
        return out.toByteArray()
    }

    fun encodeVarint(value: Int): ByteArray = encodeVarint(value.toLong() and 0xFFFFFFFFL)

    fun encodeKey(fieldNumber: Int, wireType: Int): ByteArray =
        encodeVarint(((fieldNumber shl 3) or wireType).toLong())

    fun encodeVarintField(fieldNumber: Int, value: Int): ByteArray =
        encodeKey(fieldNumber, 0) + encodeVarint(value)

    fun encodeBytesField(fieldNumber: Int, bytes: ByteArray): ByteArray =
        encodeKey(fieldNumber, 2) + encodeVarint(bytes.size) + bytes

    fun encodeStringField(fieldNumber: Int, text: String): ByteArray =
        encodeBytesField(fieldNumber, text.toByteArray(Charsets.UTF_8))

    fun encodeMessageField(fieldNumber: Int, inner: ByteArray): ByteArray =
        encodeBytesField(fieldNumber, inner)

    /**
     * Frames a protobuf payload into one or more AA 21 packets (<= 232-byte payload chunks).
     * Per hardware-verified G2 wire format:
     * - Non-final packets carry raw payload bytes ONLY (no CRC).
     * - Final packet carries the remaining payload bytes + 2-byte CRC-16/CCITT-FALSE LE
     *   computed over the entire reassembled payload.
     */
    fun frameProtobuf(
        payload: ByteArray,
        sid: Int,
        flag: Int,
        seq: Int,
        maxWrite: Int = MAX_WRITE_BYTES,
    ): List<ByteArray> {
        val maxPacketBody = maxOf(2, minOf(CHUNK_SIZE, maxWrite - 8))
        val crc = crc16Ccitt(payload)

        val chunks = ArrayList<ByteArray>()
        var offset = 0
        while (offset < payload.size) {
            val end = minOf(payload.size, offset + maxPacketBody)
            chunks.add(payload.copyOfRange(offset, end))
            offset = end
        }
        if (chunks.isEmpty()) {
            chunks.add(ByteArray(0))
        }
        // Ensure the final packet has room for the 2-byte CRC without exceeding maxPacketBody
        if (chunks.last().size + 2 > maxPacketBody) {
            chunks.add(ByteArray(0))
        }

        val totalFrags = chunks.size
        val frames = ArrayList<ByteArray>(totalFrags)
        for ((i, chunk) in chunks.withIndex()) {
            val isLast = i == totalFrags - 1
            val bodyLen = chunk.size + if (isLast) 2 else 0
            val frame = ByteArray(8 + bodyLen)
            frame[0] = MAGIC
            frame[1] = TYPE_COMMAND
            frame[2] = (seq and 0xFF).toByte()
            frame[3] = (bodyLen and 0xFF).toByte()
            frame[4] = (totalFrags and 0xFF).toByte()
            frame[5] = ((i + 1) and 0xFF).toByte()
            frame[6] = (sid and 0xFF).toByte()
            frame[7] = (flag and 0xFF).toByte()
            if (chunk.isNotEmpty()) {
                System.arraycopy(chunk, 0, frame, 8, chunk.size)
            }
            if (isLast) {
                frame[8 + chunk.size] = (crc and 0xFF).toByte()
                frame[8 + chunk.size + 1] = ((crc ushr 8) and 0xFF).toByte()
            }
            frames.add(frame)
        }
        return frames
    }

    /**
     * Builds the verified 7-packet G2 authentication handshake sequence (seq 0x01..0x07).
     */
    fun buildAuthPackets(
        timestampSec: Long = System.currentTimeMillis() / 1000L,
        utcOffsetQuarterHours: Int = TimeZone.getDefault().getOffset(timestampSec * 1000L) / 900_000,
    ): List<ByteArray> {
        val tsVarint = encodeVarint(timestampSec)
        val tzVarint = encodeSignedVarint(utcOffsetQuarterHours.toLong())

        fun timeSyncPayload(msgId: Int): ByteArray {
            val inner = ByteArrayOutputStream().apply {
                write(0x08)
                write(tsVarint)
                write(0x10)
                write(tzVarint)
            }.toByteArray()
            return ByteArrayOutputStream().apply {
                write(0x08)
                write(0x80)
                write(0x01)
                write(0x10)
                write(msgId and 0xFF)
                write(0x82)
                write(0x08)
                write(encodeVarint(inner.size))
                write(inner)
            }.toByteArray()
        }

        val p1 = frameProtobuf(
            payload = byteArrayOf(0x08, 0x04, 0x10, 0x0C, 0x1A, 0x04, 0x08, 0x01, 0x10, 0x04),
            sid = SID_AUTH,
            flag = 0x00,
            seq = 0x01,
        ).first()
        val p2 = frameProtobuf(
            payload = byteArrayOf(0x08, 0x05, 0x10, 0x0E, 0x22, 0x02, 0x08, 0x02),
            sid = SID_AUTH,
            flag = 0x20,
            seq = 0x02,
        ).first()
        val p3 = frameProtobuf(
            payload = timeSyncPayload(0x0F),
            sid = SID_AUTH,
            flag = 0x20,
            seq = 0x03,
        ).first()
        val p4 = frameProtobuf(
            payload = byteArrayOf(0x08, 0x04, 0x10, 0x10, 0x1A, 0x04, 0x08, 0x01, 0x10, 0x04),
            sid = SID_AUTH,
            flag = 0x00,
            seq = 0x04,
        ).first()
        val p5 = frameProtobuf(
            payload = byteArrayOf(0x08, 0x04, 0x10, 0x11, 0x1A, 0x04, 0x08, 0x01, 0x10, 0x04),
            sid = SID_AUTH,
            flag = 0x00,
            seq = 0x05,
        ).first()
        val p6 = frameProtobuf(
            payload = byteArrayOf(0x08, 0x05, 0x10, 0x12, 0x22, 0x02, 0x08, 0x01),
            sid = SID_AUTH,
            flag = 0x20,
            seq = 0x06,
        ).first()
        val p7 = frameProtobuf(
            payload = timeSyncPayload(0x13),
            sid = SID_AUTH,
            flag = 0x20,
            seq = 0x07,
        ).first()
        return listOf(p1, p2, p3, p4, p5, p6, p7)
    }

    /**
     * Live-confirmed EvenHub session prelude (PRELUDE_F5872) sent once on SID 0x01 before
     * creating an EvenHub text page on SID 0xE0.
     */
    fun buildEvenHubPreludeFrame(): ByteArray {
        val innerMost = encodeVarintField(1, 0) + encodeVarintField(2, 0)
        val field4 = encodeMessageField(
            3,
            encodeMessageField(2, encodeMessageField(2, innerMost)),
        )
        val payload = encodeVarintField(1, 2) +
            encodeVarintField(2, PRELUDE_ACK_MAGIC) +
            encodeMessageField(4, field4)
        return frameProtobuf(
            payload = payload,
            sid = SID_APP_LAUNCH,
            flag = FLAG_REQUEST,
            seq = PRELUDE_SEQ,
        ).first()
    }

    /**
     * Wraps an EvenHub message. Hardware-verified single-byte msgId rule:
     * `magic` MUST stay in `0x00..0xFF` (values >= 256 silently kill the glasses' app slot).
     */
    fun wrapEvenHub(cmd: Int, magic: Int, innerFieldNumber: Int, inner: ByteArray): ByteArray {
        return encodeVarintField(1, cmd) +
            encodeVarintField(2, magic and 0xFF) +
            encodeMessageField(innerFieldNumber, inner)
    }

    private fun buildTextPageInner(
        initialText: String,
        layout: EvenG2DisplayLayout = EvenG2DisplayLayout.DEFAULT,
        borderWidth: Int = 0,
        borderColor: Int = 0,
        borderRadius: Int = 0,
    ): ByteArray {
        val norm = layout.normalized()
        val safeText = initialText.trim().ifEmpty { " " }.take(900)
        val clampedBorderWidth = borderWidth.coerceIn(0, 5)
        val clampedBorderColor = borderColor.coerceIn(0, 15)
        val clampedBorderRadius = borderRadius.coerceIn(0, 10)

        val textObj = ByteArrayOutputStream().apply {
            write(encodeVarintField(1, norm.x))
            write(encodeVarintField(2, norm.y))
            write(encodeVarintField(3, norm.width))
            write(encodeVarintField(4, norm.height))
            if (clampedBorderWidth > 0) {
                write(encodeVarintField(5, clampedBorderWidth))
            }
            if (clampedBorderColor > 0) {
                write(encodeVarintField(6, clampedBorderColor))
            }
            if (clampedBorderRadius > 0) {
                write(encodeVarintField(7, clampedBorderRadius))
            }
            if (norm.padding > 0) {
                write(encodeVarintField(8, norm.padding))
            }
            write(encodeVarintField(9, DEFAULT_CONTAINER_ID))
            write(encodeStringField(10, DEFAULT_CONTAINER_NAME))
            write(encodeVarintField(11, 1)) // capture_events
            write(encodeStringField(12, safeText))
        }.toByteArray()

        return encodeVarintField(1, 1) + // container_total_num
            encodeMessageField(3, textObj) +
            encodeVarintField(5, DEFAULT_WIDGET_ID)
    }

    /**
     * Live-confirmed EvenHub cmd 0 (CreateStartUpPage): single text container named "dashboard"
     * (id=1) placed at [layout] on the 576x288 canvas. Sent on SID 0xE0 to the right lens.
     */
    fun buildEvenHubCreateTextPageFrames(
        seq: Int,
        magic: Int,
        initialText: String,
        layout: EvenG2DisplayLayout = EvenG2DisplayLayout.DEFAULT,
        borderWidth: Int = 0,
        borderColor: Int = 0,
        borderRadius: Int = 0,
    ): List<ByteArray> {
        val inner = buildTextPageInner(
            initialText = initialText,
            layout = layout,
            borderWidth = borderWidth,
            borderColor = borderColor,
            borderRadius = borderRadius,
        )
        val payload = wrapEvenHub(cmd = 0, magic = magic, innerFieldNumber = 3, inner = inner)
        return frameProtobuf(payload = payload, sid = SID_EVENHUB, flag = FLAG_REQUEST, seq = seq)
    }

    /**
     * Live-confirmed EvenHub cmd 7 (RebuildPage): updates container geometry (x/y/width/height/
     * padding/border) and text in-place on SID 0xE0 without tearing down the EvenHub session.
     */
    fun buildEvenHubRebuildTextPageFrames(
        seq: Int,
        magic: Int,
        text: String,
        layout: EvenG2DisplayLayout = EvenG2DisplayLayout.DEFAULT,
        borderWidth: Int = 0,
        borderColor: Int = 0,
        borderRadius: Int = 0,
    ): List<ByteArray> {
        val inner = buildTextPageInner(
            initialText = text,
            layout = layout,
            borderWidth = borderWidth,
            borderColor = borderColor,
            borderRadius = borderRadius,
        )
        val payload = wrapEvenHub(
            cmd = CMD_REBUILD_PAGE,
            magic = magic,
            innerFieldNumber = FIELD_REBUILD_PAGE,
            inner = inner,
        )
        return frameProtobuf(payload = payload, sid = SID_EVENHUB, flag = FLAG_REQUEST, seq = seq)
    }

    /**
     * Live-confirmed EvenHub cmd 5 (TextUpgrade): immediately replaces the displayed text
     * in container id=1 ("dashboard") on SID 0xE0 without recreating the page.
     */
    fun buildEvenHubTextUpgradeFrames(
        seq: Int,
        magic: Int,
        text: String,
    ): List<ByteArray> {
        val safeText = text.trim().ifEmpty { " " }.take(900)
        val utf8Len = safeText.toByteArray(Charsets.UTF_8).size
        val inner = encodeVarintField(1, DEFAULT_CONTAINER_ID) +
            encodeStringField(2, DEFAULT_CONTAINER_NAME) +
            encodeVarintField(3, 0) +
            encodeVarintField(4, utf8Len) +
            encodeStringField(5, safeText)

        val payload = wrapEvenHub(cmd = 5, magic = magic, innerFieldNumber = 9, inner = inner)
        return frameProtobuf(payload = payload, sid = SID_EVENHUB, flag = FLAG_REQUEST, seq = seq)
    }

    /**
     * Live-confirmed EvenHub cmd 12 heartbeat on SID 0xE0:
     * `08 0c 10 <msgId> 72 00` (empty field 14).
     * Must be sent every ~3.5-5s while the page should remain visible.
     */
    fun buildEvenHubHeartbeatFrames(seq: Int, magic: Int): List<ByteArray> {
        val payload = wrapEvenHub(
            cmd = 12,
            magic = magic and 0xFF,
            innerFieldNumber = 14,
            inner = ByteArray(0),
        )
        return frameProtobuf(payload = payload, sid = SID_EVENHUB, flag = FLAG_REQUEST, seq = seq)
    }

    /**
     * Live-confirmed EvenHub cmd 9 shutdown (`shutDownPageContainer`) on SID 0xE0:
     * wrapEvenHub(cmd = 9, magic, field = 11, {1: exitMode}).
     * exitMode = 0 closes the EvenHub page immediately and cleanly without triggering the
     * firmware's "connection lost / app disconnected" banner while retaining BLE GATT.
     */
    fun buildEvenHubShutdownFrames(
        seq: Int,
        magic: Int,
        exitMode: Int = 0,
    ): List<ByteArray> {
        val payload = wrapEvenHub(
            cmd = 9,
            magic = magic and 0xFF,
            innerFieldNumber = 11,
            inner = encodeVarintField(1, exitMode),
        )
        return frameProtobuf(payload = payload, sid = SID_EVENHUB, flag = FLAG_REQUEST, seq = seq)
    }

    /**
     * EvenHub cmd 15 (`APP_REQUEST_AUDIO_CTR_PACKET`) on SID 0xE0:
     * `wrapEvenHub(cmd = 15, magic, field = 18, AudioCtrCmd { AudoFuncEn = 1|0 })`.
     * Requires an active EvenHub page container on the glasses; once enabled, raw 205-byte LC3
     * audio packets stream via `0x6402` (`AUDIO_NOTIFY_CHAR_UUID`) on the Left lens.
     */
    fun buildEvenHubAudioControlFrames(
        seq: Int,
        magic: Int,
        enable: Boolean,
    ): List<ByteArray> {
        val inner = if (enable) encodeVarintField(1, 1) else ByteArray(0)
        val payload = wrapEvenHub(
            cmd = CMD_AUDIO_CTR,
            magic = magic and 0xFF,
            innerFieldNumber = FIELD_AUDIO_CTR_CMD,
            inner = inner,
        )
        return frameProtobuf(
            payload = payload,
            sid = SID_EVENHUB,
            flag = FLAG_REQUEST,
            seq = seq,
        )
    }

    /**
     * Wraps a G2SettingPackage (`g2_setting.proto`, SID 0x09, flag 0x20) carrying
     * `DeviceReceiveInfoFromAPP` (field 3) with `commandId = DEVICE_RECEIVE_INFO (1)`.
     */
    private fun wrapG2SettingInfo(
        seq: Int,
        magic: Int,
        infoFieldNumber: Int,
        infoSubMessage: ByteArray,
    ): List<ByteArray> {
        val infoMsg = encodeMessageField(infoFieldNumber, infoSubMessage)
        val payload = encodeVarintField(1, G2_SETTING_CMD_DEVICE_RECEIVE_INFO) +
            encodeVarintField(2, magic and 0xFF) +
            encodeMessageField(3, infoMsg)
        return frameProtobuf(
            payload = payload,
            sid = SID_G2_SETTING,
            flag = FLAG_REQUEST,
            seq = seq,
        )
    }

    /**
     * Hardware brightness setting (`DeviceReceive_Brightness`, field 1 of `DeviceReceiveInfoFromAPP`):
     * - field 1: `autoAdjust` (1 = auto brightness via OPT3001 ALS, 0 = manual)
     * - field 2: `brightnessLevel` (1..100)
     */
    fun buildSetBrightnessFrames(
        seq: Int,
        magic: Int,
        level: Int,
        autoAdjust: Boolean,
    ): List<ByteArray> {
        val clampedLevel = level.coerceIn(
            EvenG2HardwareDisplayConfig.MIN_BRIGHTNESS_LEVEL,
            EvenG2HardwareDisplayConfig.MAX_BRIGHTNESS_LEVEL,
        )
        val inner = encodeVarintField(1, if (autoAdjust) 1 else 0) +
            encodeVarintField(2, clampedLevel)
        return wrapG2SettingInfo(seq = seq, magic = magic, infoFieldNumber = 1, infoSubMessage = inner)
    }

    /**
     * Hardware vertical display position (`DeviceReceive_Y_Coordinate`, field 2 of
     * `DeviceReceiveInfoFromAPP`): `yCoordinateLevel` in 0..12 (13 levels; full G2 hardware range).
     */
    fun buildSetDisplayHeightFrames(
        seq: Int,
        magic: Int,
        level: Int,
    ): List<ByteArray> {
        val clamped = level.coerceIn(
            EvenG2HardwareDisplayConfig.MIN_DISPLAY_HEIGHT_LEVEL,
            EvenG2HardwareDisplayConfig.MAX_DISPLAY_HEIGHT_LEVEL,
        )
        val inner = encodeVarintField(1, clamped)
        return wrapG2SettingInfo(seq = seq, magic = magic, infoFieldNumber = 2, infoSubMessage = inner)
    }

    /**
     * Hardware virtual imaging distance / depth (`DeviceReceive_X_Coordinate`, field 3 of
     * `DeviceReceiveInfoFromAPP`): `xCoordinateLevel` in 0..2 (0=Near, 1=Mid, 2=Far).
     */
    fun buildSetDisplayDepthFrames(
        seq: Int,
        magic: Int,
        level: Int,
    ): List<ByteArray> {
        val clamped = level.coerceIn(
            EvenG2HardwareDisplayConfig.MIN_DISPLAY_DEPTH_LEVEL,
            EvenG2HardwareDisplayConfig.MAX_DISPLAY_DEPTH_LEVEL,
        )
        val inner = encodeVarintField(1, clamped)
        return wrapG2SettingInfo(seq = seq, magic = magic, infoFieldNumber = 3, infoSubMessage = inner)
    }

    /**
     * Hardware head-up wake switch (`DeviceReceive_Head_UP_Setting`, field 4, sub-field 1).
     */
    fun buildSetHeadUpSwitchFrames(
        seq: Int,
        magic: Int,
        enabled: Boolean,
    ): List<ByteArray> {
        val inner = encodeVarintField(1, if (enabled) 1 else 0)
        return wrapG2SettingInfo(seq = seq, magic = magic, infoFieldNumber = 4, infoSubMessage = inner)
    }

    /**
     * Hardware head-up trigger angle (`DeviceReceive_Head_UP_Setting`, field 4, sub-field 2):
     * `headUpAngle` in 0..60 degrees.
     */
    fun buildSetHeadUpAngleFrames(
        seq: Int,
        magic: Int,
        angle: Int,
    ): List<ByteArray> {
        val clamped = angle.coerceIn(
            EvenG2HardwareDisplayConfig.MIN_HEAD_UP_ANGLE,
            EvenG2HardwareDisplayConfig.MAX_HEAD_UP_ANGLE,
        )
        val inner = encodeVarintField(2, clamped)
        return wrapG2SettingInfo(seq = seq, magic = magic, infoFieldNumber = 4, infoSubMessage = inner)
    }

    /**
     * Captured Even G2 BLE link keep-alive (`BASE_CONNECT_HEART_BEAT`):
     * SID 0x80, flag 0x00, cmd 14 (0x0E), single-byte msgId (0..255), field 13 = empty bytes (6A 00).
     * Sent every 12s (strictly below the official 15.00s cadence) WITHOUT waking the EvenHub display.
     */
    fun buildBleKeepAliveFrame(seq: Int, magic: Int): ByteArray {
        val payload = encodeVarintField(1, 14) +
            encodeVarintField(2, magic and 0xFF) +
            encodeBytesField(13, ByteArray(0))
        return frameProtobuf(
            payload = payload,
            sid = SID_AUTH,
            flag = 0x00,
            seq = seq,
        ).first()
    }
}
