package app.hermes.voiceassistant.earfun

import app.hermes.voiceassistant.data.AgentTriggerSlot
import app.hermes.voiceassistant.data.AppSettings
import org.junit.jupiter.api.Assertions.assertArrayEquals
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class EarFunClip2ProtocolTest {

    private fun hex(vararg bytes: Int): ByteArray = ByteArray(bytes.size) { bytes[it].toByte() }

    @Test
    fun `builds exact confirmed frames from EarFun Clip 2 specification`() {
        // EF 23 60 01 11 12 FE - tap notify ON (left + right)
        assertArrayEquals(
            hex(0xEF, 0x23, 0x60, 0x01, 0x11, 0x12, 0xFE),
            EarFunClip2Protocol.buildSetTapNotifyFrame(EarFunClip2Protocol.TAP_MASK_BOTH),
        )
        // EF 23 60 01 01 02 FE - tap notify ON (left only)
        assertArrayEquals(
            hex(0xEF, 0x23, 0x60, 0x01, 0x01, 0x02, 0xFE),
            EarFunClip2Protocol.buildSetTapNotifyFrame(EarFunClip2Protocol.TAP_MASK_LEFT),
        )
        // EF 23 60 01 00 01 FE - tap notify OFF
        assertArrayEquals(
            hex(0xEF, 0x23, 0x60, 0x01, 0x00, 0x01, 0xFE),
            EarFunClip2Protocol.buildSetTapNotifyFrame(EarFunClip2Protocol.TAP_MASK_OFF),
        )
        // EF 20 70 00 00 FE - read button config
        assertArrayEquals(
            hex(0xEF, 0x20, 0x70, 0x00, 0x00, 0xFE),
            EarFunClip2Protocol.buildReadButtonConfigFrame(),
        )
        // EF 10 10 00 00 FE - version query
        assertArrayEquals(
            hex(0xEF, 0x10, 0x10, 0x00, 0x00, 0xFE),
            EarFunClip2Protocol.buildVersionFrame(),
        )
    }

    @Test
    fun `builds exact original and single-tap-disabled 20 75 button config frames`() {
        val original = hex(0x01, 0x02, 0x03, 0x06, 0x01, 0x02, 0x03, 0x06, 0x11, 0x14, 0x11, 0x14)
        assertArrayEquals(
            hex(0xEF, 0x20, 0x75, 0x0C, 0x01, 0x02, 0x03, 0x06, 0x01, 0x02, 0x03, 0x06, 0x11, 0x14, 0x11, 0x14, 0x6E, 0xFE),
            EarFunClip2Protocol.buildWriteButtonConfigFrame(original),
        )

        val disabledBoth = EarFunClip2Protocol.buildDisableSingleTapConfig(
            original12 = original,
            disableLeft = true,
            disableRight = true,
        )
        assertArrayEquals(
            hex(0xEF, 0x20, 0x75, 0x0C, 0x00, 0x02, 0x03, 0x06, 0x00, 0x02, 0x03, 0x06, 0x11, 0x14, 0x11, 0x14, 0x6C, 0xFE),
            EarFunClip2Protocol.buildWriteButtonConfigFrame(disabledBoth),
        )
    }

    @Test
    fun `auto-enables none single-tap slot via 20 75 when music disable is off`() {
        val leftDisabledOriginal = hex(0x00, 0x04, 0x03, 0x06, 0x01, 0x02, 0x03, 0x06, 0x11, 0x14, 0x11, 0x14)
        val effective = EarFunClip2Protocol.buildEffectiveButtonConfig(
            original12 = leftDisabledOriginal,
            disableSingleTapMusic = false,
            activeLeft = true,
            activeRight = true,
        )
        assertArrayEquals(
            hex(0xEF, 0x20, 0x75, 0x0C, 0x01, 0x04, 0x03, 0x06, 0x01, 0x02, 0x03, 0x06, 0x11, 0x14, 0x11, 0x14, 0x70, 0xFE),
            EarFunClip2Protocol.buildWriteButtonConfigFrame(effective),
        )

        val disabled = EarFunClip2Protocol.buildEffectiveButtonConfig(
            original12 = leftDisabledOriginal,
            disableSingleTapMusic = true,
            activeLeft = true,
            activeRight = true,
        )
        assertArrayEquals(
            hex(0x00, 0x04, 0x03, 0x06, 0x00, 0x02, 0x03, 0x06, 0x11, 0x14, 0x11, 0x14),
            disabled,
        )
    }

    @Test
    fun `parses fragmented stream with noise and extracts left and right single-tap events`() {
        val parser = EarFunFrameParser()
        val leftTap = EarFunClip2Protocol.buildFrame(0x23, 0x65, byteArrayOf(0x01))
        val rightTap = EarFunClip2Protocol.buildFrame(0x23, 0x65, byteArrayOf(0x10))
        val versionBytes = EarFunClip2Protocol.buildFrame(
            0x10,
            0x10,
            "CW200_20260803_v0.3.2".toByteArray(Charsets.US_ASCII),
        )
        val combined = hex(0x99, 0xEF, 0x00, 0xFF) + leftTap + rightTap + versionBytes

        val collected = mutableListOf<EarFunFrame>()
        // Feed 3 bytes at a time to test arbitrary RFCOMM chunk boundaries
        var idx = 0
        while (idx < combined.size) {
            val end = (idx + 3).coerceAtMost(combined.size)
            val slice = combined.copyOfRange(idx, end)
            collected.addAll(parser.feed(slice))
            idx = end
        }

        assertEquals(3, collected.size)
        assertEquals(EarFunTapSide.LEFT, EarFunClip2Protocol.parseTapEvent(collected[0]))
        assertEquals(EarFunTapSide.RIGHT, EarFunClip2Protocol.parseTapEvent(collected[1]))
        assertEquals("CW200_20260803_v0.3.2", EarFunClip2Protocol.parseVersion(collected[2]))
    }

    @Test
    fun `resolves independent presets per trigger slot`() {
        val settings = AppSettings(
            profileName = "robo-kanon",
            useBotChat = true,
            modelId = "gpt-5",
            modelProvider = "openai",
            reasoningEffort = "medium",
            earFunLeftTapProfile = AppSettings.EARFUN_TAP_DISABLED,
            earFunRightTapProfile = AppSettings.EARFUN_TAP_MAIN_PROFILE,
            earFunRightUseBotChat = false,
            earFunRightModelId = "gemini-2.5-flash",
            earFunRightModelProvider = "google",
            earFunRightReasoningEffort = "low",
        )

        val voice = settings.presetFor(AgentTriggerSlot.VOICE_COMMAND)
        assertTrue(voice.enabled)
        assertEquals("robo-kanon", voice.profileName)
        assertTrue(voice.useBotChat)
        assertEquals("gpt-5", voice.modelId)
        assertEquals("openai", voice.modelProvider)
        assertEquals("medium", voice.reasoningEffort)

        assertNull(settings.resolveEarFunTapPreset(EarFunTapSide.LEFT))
        assertNull(settings.resolveEarFunTapProfile(EarFunTapSide.LEFT))

        val right = settings.resolveEarFunTapPreset(EarFunTapSide.RIGHT)
        assertNotNull(right)
        assertEquals("", right!!.profileName)
        assertFalse(right.useBotChat)
        assertEquals("gemini-2.5-flash", right.modelId)
        assertEquals("google", right.modelProvider)
        assertEquals("low", right.reasoningEffort)

        val withLeft = settings.copy(
            earFunLeftTapProfile = "research",
            earFunLeftModelId = "claude-sonnet",
            earFunLeftReasoningEffort = "high",
        )
        val left = withLeft.resolveEarFunTapPreset(EarFunTapSide.LEFT)
        assertNotNull(left)
        assertEquals("research", left!!.profileName)
        assertEquals("claude-sonnet", left.modelId)
        assertEquals("high", left.reasoningEffort)
    }
}
