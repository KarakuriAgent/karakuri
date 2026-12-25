package app.hermes.voiceassistant.data

import app.hermes.voiceassistant.accessibility.AndroidToolSwitch
import app.hermes.voiceassistant.eveng2.EvenG2DisplayLayout
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class SettingsBackupCodecTest {

    @Test
    fun `round-trips every AppSettings field cleanly without auth credentials`() {
        val original = AppSettings(
            serverUrl = "https://hermes.example.org",
            profileName = "researcher",
            useBotChat = false,
            modelId = "claude-opus-4-6",
            modelProvider = "anthropic",
            reasoningEffort = "high",
            micInputSource = MicInputSource.EVEN_G2,
            silenceTimeoutSeconds = 42,
            ttsSpeechRate = 1.3f,
            ttsPitch = 0.9f,
            languageTag = "en-US",
            evenG2Enabled = true,
            evenG2KeepAlive = false,
            evenG2LeftAddress = "AA:BB:CC:DD:EE:01",
            evenG2LeftName = "Even G2_12_L_0001",
            evenG2RightAddress = "AA:BB:CC:DD:EE:02",
            evenG2RightName = "Even G2_12_R_0002",
            evenG2NotificationsEnabled = true,
            evenG2NotificationDurationSeconds = 14,
            evenG2NotificationPackages = setOf("com.slack", "jp.naver.line.android"),
            evenG2AutoBrightness = false,
            evenG2BrightnessLevel = 73,
            evenG2DisplayHeightLevel = 9,
            evenG2DisplayDepthLevel = 2,
            evenG2HeadUpEnabled = false,
            evenG2HeadUpAngle = 35,
            evenG2SyncHardwareDisplayOnConnect = true,
            evenG2CanvasX = 48,
            evenG2CanvasY = 32,
            evenG2CanvasWidth = 440,
            evenG2CanvasHeight = 200,
            evenG2CanvasPadding = 12,
            earFunEnabled = true,
            earFunDeviceAddress = "11:22:33:44:55:66",
            earFunDeviceName = "EarFun Clip 2",
            earFunLeftTapProfile = AppSettings.EARFUN_TAP_MAIN_PROFILE,
            earFunLeftUseBotChat = false,
            earFunLeftModelId = "gpt-5.4",
            earFunLeftModelProvider = "openai",
            earFunLeftReasoningEffort = "medium",
            earFunRightTapProfile = "coder",
            earFunRightUseBotChat = true,
            earFunRightModelId = "gemini-2.5-pro",
            earFunRightModelProvider = "google",
            earFunRightReasoningEffort = "xhigh",
            earFunLeftTapAction = EarFunTapAction.REPLAY_LATEST_BOT_CHAT,
            earFunRightTapAction = EarFunTapAction.VOICE_CHAT,
            earFunDisableSingleTapMusic = true,
            overlayAtTop = true,
            companionEnabled = true,
            companionBridgeUrl = "https://bridge.example.org",
            companionSubscribedProfile = "robo-kanon",
            companionAutoEvenG2 = true,
            companionAutoEarphoneTts = false,
            companionSpeakerFallbackUrgent = true,
            companionMaxSpokenChars = 200,
            companionReplyWindowSeconds = 40,
            companionToolsEnabled = true,
            companionAllowTier2Tools = false,
            androidToolPackages = setOf("com.example.memo"),
            androidShowPointer = false,
        )

        val encoded = SettingsBackupCodec.encode(
            settings = original,
            authState = null,
            exportedAtEpochMs = 1_760_000_000_000L,
        )
        val decoded = SettingsBackupCodec.decode(encoded).getOrThrow()

        assertEquals(SettingsBackupCodec.CURRENT_SCHEMA_VERSION, decoded.schemaVersion)
        assertEquals(1_760_000_000_000L, decoded.exportedAtEpochMs)
        assertEquals(original, decoded.settings)
        assertNull(decoded.authState)
        assertFalse(decoded.includesAuthCredentials)
    }

    @Test
    fun `preserves optional StoredAuthState when included in backup`() {
        val auth = StoredAuthState(
            baseUrl = "https://hermes.example.org",
            authMode = AuthMode.NATIVE_PKCE,
            cloudflareCookies = mapOf("CF_Authorization" to "cf-cookie-token"),
            hermesCookies = mapOf("hermes_session" to "sess-123"),
            oauthSession = MobileOAuthSession(
                accessToken = "access-xyz",
                refreshToken = "refresh-abc",
                expiresAt = 1_800_000_000L,
                provider = "hermes",
                userId = "u-42",
                baseUrl = "https://hermes.example.org",
            ),
            sessionToken = "tok-999",
            userLabel = "kohei",
            cfAccessClientId = "cid-1",
            cfAccessClientSecret = "csec-2",
            companionBridgeToken = "bridge-secret-xyz",
        )

        val encoded = SettingsBackupCodec.encode(
            settings = AppSettings(serverUrl = "https://hermes.example.org"),
            authState = auth,
        )
        val decoded = SettingsBackupCodec.decode(encoded).getOrThrow()

        assertTrue(decoded.includesAuthCredentials)
        assertEquals(auth, decoded.authState)
    }

    @Test
    fun `lifted restrictions are not carried over by a backup`() {
        val encoded = SettingsBackupCodec.encode(
            settings = AppSettings(androidToolSwitches = AndroidToolSwitch.entries.toSet()),
            authState = null,
        )
        assertTrue(SettingsBackupCodec.decode(encoded).getOrThrow().settings.androidToolSwitches.isEmpty())
    }

    @Test
    fun `clamps out-of-range values and tolerates unknown fields on import`() {
        val raw = """
            {
              "app": "hermes-voice-assistant-mobile",
              "schemaVersion": 1,
              "exportedAtEpochMs": 12345,
              "futureTopLevelFlag": true,
              "settings": {
                "serverUrl": "  https://hermes.local  ",
                "profileName": "default",
                "micInputSource": "NON_EXISTENT_MIC",
                "silenceTimeoutSeconds": 999,
                "ttsSpeechRate": 5.0,
                "ttsPitch": 0.1,
                "languageTag": "   ",
                "evenG2NotificationDurationSeconds": 1,
                "evenG2NotificationPackages": [" com.a ", "", "com.b"],
                "evenG2BrightnessLevel": 0,
                "evenG2DisplayHeightLevel": 99,
                "evenG2DisplayDepthLevel": -5,
                "evenG2HeadUpAngle": 180,
                "evenG2CanvasX": 500,
                "evenG2CanvasY": 250,
                "evenG2CanvasWidth": 300,
                "evenG2CanvasHeight": 160,
                "evenG2CanvasPadding": 99,
                "unknownSetting": "ignored"
              }
            }
        """.trimIndent()

        val decoded = SettingsBackupCodec.decode(raw).getOrThrow()
        val s = decoded.settings

        assertEquals("https://hermes.local", s.serverUrl)
        assertEquals("", s.profileName)
        assertEquals(MicInputSource.BUILT_IN, s.micInputSource)
        assertEquals(120, s.silenceTimeoutSeconds)
        assertEquals(2.0f, s.ttsSpeechRate)
        assertEquals(0.5f, s.ttsPitch)
        assertEquals("ja-JP", s.languageTag)
        assertEquals(3, s.evenG2NotificationDurationSeconds)
        assertEquals(setOf("com.a", "com.b"), s.evenG2NotificationPackages)
        assertEquals(1, s.evenG2BrightnessLevel)
        assertEquals(12, s.evenG2DisplayHeightLevel)
        assertEquals(0, s.evenG2DisplayDepthLevel)
        assertEquals(60, s.evenG2HeadUpAngle)
        assertEquals(EvenG2DisplayLayout.CANVAS_WIDTH - 300, s.evenG2CanvasX)
        assertEquals(EvenG2DisplayLayout.CANVAS_HEIGHT - 160, s.evenG2CanvasY)
        assertEquals(EvenG2DisplayLayout.MAX_PADDING, s.evenG2CanvasPadding)
    }

    @Test
    fun `rejects empty malformed foreign or unsupported-version backup JSON`() {
        assertTrue(SettingsBackupCodec.decode("   ").isFailure)
        assertTrue(SettingsBackupCodec.decode("{not-json").isFailure)
        assertTrue(
            SettingsBackupCodec.decode("""{"app":"other-app","schemaVersion":1,"settings":{}}""").isFailure,
        )
        assertTrue(
            SettingsBackupCodec.decode(
                """{"app":"hermes-voice-assistant-mobile","schemaVersion":99,"settings":{}}""",
            ).isFailure,
        )
    }
}
