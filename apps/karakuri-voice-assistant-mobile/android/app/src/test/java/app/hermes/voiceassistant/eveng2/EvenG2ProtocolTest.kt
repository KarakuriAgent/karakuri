package app.hermes.voiceassistant.eveng2

import app.hermes.voiceassistant.data.MicInputSource
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class EvenG2ProtocolTest {

    private fun ByteArray.toHex(): String = joinToString(" ") { "%02X".format(it) }

    @Test
    fun `auth packets 1 2 4 5 6 match verified even-g2-protocol hex bytes`() {
        val packets = EvenG2Protocol.buildAuthPackets(timestampSec = 1_740_000_000L)
        assertEquals(7, packets.size)
        assertEquals(
            "AA 21 01 0C 01 01 80 00 08 04 10 0C 1A 04 08 01 10 04 C6 BC",
            packets[0].toHex(),
        )
        assertEquals(
            "AA 21 02 0A 01 01 80 20 08 05 10 0E 22 02 08 02 C2 9E",
            packets[1].toHex(),
        )
        assertEquals(
            "AA 21 04 0C 01 01 80 00 08 04 10 10 1A 04 08 01 10 04 D6 D9",
            packets[3].toHex(),
        )
        assertEquals(
            "AA 21 05 0C 01 01 80 00 08 04 10 11 1A 04 08 01 10 04 B7 61",
            packets[4].toHex(),
        )
        assertEquals(
            "AA 21 06 0A 01 01 80 20 08 05 10 12 22 02 08 01 D0 21",
            packets[5].toHex(),
        )
    }

    @Test
    fun `EvenHub prelude matches live-confirmed SID 0x01 seq 0x92 layout`() {
        val prelude = EvenG2Protocol.buildEvenHubPreludeFrame()
        assertEquals(0xAA.toByte(), prelude[0])
        assertEquals(0x21.toByte(), prelude[1])
        assertEquals(0x92.toByte(), prelude[2])
        assertEquals(0x01.toByte(), prelude[6]) // SID_APP_LAUNCH
        assertEquals(0x20.toByte(), prelude[7]) // FLAG_REQUEST
    }

    @Test
    fun `EvenHub create page text upgrade and heartbeat target SID 0xE0`() {
        val createFrames = EvenG2Protocol.buildEvenHubCreateTextPageFrames(
            seq = 0x10,
            magic = 101,
            initialText = "[Hermes]\n聞いています...",
        )
        assertEquals(1, createFrames.size)
        assertEquals(0xE0.toByte(), createFrames[0][6])
        assertEquals(0x20.toByte(), createFrames[0][7])

        val upgradeFrames = EvenG2Protocol.buildEvenHubTextUpgradeFrames(
            seq = 0x11,
            magic = 102,
            text = "こんにちは。今日の予定を確認します。",
        )
        assertEquals(1, upgradeFrames.size)
        assertEquals(0xE0.toByte(), upgradeFrames[0][6])

        val hbFrames = EvenG2Protocol.buildEvenHubHeartbeatFrames(seq = 0x12, magic = 0x4F)
        assertEquals(1, hbFrames.size)
        assertEquals(0xE0.toByte(), hbFrames[0][6])
        // Hardware-verified BTSnoop vector (G2_BLE_PROTOCOL.md §2): 08 0C 10 4F 72 00 + CRC LE 79 CC
        assertEquals("AA 21 12 08 01 01 E0 20 08 0C 10 4F 72 00 79 CC", hbFrames[0].toHex())

        val shutdownFrames = EvenG2Protocol.buildEvenHubShutdownFrames(seq = 0x13, magic = 104, exitMode = 0)
        assertEquals(1, shutdownFrames.size)
        assertEquals(0xE0.toByte(), shutdownFrames[0][6])
        assertEquals(0x20.toByte(), shutdownFrames[0][7])
        // Payload: cmd=9 (08 09), magic=104 (10 68), field 11 = {1: 0} (5A 02 08 00)
        assertTrue(shutdownFrames[0].toHex().contains("08 09 10 68 5A 02 08 00"))

        val keepAlive = EvenG2Protocol.buildBleKeepAliveFrame(seq = 23, magic = 35)
        assertEquals("AA 21 17 08 01 01 80 00 08 0E 10 23 6A 00 2A EC", keepAlive.toHex())
    }

    @Test
    fun `msgId wraps strictly within single byte 0x00 to 0xFF`() {
        val wrappedKeepAlive = EvenG2Protocol.buildBleKeepAliveFrame(seq = 1, magic = 256 + 35)
        val baseKeepAlive = EvenG2Protocol.buildBleKeepAliveFrame(seq = 1, magic = 35)
        assertEquals(baseKeepAlive.toHex(), wrappedKeepAlive.toHex())

        val wrappedHb = EvenG2Protocol.buildEvenHubHeartbeatFrames(seq = 2, magic = 256 + 0x4F).first()
        val baseHb = EvenG2Protocol.buildEvenHubHeartbeatFrames(seq = 2, magic = 0x4F).first()
        assertEquals(baseHb.toHex(), wrappedHb.toHex())
    }

    @Test
    fun `multi-packet framing never splits 2-byte CRC across packets at chunk boundary`() {
        for (size in listOf(230, 231, 232, 233)) {
            val payload = ByteArray(size) { (it and 0xFF).toByte() }
            val frames = EvenG2Protocol.frameProtobuf(
                payload = payload,
                sid = EvenG2Protocol.SID_EVENHUB,
                flag = EvenG2Protocol.FLAG_REQUEST,
                seq = 0x33,
            )
            val reassembledWithCrc = frames.fold(ByteArray(0)) { acc, f ->
                val declaredLen = f[3].toInt() and 0xFF
                assertEquals(8 + declaredLen, f.size)
                assertTrue(f.size <= EvenG2Protocol.MAX_WRITE_BYTES)
                acc + f.copyOfRange(8, f.size)
            }
            assertEquals(size + 2, reassembledWithCrc.size)
            // Final packet must contain at least the full 2-byte CRC
            assertTrue((frames.last()[3].toInt() and 0xFF) >= 2)
        }
    }

    @Test
    fun `multi-packet EvenHub text upgrade splits cleanly under 240 bytes per BLE write`() {
        val longJapanese = "これは非常に長い日本語の応答テキストです。".repeat(15)
        val frames = EvenG2Protocol.buildEvenHubTextUpgradeFrames(
            seq = 0x20,
            magic = 200,
            text = longJapanese,
        )
        assertTrue(frames.size > 1, "Expected multi-packet fragmentation")
        for ((idx, frame) in frames.withIndex()) {
            assertTrue(frame.size <= EvenG2Protocol.MAX_WRITE_BYTES)
            assertEquals(frames.size.toByte(), frame[4]) // pktTot
            assertEquals((idx + 1).toByte(), frame[5]) // pktSer
            assertEquals(0x20.toByte(), frame[2]) // constant seq across fragments
        }
    }

    @Test
    fun `formatHudText followTail keeps header and newest lines visible`() {
        val longBody = (1..12).joinToString("\n") { "行$it のテスト内容" }
        val tailHud = EvenG2TextFormatter.formatHudText(longBody, header = "思考中", followTail = true)
        val lines = tailHud.split('\n')
        assertEquals("[思考中]", lines.first())
        assertEquals(EvenG2TextFormatter.MAX_VISIBLE_LINES, lines.size)
        assertTrue(lines.last().contains("行12"))
    }

    @Test
    fun `parses G2 left and right temple names`() {
        assertEquals("12" to 'L', EvenG2BleManager.parseG2DeviceName("Even G2_12_L_ABC123"))
        assertEquals("12" to 'R', EvenG2BleManager.parseG2DeviceName("Even G2_12_R_DEF456"))
        assertEquals("00" to 'L', EvenG2BleManager.parseG2DeviceName("Even G2_L_ABC123"))
        assertEquals("00" to 'R', EvenG2BleManager.parseG2DeviceName("Even G2 R"))
        assertEquals(null, EvenG2BleManager.parseG2DeviceName("Other Headset"))
    }

    @Test
    fun `EvenHub AudioCtrCommand matches EvenHub proto Cmd 15 field 18 wire format`() {
        val enableFrames = EvenG2Protocol.buildEvenHubAudioControlFrames(
            seq = 0x24,
            magic = 0x55,
            enable = true,
        )
        assertEquals(1, enableFrames.size)
        assertEquals(0xE0.toByte(), enableFrames[0][6])
        assertEquals(0x20.toByte(), enableFrames[0][7])
        // Cmd=15 (08 0F), MagicRandom=0x55 (10 55), field 18 = {1: 1} (92 01 02 08 01)
        assertTrue(enableFrames[0].toHex().contains("08 0F 10 55 92 01 02 08 01"))

        val disableFrames = EvenG2Protocol.buildEvenHubAudioControlFrames(
            seq = 0x25,
            magic = 0x56,
            enable = false,
        )
        assertEquals(1, disableFrames.size)
        // Cmd=15 (08 0F), MagicRandom=0x56 (10 56), field 18 = {} (92 01 00)
        assertTrue(disableFrames[0].toHex().contains("08 0F 10 56 92 01 00"))
    }

    @Test
    fun `EvenG2AudioStreamDecoder decodes 205-byte LC3 bursts deduplicates and conceals gaps`() {
        var plcCalls = 0
        var realFrameCalls = 0
        val fakeBackend = object : Lc3FrameDecoderBackend {
            override fun decodeFrame(
                inBytes: ByteArray?,
                inOffset: Int,
                inLength: Int,
                outPcm: ShortArray,
                outOffset: Int,
            ): Boolean {
                if (inBytes == null) {
                    plcCalls += 1
                    for (i in 0 until EvenG2AudioStreamDecoder.LC3_FRAME_SAMPLES) {
                        outPcm[outOffset + i] = 0
                    }
                } else {
                    realFrameCalls += 1
                    val marker = (inBytes[inOffset].toInt() and 0xFF) * 10
                    for (i in 0 until EvenG2AudioStreamDecoder.LC3_FRAME_SAMPLES) {
                        outPcm[outOffset + i] = marker.toShort()
                    }
                }
                return true
            }

            override fun close() = Unit
        }

        val chunks = ArrayList<DecodedG2PcmChunk>()
        EvenG2AudioStreamDecoder(fakeBackend).use { decoder ->
            val pkt10 = ByteArray(205) { idx -> if (idx == 204) 10 else 50 }
            decoder.feedPacket(pkt10) { chunks.add(it) }
            // Exact duplicate packet (e.g. mirrored temple notify) -> ignored
            decoder.feedPacket(pkt10.copyOf()) { chunks.add(it) }

            // Counter jumps from 10 to 12 -> 1 missing packet concealed via 5 PLC frames + 1 real packet
            val pkt12 = ByteArray(205) { idx -> if (idx == 204) 12 else 60 }
            decoder.feedPacket(pkt12) { chunks.add(it) }

            // Truncated 120-byte MTU packet -> 3 complete 40-byte frames (480 samples)
            val truncated = ByteArray(120) { 40 }
            decoder.feedPacket(truncated) { chunks.add(it) }
        }

        assertEquals(5, plcCalls)
        assertEquals(5 + 5 + 3, realFrameCalls)
        assertEquals(4, chunks.size) // pkt10, 1 PLC chunk, pkt12, truncated
        assertEquals(800, chunks[0].sampleCount)
        assertEquals(1600, chunks[0].pcmBytesLe.size)
        // 50 * 10 = 500 = 0x01F4 -> LE F4 01
        assertEquals(0xF4.toByte(), chunks[0].pcmBytesLe[0])
        assertEquals(0x01.toByte(), chunks[0].pcmBytesLe[1])
        assertTrue(chunks[0].rmsDb > 4.0f)
        assertEquals(480, chunks[3].sampleCount)
    }

    @Test
    fun `MicInputSource resolves persisted values and defaults safely to BUILT_IN`() {
        assertEquals(MicInputSource.BUILT_IN, MicInputSource.fromNameOrDefault(null))
        assertEquals(MicInputSource.BUILT_IN, MicInputSource.fromNameOrDefault("UNKNOWN"))
        assertEquals(MicInputSource.BUILT_IN, MicInputSource.fromNameOrDefault("BUILT_IN"))
        assertEquals(MicInputSource.BLUETOOTH, MicInputSource.fromNameOrDefault("BLUETOOTH"))
        assertEquals(MicInputSource.EVEN_G2, MicInputSource.fromNameOrDefault("EVEN_G2"))
    }

    @Test
    fun `G2 setting packets encode brightness height depth and head-up on SID 0x09`() {
        // Brightness: manual level=60 -> G2SettingPackage{1:1, 2:0x33, 3:{1:{1:0, 2:60}}}
        // Inner brightness: 08 00 10 3C (4B), info: 0A 04 08 00 10 3C (6B),
        // pkg: 08 01 10 33 1A 06 0A 04 08 00 10 3C
        val brightManual = EvenG2Protocol.buildSetBrightnessFrames(
            seq = 0x10,
            magic = 0x33,
            level = 60,
            autoAdjust = false,
        )
        assertEquals(1, brightManual.size)
        assertEquals(0x09.toByte(), brightManual[0][6])
        assertEquals(0x20.toByte(), brightManual[0][7])
        assertTrue(brightManual[0].toHex().contains("08 01 10 33 1A 06 0A 04 08 00 10 3C"))

        // Auto brightness: auto=1, level clamped to 100 (0x64)
        val brightAuto = EvenG2Protocol.buildSetBrightnessFrames(
            seq = 0x11,
            magic = 0x34,
            level = 150,
            autoAdjust = true,
        )
        assertTrue(brightAuto[0].toHex().contains("08 01 10 34 1A 06 0A 04 08 01 10 64"))

        // Display height (Y coordinate level=9, field 2 of DeviceReceiveInfoFromAPP -> tag 0x12)
        // yW: 08 09 (2B), info: 12 02 08 09 (4B), pkg: 08 01 10 35 1A 04 12 02 08 09
        val heightFrames = EvenG2Protocol.buildSetDisplayHeightFrames(seq = 0x12, magic = 0x35, level = 9)
        assertEquals(0x09.toByte(), heightFrames[0][6])
        assertEquals(0x20.toByte(), heightFrames[0][7])
        assertTrue(heightFrames[0].toHex().contains("08 01 10 35 1A 04 12 02 08 09"))

        // Display depth (X coordinate level=2, field 3 of DeviceReceiveInfoFromAPP -> tag 0x1A)
        // xW: 08 02 (2B), info: 1A 02 08 02 (4B), pkg: 08 01 10 36 1A 04 1A 02 08 02
        val depthFrames = EvenG2Protocol.buildSetDisplayDepthFrames(seq = 0x13, magic = 0x36, level = 2)
        assertEquals(0x09.toByte(), depthFrames[0][6])
        assertTrue(depthFrames[0].toHex().contains("08 01 10 36 1A 04 1A 02 08 02"))

        // Head-up switch ON (field 4 -> tag 0x22, sub-field 1 -> 08 01)
        val headUpOn = EvenG2Protocol.buildSetHeadUpSwitchFrames(seq = 0x14, magic = 0x37, enabled = true)
        assertTrue(headUpOn[0].toHex().contains("08 01 10 37 1A 04 22 02 08 01"))

        // Head-up angle 25 deg (field 4 -> tag 0x22, sub-field 2 -> 10 19)
        val headUpAngle = EvenG2Protocol.buildSetHeadUpAngleFrames(seq = 0x15, magic = 0x38, angle = 25)
        assertTrue(headUpAngle[0].toHex().contains("08 01 10 38 1A 04 22 02 10 19"))
    }

    @Test
    fun `EvenHub rebuild page encodes cmd 7 field 7 custom coordinates and border`() {
        val customLayout = EvenG2DisplayLayout(x = 40, y = 24, width = 480, height = 200, padding = 8)
        val frames = EvenG2Protocol.buildEvenHubRebuildTextPageFrames(
            seq = 0x40,
            magic = 0x41,
            text = "テスト",
            layout = customLayout,
            borderWidth = 1,
            borderColor = 12,
            borderRadius = 2,
        )
        assertEquals(1, frames.size)
        assertEquals(0xE0.toByte(), frames[0][6])
        assertEquals(0x20.toByte(), frames[0][7])
        val hex = frames[0].toHex()
        // Outer EvenHub header: cmd=7 (08 07), magic=0x41 (10 41), field 7 length-delimited (3A)
        assertTrue(hex.contains("08 07 10 41 3A"))
        // TextContainerProperty: x=40 (08 28), y=24 (10 18), borderWidth=1 (28 01), borderColor=12 (30 0C),
        // borderRadius=2 (38 02), padding=8 (40 08)
        assertTrue(hex.contains("08 28 10 18"))
        assertTrue(hex.contains("28 01 30 0C 38 02 40 08"))
    }

    @Test
    fun `EvenG2DisplayLayout normalizes bounds and EvenG2TextFormatter adapts wrapping`() {
        val outOfBounds = EvenG2DisplayLayout(x = 500, y = 250, width = 300, height = 160, padding = 99).normalized()
        assertEquals(300, outOfBounds.width)
        assertEquals(160, outOfBounds.height)
        assertEquals(EvenG2DisplayLayout.CANVAS_WIDTH - 300, outOfBounds.x)
        assertEquals(EvenG2DisplayLayout.CANVAS_HEIGHT - 160, outOfBounds.y)
        assertEquals(EvenG2DisplayLayout.MAX_PADDING, outOfBounds.padding)

        // Default full-screen layout keeps exact historical column/line limits
        assertEquals(
            EvenG2TextFormatter.MAX_VISUAL_COLUMNS,
            EvenG2TextFormatter.maxVisualColumnsFor(EvenG2DisplayLayout.DEFAULT),
        )
        assertEquals(
            EvenG2TextFormatter.MAX_VISIBLE_LINES,
            EvenG2TextFormatter.maxVisibleLinesFor(EvenG2DisplayLayout.DEFAULT),
        )

        // Narrower/shorter layout scales wrapping proportionally
        val compact = EvenG2DisplayLayout(x = 72, y = 44, width = 288, height = 144, padding = 0)
        assertEquals(22, EvenG2TextFormatter.maxVisualColumnsFor(compact))
        assertEquals(3, EvenG2TextFormatter.maxVisibleLinesFor(compact))

        val formatted = EvenG2TextFormatter.formatHudText(
            body = "1行目\n2行目\n3行目\n4行目",
            header = "Hermes",
            followTail = true,
            layout = compact,
        )
        val lines = formatted.split('\n')
        assertEquals(3, lines.size)
        assertEquals("[Hermes]", lines[0])
        assertEquals("4行目", lines.last())
    }
}
