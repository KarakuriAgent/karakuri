package app.hermes.voiceassistant.data

import app.hermes.voiceassistant.eveng2.EvenG2DisplayLayout
import app.hermes.voiceassistant.eveng2.EvenG2HardwareDisplayConfig
import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json

@Serializable
data class AppSettingsBackupPayload(
    val serverUrl: String = AppSettings.DEFAULT_SERVER_URL,
    // Default / VOICE_COMMAND preset
    val profileName: String = "",
    val useBotChat: Boolean = true,
    val modelId: String = "",
    val modelProvider: String = "",
    val reasoningEffort: String = "",
    // Voice / TTS settings
    val micInputSource: String = MicInputSource.BUILT_IN.name,
    val silenceTimeoutSeconds: Int = 15,
    val ttsSpeechRate: Float = 1.0f,
    val ttsPitch: Float = 1.0f,
    val languageTag: String = "ja-JP",
    // Even G2 BLE settings
    val evenG2Enabled: Boolean = true,
    val evenG2KeepAlive: Boolean = true,
    val evenG2LeftAddress: String = "",
    val evenG2LeftName: String = "",
    val evenG2RightAddress: String = "",
    val evenG2RightName: String = "",
    // Even G2 notification mirroring
    val evenG2NotificationsEnabled: Boolean = false,
    val evenG2NotificationDurationSeconds: Int = 8,
    val evenG2NotificationPackages: List<String> = emptyList(),
    // Even G2 hardware display & brightness settings
    val evenG2AutoBrightness: Boolean = EvenG2HardwareDisplayConfig.DEFAULT.autoBrightness,
    val evenG2BrightnessLevel: Int = EvenG2HardwareDisplayConfig.DEFAULT_BRIGHTNESS_LEVEL,
    val evenG2DisplayHeightLevel: Int = EvenG2HardwareDisplayConfig.DEFAULT_DISPLAY_HEIGHT_LEVEL,
    val evenG2DisplayDepthLevel: Int = EvenG2HardwareDisplayConfig.DEFAULT_DISPLAY_DEPTH_LEVEL,
    val evenG2HeadUpEnabled: Boolean = EvenG2HardwareDisplayConfig.DEFAULT.headUpEnabled,
    val evenG2HeadUpAngle: Int = EvenG2HardwareDisplayConfig.DEFAULT_HEAD_UP_ANGLE,
    val evenG2SyncHardwareDisplayOnConnect: Boolean = false,
    // Even G2 pixel-level EvenHub canvas layout
    val evenG2CanvasX: Int = EvenG2DisplayLayout.DEFAULT.x,
    val evenG2CanvasY: Int = EvenG2DisplayLayout.DEFAULT.y,
    val evenG2CanvasWidth: Int = EvenG2DisplayLayout.CANVAS_WIDTH,
    val evenG2CanvasHeight: Int = EvenG2DisplayLayout.CANVAS_HEIGHT,
    val evenG2CanvasPadding: Int = EvenG2DisplayLayout.DEFAULT.padding,
    // EarFun Clip 2 SPP settings + per-side presets
    val earFunEnabled: Boolean = false,
    val earFunDeviceAddress: String = "",
    val earFunDeviceName: String = "",
    val earFunLeftTapProfile: String = AppSettings.EARFUN_TAP_DISABLED,
    val earFunLeftUseBotChat: Boolean = true,
    val earFunLeftModelId: String = "",
    val earFunLeftModelProvider: String = "",
    val earFunLeftReasoningEffort: String = "",
    val earFunRightTapProfile: String = AppSettings.EARFUN_TAP_DISABLED,
    val earFunRightUseBotChat: Boolean = true,
    val earFunRightModelId: String = "",
    val earFunRightModelProvider: String = "",
    val earFunRightReasoningEffort: String = "",
    val earFunLeftTapAction: String = EarFunTapAction.VOICE_CHAT.name,
    val earFunRightTapAction: String = EarFunTapAction.VOICE_CHAT.name,
    val earFunDisableSingleTapMusic: Boolean = false,
    val overlayAtTop: Boolean = false,
    val companionEnabled: Boolean = false,
    val companionBridgeUrl: String = "",
    val companionSubscribedProfile: String = "",
    val companionAutoEvenG2: Boolean = true,
    val companionAutoEarphoneTts: Boolean = true,
    val companionSpeakerFallbackUrgent: Boolean = false,
    val companionMaxSpokenChars: Int = 150,
    val companionReplyWindowSeconds: Int = 25,
    val companionToolsEnabled: Boolean = true,
    val companionAllowTier2Tools: Boolean = true,
    val androidToolPackages: List<String> = emptyList(),
    val androidShowPointer: Boolean = true,
) {
    fun toAppSettings(): AppSettings {
        val normLayout = EvenG2DisplayLayout(
            x = evenG2CanvasX,
            y = evenG2CanvasY,
            width = evenG2CanvasWidth,
            height = evenG2CanvasHeight,
            padding = evenG2CanvasPadding,
        ).normalized()

        return AppSettings(
            serverUrl = serverUrl.trim(),
            profileName = if (profileName.trim() == "default") "" else profileName.trim(),
            useBotChat = useBotChat,
            modelId = modelId.trim(),
            modelProvider = modelProvider.trim(),
            reasoningEffort = reasoningEffort.trim(),
            micInputSource = MicInputSource.fromNameOrDefault(micInputSource),
            silenceTimeoutSeconds = silenceTimeoutSeconds.coerceIn(5, 120),
            ttsSpeechRate = ttsSpeechRate.coerceIn(0.5f, 2.0f),
            ttsPitch = ttsPitch.coerceIn(0.5f, 2.0f),
            languageTag = languageTag.trim().ifBlank { "ja-JP" },
            evenG2Enabled = evenG2Enabled,
            evenG2KeepAlive = evenG2KeepAlive,
            evenG2LeftAddress = evenG2LeftAddress.trim(),
            evenG2LeftName = evenG2LeftName.trim(),
            evenG2RightAddress = evenG2RightAddress.trim(),
            evenG2RightName = evenG2RightName.trim(),
            evenG2NotificationsEnabled = evenG2NotificationsEnabled,
            evenG2NotificationDurationSeconds = evenG2NotificationDurationSeconds.coerceIn(3, 30),
            evenG2NotificationPackages = evenG2NotificationPackages
                .map { it.trim() }
                .filter { it.isNotEmpty() }
                .toSet(),
            evenG2AutoBrightness = evenG2AutoBrightness,
            evenG2BrightnessLevel = evenG2BrightnessLevel.coerceIn(
                EvenG2HardwareDisplayConfig.MIN_BRIGHTNESS_LEVEL,
                EvenG2HardwareDisplayConfig.MAX_BRIGHTNESS_LEVEL,
            ),
            evenG2DisplayHeightLevel = evenG2DisplayHeightLevel.coerceIn(
                EvenG2HardwareDisplayConfig.MIN_DISPLAY_HEIGHT_LEVEL,
                EvenG2HardwareDisplayConfig.MAX_DISPLAY_HEIGHT_LEVEL,
            ),
            evenG2DisplayDepthLevel = evenG2DisplayDepthLevel.coerceIn(
                EvenG2HardwareDisplayConfig.MIN_DISPLAY_DEPTH_LEVEL,
                EvenG2HardwareDisplayConfig.MAX_DISPLAY_DEPTH_LEVEL,
            ),
            evenG2HeadUpEnabled = evenG2HeadUpEnabled,
            evenG2HeadUpAngle = evenG2HeadUpAngle.coerceIn(
                EvenG2HardwareDisplayConfig.MIN_HEAD_UP_ANGLE,
                EvenG2HardwareDisplayConfig.MAX_HEAD_UP_ANGLE,
            ),
            evenG2SyncHardwareDisplayOnConnect = evenG2SyncHardwareDisplayOnConnect,
            evenG2CanvasX = normLayout.x,
            evenG2CanvasY = normLayout.y,
            evenG2CanvasWidth = normLayout.width,
            evenG2CanvasHeight = normLayout.height,
            evenG2CanvasPadding = normLayout.padding,
            earFunEnabled = earFunEnabled,
            earFunDeviceAddress = earFunDeviceAddress.trim(),
            earFunDeviceName = earFunDeviceName.trim(),
            earFunLeftTapProfile = earFunLeftTapProfile.trim(),
            earFunLeftUseBotChat = earFunLeftUseBotChat,
            earFunLeftModelId = earFunLeftModelId.trim(),
            earFunLeftModelProvider = earFunLeftModelProvider.trim(),
            earFunLeftReasoningEffort = earFunLeftReasoningEffort.trim(),
            earFunRightTapProfile = earFunRightTapProfile.trim(),
            earFunRightUseBotChat = earFunRightUseBotChat,
            earFunRightModelId = earFunRightModelId.trim(),
            earFunRightModelProvider = earFunRightModelProvider.trim(),
            earFunRightReasoningEffort = earFunRightReasoningEffort.trim(),
            earFunLeftTapAction = EarFunTapAction.fromNameOrDefault(earFunLeftTapAction),
            earFunRightTapAction = EarFunTapAction.fromNameOrDefault(earFunRightTapAction),
            earFunDisableSingleTapMusic = earFunDisableSingleTapMusic,
            overlayAtTop = overlayAtTop,
            companionEnabled = companionEnabled,
            companionBridgeUrl = companionBridgeUrl.trim(),
            companionSubscribedProfile = if (companionSubscribedProfile.trim() == "default") "" else companionSubscribedProfile.trim(),
            companionAutoEvenG2 = companionAutoEvenG2,
            companionAutoEarphoneTts = companionAutoEarphoneTts,
            companionSpeakerFallbackUrgent = companionSpeakerFallbackUrgent,
            companionMaxSpokenChars = companionMaxSpokenChars.coerceIn(0, 600),
            companionReplyWindowSeconds = companionReplyWindowSeconds.coerceIn(0, 120),
            companionToolsEnabled = companionToolsEnabled,
            companionAllowTier2Tools = companionAllowTier2Tools,
            androidToolPackages = androidToolPackages
                .map { it.trim() }
                .filter { it.isNotEmpty() }
                .toSet(),
            androidShowPointer = androidShowPointer,
        )
    }

    companion object {
        fun fromAppSettings(settings: AppSettings): AppSettingsBackupPayload {
            val normLayout = settings.evenG2DisplayLayout
            val normHw = settings.evenG2HardwareDisplayConfig
            return AppSettingsBackupPayload(
                serverUrl = settings.serverUrl,
                profileName = settings.profileName,
                useBotChat = settings.useBotChat,
                modelId = settings.modelId,
                modelProvider = settings.modelProvider,
                reasoningEffort = settings.reasoningEffort,
                micInputSource = settings.micInputSource.name,
                silenceTimeoutSeconds = settings.silenceTimeoutSeconds,
                ttsSpeechRate = settings.ttsSpeechRate,
                ttsPitch = settings.ttsPitch,
                languageTag = settings.languageTag,
                evenG2Enabled = settings.evenG2Enabled,
                evenG2KeepAlive = settings.evenG2KeepAlive,
                evenG2LeftAddress = settings.evenG2LeftAddress,
                evenG2LeftName = settings.evenG2LeftName,
                evenG2RightAddress = settings.evenG2RightAddress,
                evenG2RightName = settings.evenG2RightName,
                evenG2NotificationsEnabled = settings.evenG2NotificationsEnabled,
                evenG2NotificationDurationSeconds = settings.evenG2NotificationDurationSeconds,
                evenG2NotificationPackages = settings.evenG2NotificationPackages.sorted(),
                evenG2AutoBrightness = normHw.autoBrightness,
                evenG2BrightnessLevel = normHw.brightnessLevel,
                evenG2DisplayHeightLevel = normHw.displayHeightLevel,
                evenG2DisplayDepthLevel = normHw.displayDepthLevel,
                evenG2HeadUpEnabled = normHw.headUpEnabled,
                evenG2HeadUpAngle = normHw.headUpAngle,
                evenG2SyncHardwareDisplayOnConnect = normHw.syncOnConnect,
                evenG2CanvasX = normLayout.x,
                evenG2CanvasY = normLayout.y,
                evenG2CanvasWidth = normLayout.width,
                evenG2CanvasHeight = normLayout.height,
                evenG2CanvasPadding = normLayout.padding,
                earFunEnabled = settings.earFunEnabled,
                earFunDeviceAddress = settings.earFunDeviceAddress,
                earFunDeviceName = settings.earFunDeviceName,
                earFunLeftTapProfile = settings.earFunLeftTapProfile,
                earFunLeftUseBotChat = settings.earFunLeftUseBotChat,
                earFunLeftModelId = settings.earFunLeftModelId,
                earFunLeftModelProvider = settings.earFunLeftModelProvider,
                earFunLeftReasoningEffort = settings.earFunLeftReasoningEffort,
                earFunRightTapProfile = settings.earFunRightTapProfile,
                earFunRightUseBotChat = settings.earFunRightUseBotChat,
                earFunRightModelId = settings.earFunRightModelId,
                earFunRightModelProvider = settings.earFunRightModelProvider,
                earFunRightReasoningEffort = settings.earFunRightReasoningEffort,
                earFunLeftTapAction = settings.earFunLeftTapAction.name,
                earFunRightTapAction = settings.earFunRightTapAction.name,
                earFunDisableSingleTapMusic = settings.earFunDisableSingleTapMusic,
                overlayAtTop = settings.overlayAtTop,
                companionEnabled = settings.companionEnabled,
                companionBridgeUrl = settings.companionBridgeUrl,
                companionSubscribedProfile = settings.companionSubscribedProfile,
                companionAutoEvenG2 = settings.companionAutoEvenG2,
                companionAutoEarphoneTts = settings.companionAutoEarphoneTts,
                companionSpeakerFallbackUrgent = settings.companionSpeakerFallbackUrgent,
                companionMaxSpokenChars = settings.companionMaxSpokenChars,
                companionReplyWindowSeconds = settings.companionReplyWindowSeconds,
                companionToolsEnabled = settings.companionToolsEnabled,
                companionAllowTier2Tools = settings.companionAllowTier2Tools,
                androidToolPackages = settings.androidToolPackages.sorted(),
                androidShowPointer = settings.androidShowPointer,
            )
        }
    }
}

@Serializable
data class SettingsBackupDocument(
    val app: String = SettingsBackupCodec.APP_IDENTIFIER,
    val schemaVersion: Int = SettingsBackupCodec.CURRENT_SCHEMA_VERSION,
    val exportedAtEpochMs: Long = 0L,
    val settings: AppSettingsBackupPayload = AppSettingsBackupPayload(),
    val authState: StoredAuthState? = null,
)

data class DecodedSettingsBackup(
    val schemaVersion: Int,
    val exportedAtEpochMs: Long,
    val settings: AppSettings,
    val authState: StoredAuthState?,
) {
    val includesAuthCredentials: Boolean
        get() = authState != null
}

object SettingsBackupCodec {

    const val APP_IDENTIFIER = "karakuri-voice-assistant-mobile"
    private val LEGACY_APP_IDENTIFIERS = setOf(APP_IDENTIFIER, "hermes-voice-assistant-mobile")
    const val CURRENT_SCHEMA_VERSION = 1

    private val json = Json {
        ignoreUnknownKeys = true
        encodeDefaults = true
        prettyPrint = true
    }

    fun encode(
        settings: AppSettings,
        authState: StoredAuthState? = null,
        exportedAtEpochMs: Long = System.currentTimeMillis(),
    ): String {
        val doc = SettingsBackupDocument(
            app = APP_IDENTIFIER,
            schemaVersion = CURRENT_SCHEMA_VERSION,
            exportedAtEpochMs = exportedAtEpochMs,
            settings = AppSettingsBackupPayload.fromAppSettings(settings),
            authState = authState,
        )
        return json.encodeToString(doc)
    }

    fun decode(rawJson: String): Result<DecodedSettingsBackup> {
        val trimmed = rawJson.trim()
        if (trimmed.isEmpty()) {
            return Result.failure(IllegalArgumentException("バックアップデータが空です"))
        }
        return runCatching {
            val doc = json.decodeFromString<SettingsBackupDocument>(trimmed)
            require(doc.app in LEGACY_APP_IDENTIFIERS) {
                "Karakuri Voice の設定バックアップではありません (${doc.app.ifBlank { "不明" }})"
            }
            require(doc.schemaVersion in 1..CURRENT_SCHEMA_VERSION) {
                "未対応のバックアップ形式バージョンです (v${doc.schemaVersion})"
            }
            DecodedSettingsBackup(
                schemaVersion = doc.schemaVersion,
                exportedAtEpochMs = doc.exportedAtEpochMs,
                settings = doc.settings.toAppSettings(),
                authState = doc.authState,
            )
        }
    }
}
