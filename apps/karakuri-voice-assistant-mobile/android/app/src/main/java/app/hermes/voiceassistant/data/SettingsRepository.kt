package app.hermes.voiceassistant.data

import android.content.Context
import androidx.datastore.core.DataStore
import androidx.datastore.preferences.core.Preferences
import androidx.datastore.preferences.core.booleanPreferencesKey
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.floatPreferencesKey
import androidx.datastore.preferences.core.intPreferencesKey
import androidx.datastore.preferences.core.stringPreferencesKey
import androidx.datastore.preferences.core.stringSetPreferencesKey
import androidx.datastore.preferences.preferencesDataStore
import app.hermes.voiceassistant.accessibility.AndroidToolSwitch
import app.hermes.voiceassistant.earfun.EarFunTapSide
import app.hermes.voiceassistant.eveng2.EvenG2DisplayLayout
import app.hermes.voiceassistant.eveng2.EvenG2HardwareDisplayConfig
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.map

private val Context.settingsDataStore: DataStore<Preferences> by preferencesDataStore(name = "app_settings")

enum class AgentTriggerSlot {
    VOICE_COMMAND,
    EARFUN_LEFT_TAP,
    EARFUN_RIGHT_TAP;

    companion object {
        fun fromNameOrNull(raw: String?): AgentTriggerSlot? =
            entries.firstOrNull { it.name == raw }

        fun fromEarFunSide(side: EarFunTapSide): AgentTriggerSlot = when (side) {
            EarFunTapSide.LEFT -> EARFUN_LEFT_TAP
            EarFunTapSide.RIGHT -> EARFUN_RIGHT_TAP
        }
    }
}

enum class MicInputSource {
    BUILT_IN,
    BLUETOOTH,
    EVEN_G2;

    companion object {
        fun fromNameOrDefault(raw: String?): MicInputSource =
            entries.firstOrNull { it.name == raw } ?: BUILT_IN
    }
}

enum class EarFunTapAction {
    VOICE_CHAT,
    REPLAY_LATEST_BOT_CHAT;

    companion object {
        fun fromNameOrDefault(raw: String?): EarFunTapAction =
            entries.firstOrNull { it.name == raw } ?: VOICE_CHAT
    }
}

data class AgentPreset(
    val enabled: Boolean = true,
    val profileName: String = "",
    val useBotChat: Boolean = true,
    val modelId: String = "",
    val modelProvider: String = "",
    val reasoningEffort: String = "",
)

data class AppSettings(
    val serverUrl: String = DEFAULT_SERVER_URL,
    // Default / VOICE_COMMAND preset
    val profileName: String = "",
    val useBotChat: Boolean = true,
    val modelId: String = "",
    val modelProvider: String = "",
    val reasoningEffort: String = "",
    // Voice / TTS settings
    val micInputSource: MicInputSource = MicInputSource.BUILT_IN,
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
    // Even G2 notification mirroring (G2 display only, no TTS, read-only)
    val evenG2NotificationsEnabled: Boolean = false,
    val evenG2NotificationDurationSeconds: Int = 8,
    val evenG2NotificationPackages: Set<String> = emptySet(),
    // Even G2 hardware display & brightness settings (SID 0x09)
    val evenG2AutoBrightness: Boolean = EvenG2HardwareDisplayConfig.DEFAULT.autoBrightness,
    val evenG2BrightnessLevel: Int = EvenG2HardwareDisplayConfig.DEFAULT_BRIGHTNESS_LEVEL,
    val evenG2DisplayHeightLevel: Int = EvenG2HardwareDisplayConfig.DEFAULT_DISPLAY_HEIGHT_LEVEL,
    val evenG2DisplayDepthLevel: Int = EvenG2HardwareDisplayConfig.DEFAULT_DISPLAY_DEPTH_LEVEL,
    val evenG2HeadUpEnabled: Boolean = EvenG2HardwareDisplayConfig.DEFAULT.headUpEnabled,
    val evenG2HeadUpAngle: Int = EvenG2HardwareDisplayConfig.DEFAULT_HEAD_UP_ANGLE,
    val evenG2SyncHardwareDisplayOnConnect: Boolean = false,
    // Even G2 pixel-level EvenHub text container layout (576x288 canvas)
    val evenG2CanvasX: Int = EvenG2DisplayLayout.DEFAULT.x,
    val evenG2CanvasY: Int = EvenG2DisplayLayout.DEFAULT.y,
    val evenG2CanvasWidth: Int = EvenG2DisplayLayout.CANVAS_WIDTH,
    val evenG2CanvasHeight: Int = EvenG2DisplayLayout.CANVAS_HEIGHT,
    val evenG2CanvasPadding: Int = EvenG2DisplayLayout.DEFAULT.padding,
    // EarFun Clip 2 SPP settings + per-side presets
    val earFunEnabled: Boolean = false,
    val earFunDeviceAddress: String = "",
    val earFunDeviceName: String = "",
    /**
     * Left 1-tap target profile encoding:
     * - "" (EARFUN_TAP_DISABLED): do not launch on left tap
     * - "__main__" (EARFUN_TAP_MAIN_PROFILE): launch main agent (empty profile param)
     * - "<profileName>": launch that specific Hermes profile
     */
    val earFunLeftTapProfile: String = EARFUN_TAP_DISABLED,
    val earFunLeftUseBotChat: Boolean = true,
    val earFunLeftModelId: String = "",
    val earFunLeftModelProvider: String = "",
    val earFunLeftReasoningEffort: String = "",
    /** Right 1-tap target profile encoding (same rules as [earFunLeftTapProfile]). */
    val earFunRightTapProfile: String = EARFUN_TAP_DISABLED,
    val earFunRightUseBotChat: Boolean = true,
    val earFunRightModelId: String = "",
    val earFunRightModelProvider: String = "",
    val earFunRightReasoningEffort: String = "",
    val earFunLeftTapAction: EarFunTapAction = EarFunTapAction.VOICE_CHAT,
    val earFunRightTapAction: EarFunTapAction = EarFunTapAction.VOICE_CHAT,
    val earFunDisableSingleTapMusic: Boolean = false,
    val overlayAtTop: Boolean = false,
    // Companion Bridge (bidirectional Bot Chat notifications & Android tools)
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
    /** Bot が読み、操作してよいアプリ */
    val androidToolPackages: Set<String> = emptySet(),
    /** Bot の動きを、カーソルと軌跡で見せる */
    val androidShowPointer: Boolean = true,
    /** 外した制限。控えには入れない */
    val androidToolSwitches: Set<AndroidToolSwitch> = emptySet(),
) {
    val normalizedServerUrl: String
        get() = normalizeBaseUrl(serverUrl)

    val normalizedCompanionBridgeUrl: String
        get() = normalizeBaseUrl(companionBridgeUrl)

    val effectiveCompanionBridgeUrl: String
        get() = normalizedCompanionBridgeUrl.ifBlank {
            val base = normalizedServerUrl
            if (base.isNotBlank()) "$base/mobile-bridge" else ""
        }

    val hasPairedEvenG2: Boolean
        get() = evenG2LeftAddress.isNotBlank() || evenG2RightAddress.isNotBlank()

    val hasPairedEarFun: Boolean
        get() = earFunDeviceAddress.isNotBlank()

    val hasAnyEarFunTapProfile: Boolean
        get() = earFunLeftTapProfile.isNotBlank() || earFunRightTapProfile.isNotBlank() ||
            earFunLeftTapAction == EarFunTapAction.REPLAY_LATEST_BOT_CHAT ||
            earFunRightTapAction == EarFunTapAction.REPLAY_LATEST_BOT_CHAT

    val needsBluetoothKeepAliveService: Boolean
        get() = (evenG2Enabled && (evenG2KeepAlive || evenG2NotificationsEnabled) && hasPairedEvenG2) ||
            (earFunEnabled && hasPairedEarFun)

    val needsCompanionKeepAlive: Boolean
        get() = companionEnabled && effectiveCompanionBridgeUrl.isNotBlank()

    fun earFunTapActionFor(side: EarFunTapSide): EarFunTapAction = when (side) {
        EarFunTapSide.LEFT -> EarFunTapAction.REPLAY_LATEST_BOT_CHAT
        EarFunTapSide.RIGHT -> EarFunTapAction.VOICE_CHAT
    }

    fun isEarFunSideActive(side: EarFunTapSide): Boolean =
        earFunTapActionFor(side) == EarFunTapAction.REPLAY_LATEST_BOT_CHAT ||
            resolveEarFunTapPreset(side) != null

    val evenG2DisplayLayout: EvenG2DisplayLayout
        get() = EvenG2DisplayLayout(
            x = evenG2CanvasX,
            y = evenG2CanvasY,
            width = evenG2CanvasWidth,
            height = evenG2CanvasHeight,
            padding = evenG2CanvasPadding,
        ).normalized()

    val evenG2HardwareDisplayConfig: EvenG2HardwareDisplayConfig
        get() = EvenG2HardwareDisplayConfig(
            autoBrightness = evenG2AutoBrightness,
            brightnessLevel = evenG2BrightnessLevel,
            displayHeightLevel = evenG2DisplayHeightLevel,
            displayDepthLevel = evenG2DisplayDepthLevel,
            headUpEnabled = evenG2HeadUpEnabled,
            headUpAngle = evenG2HeadUpAngle,
            syncOnConnect = evenG2SyncHardwareDisplayOnConnect,
        ).normalized()

    fun presetFor(slot: AgentTriggerSlot): AgentPreset = when (slot) {
        AgentTriggerSlot.VOICE_COMMAND -> AgentPreset(
            enabled = true,
            profileName = profileName,
            useBotChat = useBotChat,
            modelId = modelId,
            modelProvider = modelProvider,
            reasoningEffort = reasoningEffort,
        )
        AgentTriggerSlot.EARFUN_LEFT_TAP -> AgentPreset(
            enabled = earFunLeftTapProfile.isNotBlank(),
            profileName = decodeTapProfile(earFunLeftTapProfile),
            useBotChat = earFunLeftUseBotChat,
            modelId = earFunLeftModelId,
            modelProvider = earFunLeftModelProvider,
            reasoningEffort = earFunLeftReasoningEffort,
        )
        AgentTriggerSlot.EARFUN_RIGHT_TAP -> AgentPreset(
            enabled = earFunRightTapProfile.isNotBlank(),
            profileName = decodeTapProfile(earFunRightTapProfile),
            useBotChat = earFunRightUseBotChat,
            modelId = earFunRightModelId,
            modelProvider = earFunRightModelProvider,
            reasoningEffort = earFunRightReasoningEffort,
        )
    }

    /**
     * Resolves the full [AgentPreset] for an EarFun Clip 2 single-tap, or null if that side is disabled.
     */
    fun resolveEarFunTapPreset(side: EarFunTapSide): AgentPreset? {
        val preset = presetFor(AgentTriggerSlot.fromEarFunSide(side))
        return if (preset.enabled) preset else null
    }

    /**
     * Resolves only the Hermes profile param for an EarFun Clip 2 single-tap.
     * Returns null if that side is disabled, "" for main agent, or the profile name.
     */
    fun resolveEarFunTapProfile(side: EarFunTapSide): String? =
        resolveEarFunTapPreset(side)?.profileName

    private fun decodeTapProfile(encoded: String): String {
        val trimmed = encoded.trim()
        return when {
            trimmed.isEmpty() || trimmed == EARFUN_TAP_MAIN_PROFILE || trimmed == "default" -> ""
            else -> trimmed
        }
    }

    companion object {
        const val DEFAULT_SERVER_URL = ""
        const val SERVER_URL_PLACEHOLDER = "https://karakuri.example.com"
        const val EARFUN_TAP_DISABLED = ""
        const val EARFUN_TAP_MAIN_PROFILE = "__main__"
        val REASONING_EFFORTS = listOf(
            "",
            "off",
            "minimal",
            "low",
            "medium",
            "high",
            "xhigh",
        )

        fun normalizeBaseUrl(raw: String): String {
            val trimmed = raw.trim().trimEnd('/')
            if (trimmed.isEmpty()) return ""
            return if (trimmed.startsWith("https://") || trimmed.startsWith("http://")) {
                trimmed
            } else {
                "https://$trimmed"
            }
        }
    }
}

class SettingsRepository(private val context: Context) {

    private object Keys {
        val SERVER_URL = stringPreferencesKey("server_url")
        val PROFILE_NAME = stringPreferencesKey("profile_name")
        val USE_BOT_CHAT = booleanPreferencesKey("use_bot_chat")
        val MODEL_ID = stringPreferencesKey("model_id")
        val MODEL_PROVIDER = stringPreferencesKey("model_provider")
        val REASONING_EFFORT = stringPreferencesKey("reasoning_effort")
        val MIC_INPUT_SOURCE = stringPreferencesKey("mic_input_source")
        val SILENCE_TIMEOUT_SEC = intPreferencesKey("silence_timeout_sec")
        val TTS_SPEECH_RATE = floatPreferencesKey("tts_speech_rate")
        val TTS_PITCH = floatPreferencesKey("tts_pitch")
        val LANGUAGE_TAG = stringPreferencesKey("language_tag")
        val EVEN_G2_ENABLED = booleanPreferencesKey("even_g2_enabled")
        val EVEN_G2_KEEP_ALIVE = booleanPreferencesKey("even_g2_keep_alive")
        val EVEN_G2_LEFT_ADDRESS = stringPreferencesKey("even_g2_left_address")
        val EVEN_G2_LEFT_NAME = stringPreferencesKey("even_g2_left_name")
        val EVEN_G2_RIGHT_ADDRESS = stringPreferencesKey("even_g2_right_address")
        val EVEN_G2_RIGHT_NAME = stringPreferencesKey("even_g2_right_name")
        val EVEN_G2_NOTIFICATIONS_ENABLED = booleanPreferencesKey("even_g2_notifications_enabled")
        val EVEN_G2_NOTIFICATION_DURATION_SEC = intPreferencesKey("even_g2_notification_duration_sec")
        val EVEN_G2_NOTIFICATION_PACKAGES = stringSetPreferencesKey("even_g2_notification_packages")
        val EVEN_G2_AUTO_BRIGHTNESS = booleanPreferencesKey("even_g2_auto_brightness")
        val EVEN_G2_BRIGHTNESS_LEVEL = intPreferencesKey("even_g2_brightness_level")
        val EVEN_G2_DISPLAY_HEIGHT_LEVEL = intPreferencesKey("even_g2_display_height_level")
        val EVEN_G2_DISPLAY_DEPTH_LEVEL = intPreferencesKey("even_g2_display_depth_level")
        val EVEN_G2_HEAD_UP_ENABLED = booleanPreferencesKey("even_g2_head_up_enabled")
        val EVEN_G2_HEAD_UP_ANGLE = intPreferencesKey("even_g2_head_up_angle")
        val EVEN_G2_SYNC_HARDWARE_DISPLAY_ON_CONNECT = booleanPreferencesKey("even_g2_sync_hw_display_on_connect")
        val EVEN_G2_CANVAS_X = intPreferencesKey("even_g2_canvas_x")
        val EVEN_G2_CANVAS_Y = intPreferencesKey("even_g2_canvas_y")
        val EVEN_G2_CANVAS_WIDTH = intPreferencesKey("even_g2_canvas_width")
        val EVEN_G2_CANVAS_HEIGHT = intPreferencesKey("even_g2_canvas_height")
        val EVEN_G2_CANVAS_PADDING = intPreferencesKey("even_g2_canvas_padding")
        val EARFUN_ENABLED = booleanPreferencesKey("earfun_enabled")
        val EARFUN_DEVICE_ADDRESS = stringPreferencesKey("earfun_device_address")
        val EARFUN_DEVICE_NAME = stringPreferencesKey("earfun_device_name")
        val EARFUN_LEFT_TAP_PROFILE = stringPreferencesKey("earfun_left_tap_profile")
        val EARFUN_LEFT_USE_BOT_CHAT = booleanPreferencesKey("earfun_left_use_bot_chat")
        val EARFUN_LEFT_MODEL_ID = stringPreferencesKey("earfun_left_model_id")
        val EARFUN_LEFT_MODEL_PROVIDER = stringPreferencesKey("earfun_left_model_provider")
        val EARFUN_LEFT_REASONING_EFFORT = stringPreferencesKey("earfun_left_reasoning_effort")
        val EARFUN_RIGHT_TAP_PROFILE = stringPreferencesKey("earfun_right_tap_profile")
        val EARFUN_RIGHT_USE_BOT_CHAT = booleanPreferencesKey("earfun_right_use_bot_chat")
        val EARFUN_RIGHT_MODEL_ID = stringPreferencesKey("earfun_right_model_id")
        val EARFUN_RIGHT_MODEL_PROVIDER = stringPreferencesKey("earfun_right_model_provider")
        val EARFUN_RIGHT_REASONING_EFFORT = stringPreferencesKey("earfun_right_reasoning_effort")
        val EARFUN_LEFT_TAP_ACTION = stringPreferencesKey("earfun_left_tap_action")
        val EARFUN_RIGHT_TAP_ACTION = stringPreferencesKey("earfun_right_tap_action")
        val EARFUN_DISABLE_SINGLE_TAP_MUSIC = booleanPreferencesKey("earfun_disable_single_tap_music")
        val OVERLAY_AT_TOP = booleanPreferencesKey("overlay_at_top")
        val COMPANION_ENABLED = booleanPreferencesKey("companion_enabled")
        val COMPANION_BRIDGE_URL = stringPreferencesKey("companion_bridge_url")
        val COMPANION_SUBSCRIBED_PROFILE = stringPreferencesKey("companion_subscribed_profile")
        val COMPANION_AUTO_EVEN_G2 = booleanPreferencesKey("companion_auto_even_g2")
        val COMPANION_AUTO_EARPHONE_TTS = booleanPreferencesKey("companion_auto_earphone_tts")
        val COMPANION_SPEAKER_FALLBACK_URGENT = booleanPreferencesKey("companion_speaker_fallback_urgent")
        val COMPANION_MAX_SPOKEN_CHARS = intPreferencesKey("companion_max_spoken_chars")
        val COMPANION_REPLY_WINDOW_SEC = intPreferencesKey("companion_reply_window_sec")
        val COMPANION_TOOLS_ENABLED = booleanPreferencesKey("companion_tools_enabled")
        val COMPANION_ALLOW_TIER2_TOOLS = booleanPreferencesKey("companion_allow_tier2_tools")
        val ANDROID_TOOL_PACKAGES = stringSetPreferencesKey("android_tool_packages")
        val ANDROID_SHOW_POINTER = booleanPreferencesKey("android_show_pointer")
        val ANDROID_TOOL_SWITCHES = stringSetPreferencesKey("android_tool_switches")
    }

    val settingsFlow: Flow<AppSettings> = context.settingsDataStore.data.map { prefs ->
        AppSettings(
            serverUrl = prefs[Keys.SERVER_URL] ?: AppSettings.DEFAULT_SERVER_URL,
            profileName = prefs[Keys.PROFILE_NAME] ?: "",
            useBotChat = prefs[Keys.USE_BOT_CHAT] ?: true,
            modelId = prefs[Keys.MODEL_ID] ?: "",
            modelProvider = prefs[Keys.MODEL_PROVIDER] ?: "",
            reasoningEffort = prefs[Keys.REASONING_EFFORT] ?: "",
            micInputSource = MicInputSource.fromNameOrDefault(prefs[Keys.MIC_INPUT_SOURCE]),
            silenceTimeoutSeconds = (prefs[Keys.SILENCE_TIMEOUT_SEC] ?: 15).coerceIn(5, 120),
            ttsSpeechRate = (prefs[Keys.TTS_SPEECH_RATE] ?: 1.0f).coerceIn(0.5f, 2.0f),
            ttsPitch = (prefs[Keys.TTS_PITCH] ?: 1.0f).coerceIn(0.5f, 2.0f),
            languageTag = prefs[Keys.LANGUAGE_TAG] ?: "ja-JP",
            evenG2Enabled = prefs[Keys.EVEN_G2_ENABLED] ?: true,
            evenG2KeepAlive = prefs[Keys.EVEN_G2_KEEP_ALIVE] ?: true,
            evenG2LeftAddress = prefs[Keys.EVEN_G2_LEFT_ADDRESS] ?: "",
            evenG2LeftName = prefs[Keys.EVEN_G2_LEFT_NAME] ?: "",
            evenG2RightAddress = prefs[Keys.EVEN_G2_RIGHT_ADDRESS] ?: "",
            evenG2RightName = prefs[Keys.EVEN_G2_RIGHT_NAME] ?: "",
            evenG2NotificationsEnabled = prefs[Keys.EVEN_G2_NOTIFICATIONS_ENABLED] ?: false,
            evenG2NotificationDurationSeconds = (prefs[Keys.EVEN_G2_NOTIFICATION_DURATION_SEC] ?: 8).coerceIn(3, 30),
            evenG2NotificationPackages = prefs[Keys.EVEN_G2_NOTIFICATION_PACKAGES] ?: emptySet(),
            evenG2AutoBrightness = prefs[Keys.EVEN_G2_AUTO_BRIGHTNESS]
                ?: EvenG2HardwareDisplayConfig.DEFAULT.autoBrightness,
            evenG2BrightnessLevel = (
                prefs[Keys.EVEN_G2_BRIGHTNESS_LEVEL] ?: EvenG2HardwareDisplayConfig.DEFAULT_BRIGHTNESS_LEVEL
                ).coerceIn(
                    EvenG2HardwareDisplayConfig.MIN_BRIGHTNESS_LEVEL,
                    EvenG2HardwareDisplayConfig.MAX_BRIGHTNESS_LEVEL,
                ),
            evenG2DisplayHeightLevel = (
                prefs[Keys.EVEN_G2_DISPLAY_HEIGHT_LEVEL] ?: EvenG2HardwareDisplayConfig.DEFAULT_DISPLAY_HEIGHT_LEVEL
                ).coerceIn(
                    EvenG2HardwareDisplayConfig.MIN_DISPLAY_HEIGHT_LEVEL,
                    EvenG2HardwareDisplayConfig.MAX_DISPLAY_HEIGHT_LEVEL,
                ),
            evenG2DisplayDepthLevel = (
                prefs[Keys.EVEN_G2_DISPLAY_DEPTH_LEVEL] ?: EvenG2HardwareDisplayConfig.DEFAULT_DISPLAY_DEPTH_LEVEL
                ).coerceIn(
                    EvenG2HardwareDisplayConfig.MIN_DISPLAY_DEPTH_LEVEL,
                    EvenG2HardwareDisplayConfig.MAX_DISPLAY_DEPTH_LEVEL,
                ),
            evenG2HeadUpEnabled = prefs[Keys.EVEN_G2_HEAD_UP_ENABLED]
                ?: EvenG2HardwareDisplayConfig.DEFAULT.headUpEnabled,
            evenG2HeadUpAngle = (
                prefs[Keys.EVEN_G2_HEAD_UP_ANGLE] ?: EvenG2HardwareDisplayConfig.DEFAULT_HEAD_UP_ANGLE
                ).coerceIn(
                    EvenG2HardwareDisplayConfig.MIN_HEAD_UP_ANGLE,
                    EvenG2HardwareDisplayConfig.MAX_HEAD_UP_ANGLE,
                ),
            evenG2SyncHardwareDisplayOnConnect = prefs[Keys.EVEN_G2_SYNC_HARDWARE_DISPLAY_ON_CONNECT] ?: false,
            evenG2CanvasX = prefs[Keys.EVEN_G2_CANVAS_X] ?: EvenG2DisplayLayout.DEFAULT.x,
            evenG2CanvasY = prefs[Keys.EVEN_G2_CANVAS_Y] ?: EvenG2DisplayLayout.DEFAULT.y,
            evenG2CanvasWidth = prefs[Keys.EVEN_G2_CANVAS_WIDTH] ?: EvenG2DisplayLayout.CANVAS_WIDTH,
            evenG2CanvasHeight = prefs[Keys.EVEN_G2_CANVAS_HEIGHT] ?: EvenG2DisplayLayout.CANVAS_HEIGHT,
            evenG2CanvasPadding = prefs[Keys.EVEN_G2_CANVAS_PADDING] ?: EvenG2DisplayLayout.DEFAULT.padding,
            earFunEnabled = prefs[Keys.EARFUN_ENABLED] ?: false,
            earFunDeviceAddress = prefs[Keys.EARFUN_DEVICE_ADDRESS] ?: "",
            earFunDeviceName = prefs[Keys.EARFUN_DEVICE_NAME] ?: "",
            earFunLeftTapProfile = prefs[Keys.EARFUN_LEFT_TAP_PROFILE] ?: AppSettings.EARFUN_TAP_DISABLED,
            earFunLeftUseBotChat = prefs[Keys.EARFUN_LEFT_USE_BOT_CHAT] ?: true,
            earFunLeftModelId = prefs[Keys.EARFUN_LEFT_MODEL_ID] ?: "",
            earFunLeftModelProvider = prefs[Keys.EARFUN_LEFT_MODEL_PROVIDER] ?: "",
            earFunLeftReasoningEffort = prefs[Keys.EARFUN_LEFT_REASONING_EFFORT] ?: "",
            earFunRightTapProfile = prefs[Keys.EARFUN_RIGHT_TAP_PROFILE] ?: AppSettings.EARFUN_TAP_DISABLED,
            earFunRightUseBotChat = prefs[Keys.EARFUN_RIGHT_USE_BOT_CHAT] ?: true,
            earFunRightModelId = prefs[Keys.EARFUN_RIGHT_MODEL_ID] ?: "",
            earFunRightModelProvider = prefs[Keys.EARFUN_RIGHT_MODEL_PROVIDER] ?: "",
            earFunRightReasoningEffort = prefs[Keys.EARFUN_RIGHT_REASONING_EFFORT] ?: "",
            earFunLeftTapAction = EarFunTapAction.fromNameOrDefault(prefs[Keys.EARFUN_LEFT_TAP_ACTION]),
            earFunRightTapAction = EarFunTapAction.fromNameOrDefault(prefs[Keys.EARFUN_RIGHT_TAP_ACTION]),
            earFunDisableSingleTapMusic = prefs[Keys.EARFUN_DISABLE_SINGLE_TAP_MUSIC] ?: false,
            overlayAtTop = prefs[Keys.OVERLAY_AT_TOP] ?: false,
            companionEnabled = prefs[Keys.COMPANION_ENABLED] ?: false,
            companionBridgeUrl = prefs[Keys.COMPANION_BRIDGE_URL] ?: "",
            companionSubscribedProfile = prefs[Keys.COMPANION_SUBSCRIBED_PROFILE] ?: "",
            companionAutoEvenG2 = prefs[Keys.COMPANION_AUTO_EVEN_G2] ?: true,
            companionAutoEarphoneTts = prefs[Keys.COMPANION_AUTO_EARPHONE_TTS] ?: true,
            companionSpeakerFallbackUrgent = prefs[Keys.COMPANION_SPEAKER_FALLBACK_URGENT] ?: false,
            companionMaxSpokenChars = (prefs[Keys.COMPANION_MAX_SPOKEN_CHARS] ?: 150).coerceIn(0, 600),
            companionReplyWindowSeconds = (prefs[Keys.COMPANION_REPLY_WINDOW_SEC] ?: 25).coerceIn(0, 120),
            companionToolsEnabled = prefs[Keys.COMPANION_TOOLS_ENABLED] ?: true,
            companionAllowTier2Tools = prefs[Keys.COMPANION_ALLOW_TIER2_TOOLS] ?: true,
            androidToolPackages = prefs[Keys.ANDROID_TOOL_PACKAGES] ?: emptySet(),
            androidShowPointer = prefs[Keys.ANDROID_SHOW_POINTER] ?: true,
            androidToolSwitches = AndroidToolSwitch.fromKeys(prefs[Keys.ANDROID_TOOL_SWITCHES] ?: emptySet()),
        )
    }

    suspend fun getSettings(): AppSettings = settingsFlow.first()

    suspend fun updateServerUrl(url: String) {
        context.settingsDataStore.edit { it[Keys.SERVER_URL] = url.trim() }
    }

    suspend fun updatePresetEnabled(slot: AgentTriggerSlot, enabled: Boolean) {
        if (slot == AgentTriggerSlot.VOICE_COMMAND) return
        val key = if (slot == AgentTriggerSlot.EARFUN_LEFT_TAP) {
            Keys.EARFUN_LEFT_TAP_PROFILE
        } else {
            Keys.EARFUN_RIGHT_TAP_PROFILE
        }
        context.settingsDataStore.edit { prefs ->
            if (!enabled) {
                prefs[key] = AppSettings.EARFUN_TAP_DISABLED
            } else if (prefs[key].isNullOrBlank()) {
                prefs[key] = AppSettings.EARFUN_TAP_MAIN_PROFILE
            }
        }
    }

    suspend fun updatePresetProfile(slot: AgentTriggerSlot, profileName: String) {
        val clean = if (profileName.trim() == "default") "" else profileName.trim()
        context.settingsDataStore.edit { prefs ->
            when (slot) {
                AgentTriggerSlot.VOICE_COMMAND -> {
                    prefs[Keys.PROFILE_NAME] = clean
                }
                AgentTriggerSlot.EARFUN_LEFT_TAP -> {
                    prefs[Keys.EARFUN_LEFT_TAP_PROFILE] =
                        if (clean.isEmpty()) AppSettings.EARFUN_TAP_MAIN_PROFILE else clean
                }
                AgentTriggerSlot.EARFUN_RIGHT_TAP -> {
                    prefs[Keys.EARFUN_RIGHT_TAP_PROFILE] =
                        if (clean.isEmpty()) AppSettings.EARFUN_TAP_MAIN_PROFILE else clean
                }
            }
        }
    }

    suspend fun updatePresetUseBotChat(slot: AgentTriggerSlot, useBotChat: Boolean) {
        context.settingsDataStore.edit { prefs ->
            when (slot) {
                AgentTriggerSlot.VOICE_COMMAND -> prefs[Keys.USE_BOT_CHAT] = useBotChat
                AgentTriggerSlot.EARFUN_LEFT_TAP -> prefs[Keys.EARFUN_LEFT_USE_BOT_CHAT] = useBotChat
                AgentTriggerSlot.EARFUN_RIGHT_TAP -> prefs[Keys.EARFUN_RIGHT_USE_BOT_CHAT] = useBotChat
            }
        }
    }

    suspend fun updatePresetModel(slot: AgentTriggerSlot, modelId: String, provider: String) {
        context.settingsDataStore.edit { prefs ->
            when (slot) {
                AgentTriggerSlot.VOICE_COMMAND -> {
                    prefs[Keys.MODEL_ID] = modelId.trim()
                    prefs[Keys.MODEL_PROVIDER] = provider.trim()
                }
                AgentTriggerSlot.EARFUN_LEFT_TAP -> {
                    prefs[Keys.EARFUN_LEFT_MODEL_ID] = modelId.trim()
                    prefs[Keys.EARFUN_LEFT_MODEL_PROVIDER] = provider.trim()
                }
                AgentTriggerSlot.EARFUN_RIGHT_TAP -> {
                    prefs[Keys.EARFUN_RIGHT_MODEL_ID] = modelId.trim()
                    prefs[Keys.EARFUN_RIGHT_MODEL_PROVIDER] = provider.trim()
                }
            }
        }
    }

    suspend fun updatePresetReasoningEffort(slot: AgentTriggerSlot, effort: String) {
        context.settingsDataStore.edit { prefs ->
            when (slot) {
                AgentTriggerSlot.VOICE_COMMAND -> prefs[Keys.REASONING_EFFORT] = effort.trim()
                AgentTriggerSlot.EARFUN_LEFT_TAP -> prefs[Keys.EARFUN_LEFT_REASONING_EFFORT] = effort.trim()
                AgentTriggerSlot.EARFUN_RIGHT_TAP -> prefs[Keys.EARFUN_RIGHT_REASONING_EFFORT] = effort.trim()
            }
        }
    }

    suspend fun updateMicInputSource(source: MicInputSource) {
        context.settingsDataStore.edit { it[Keys.MIC_INPUT_SOURCE] = source.name }
    }

    suspend fun updateSilenceTimeoutSeconds(seconds: Int) {
        context.settingsDataStore.edit { it[Keys.SILENCE_TIMEOUT_SEC] = seconds.coerceIn(5, 120) }
    }

    suspend fun updateTtsSpeechRate(rate: Float) {
        context.settingsDataStore.edit { it[Keys.TTS_SPEECH_RATE] = rate.coerceIn(0.5f, 2.0f) }
    }

    suspend fun updateEvenG2Enabled(enabled: Boolean) {
        context.settingsDataStore.edit { it[Keys.EVEN_G2_ENABLED] = enabled }
    }

    suspend fun updateEvenG2KeepAlive(enabled: Boolean) {
        context.settingsDataStore.edit { it[Keys.EVEN_G2_KEEP_ALIVE] = enabled }
    }

    suspend fun updateEvenG2Devices(
        leftAddress: String,
        leftName: String,
        rightAddress: String,
        rightName: String,
    ) {
        context.settingsDataStore.edit {
            it[Keys.EVEN_G2_LEFT_ADDRESS] = leftAddress
            it[Keys.EVEN_G2_LEFT_NAME] = leftName
            it[Keys.EVEN_G2_RIGHT_ADDRESS] = rightAddress
            it[Keys.EVEN_G2_RIGHT_NAME] = rightName
        }
    }

    suspend fun clearEvenG2Devices() {
        updateEvenG2Devices("", "", "", "")
    }

    suspend fun updateEvenG2NotificationsEnabled(enabled: Boolean) {
        context.settingsDataStore.edit { it[Keys.EVEN_G2_NOTIFICATIONS_ENABLED] = enabled }
    }

    suspend fun updateEvenG2NotificationDurationSeconds(seconds: Int) {
        context.settingsDataStore.edit {
            it[Keys.EVEN_G2_NOTIFICATION_DURATION_SEC] = seconds.coerceIn(3, 30)
        }
    }

    suspend fun setEvenG2NotificationPackageEnabled(packageName: String, enabled: Boolean) {
        val clean = packageName.trim()
        if (clean.isEmpty()) return
        context.settingsDataStore.edit { prefs ->
            val current = prefs[Keys.EVEN_G2_NOTIFICATION_PACKAGES] ?: emptySet()
            prefs[Keys.EVEN_G2_NOTIFICATION_PACKAGES] = if (enabled) {
                current + clean
            } else {
                current - clean
            }
        }
    }

    suspend fun clearEvenG2NotificationPackages() {
        context.settingsDataStore.edit {
            it[Keys.EVEN_G2_NOTIFICATION_PACKAGES] = emptySet()
        }
    }

    suspend fun updateEvenG2Brightness(autoBrightness: Boolean, level: Int) {
        val clamped = level.coerceIn(
            EvenG2HardwareDisplayConfig.MIN_BRIGHTNESS_LEVEL,
            EvenG2HardwareDisplayConfig.MAX_BRIGHTNESS_LEVEL,
        )
        context.settingsDataStore.edit {
            it[Keys.EVEN_G2_AUTO_BRIGHTNESS] = autoBrightness
            it[Keys.EVEN_G2_BRIGHTNESS_LEVEL] = clamped
            it[Keys.EVEN_G2_SYNC_HARDWARE_DISPLAY_ON_CONNECT] = true
        }
    }

    suspend fun updateEvenG2DisplayHeightLevel(level: Int) {
        val clamped = level.coerceIn(
            EvenG2HardwareDisplayConfig.MIN_DISPLAY_HEIGHT_LEVEL,
            EvenG2HardwareDisplayConfig.MAX_DISPLAY_HEIGHT_LEVEL,
        )
        context.settingsDataStore.edit {
            it[Keys.EVEN_G2_DISPLAY_HEIGHT_LEVEL] = clamped
            it[Keys.EVEN_G2_SYNC_HARDWARE_DISPLAY_ON_CONNECT] = true
        }
    }

    suspend fun updateEvenG2DisplayDepthLevel(level: Int) {
        val clamped = level.coerceIn(
            EvenG2HardwareDisplayConfig.MIN_DISPLAY_DEPTH_LEVEL,
            EvenG2HardwareDisplayConfig.MAX_DISPLAY_DEPTH_LEVEL,
        )
        context.settingsDataStore.edit {
            it[Keys.EVEN_G2_DISPLAY_DEPTH_LEVEL] = clamped
            it[Keys.EVEN_G2_SYNC_HARDWARE_DISPLAY_ON_CONNECT] = true
        }
    }

    suspend fun updateEvenG2HeadUp(enabled: Boolean, angle: Int) {
        val clamped = angle.coerceIn(
            EvenG2HardwareDisplayConfig.MIN_HEAD_UP_ANGLE,
            EvenG2HardwareDisplayConfig.MAX_HEAD_UP_ANGLE,
        )
        context.settingsDataStore.edit {
            it[Keys.EVEN_G2_HEAD_UP_ENABLED] = enabled
            it[Keys.EVEN_G2_HEAD_UP_ANGLE] = clamped
            it[Keys.EVEN_G2_SYNC_HARDWARE_DISPLAY_ON_CONNECT] = true
        }
    }

    suspend fun updateEvenG2SyncHardwareDisplayOnConnect(enabled: Boolean) {
        context.settingsDataStore.edit {
            it[Keys.EVEN_G2_SYNC_HARDWARE_DISPLAY_ON_CONNECT] = enabled
        }
    }

    suspend fun updateEvenG2DisplayLayout(layout: EvenG2DisplayLayout) {
        val norm = layout.normalized()
        context.settingsDataStore.edit {
            it[Keys.EVEN_G2_CANVAS_X] = norm.x
            it[Keys.EVEN_G2_CANVAS_Y] = norm.y
            it[Keys.EVEN_G2_CANVAS_WIDTH] = norm.width
            it[Keys.EVEN_G2_CANVAS_HEIGHT] = norm.height
            it[Keys.EVEN_G2_CANVAS_PADDING] = norm.padding
        }
    }

    suspend fun resetEvenG2DisplaySettings() {
        val hw = EvenG2HardwareDisplayConfig.DEFAULT
        val layout = EvenG2DisplayLayout.DEFAULT
        context.settingsDataStore.edit {
            it[Keys.EVEN_G2_AUTO_BRIGHTNESS] = hw.autoBrightness
            it[Keys.EVEN_G2_BRIGHTNESS_LEVEL] = hw.brightnessLevel
            it[Keys.EVEN_G2_DISPLAY_HEIGHT_LEVEL] = hw.displayHeightLevel
            it[Keys.EVEN_G2_DISPLAY_DEPTH_LEVEL] = hw.displayDepthLevel
            it[Keys.EVEN_G2_HEAD_UP_ENABLED] = hw.headUpEnabled
            it[Keys.EVEN_G2_HEAD_UP_ANGLE] = hw.headUpAngle
            it[Keys.EVEN_G2_CANVAS_X] = layout.x
            it[Keys.EVEN_G2_CANVAS_Y] = layout.y
            it[Keys.EVEN_G2_CANVAS_WIDTH] = layout.width
            it[Keys.EVEN_G2_CANVAS_HEIGHT] = layout.height
            it[Keys.EVEN_G2_CANVAS_PADDING] = layout.padding
        }
    }

    suspend fun updateEarFunEnabled(enabled: Boolean) {
        context.settingsDataStore.edit { it[Keys.EARFUN_ENABLED] = enabled }
    }

    suspend fun updateEarFunDevice(address: String, name: String) {
        context.settingsDataStore.edit {
            it[Keys.EARFUN_DEVICE_ADDRESS] = address.trim()
            it[Keys.EARFUN_DEVICE_NAME] = name.trim()
        }
    }

    suspend fun clearEarFunDevice() {
        updateEarFunDevice("", "")
    }

    suspend fun updateEarFunDisableSingleTapMusic(disable: Boolean) {
        context.settingsDataStore.edit { it[Keys.EARFUN_DISABLE_SINGLE_TAP_MUSIC] = disable }
    }

    suspend fun updateEarFunTapAction(side: EarFunTapSide, action: EarFunTapAction) {
        context.settingsDataStore.edit { prefs ->
            when (side) {
                EarFunTapSide.LEFT -> prefs[Keys.EARFUN_LEFT_TAP_ACTION] = action.name
                EarFunTapSide.RIGHT -> prefs[Keys.EARFUN_RIGHT_TAP_ACTION] = action.name
            }
        }
    }

    suspend fun updateOverlayAtTop(atTop: Boolean) {
        context.settingsDataStore.edit { it[Keys.OVERLAY_AT_TOP] = atTop }
    }

    suspend fun updateCompanionEnabled(enabled: Boolean) {
        context.settingsDataStore.edit { it[Keys.COMPANION_ENABLED] = enabled }
    }

    suspend fun updateCompanionBridgeUrl(url: String) {
        context.settingsDataStore.edit { it[Keys.COMPANION_BRIDGE_URL] = url.trim() }
    }

    suspend fun updateCompanionSubscribedProfile(profile: String) {
        val clean = if (profile.trim() == "default") "" else profile.trim()
        context.settingsDataStore.edit { it[Keys.COMPANION_SUBSCRIBED_PROFILE] = clean }
    }

    suspend fun updateCompanionAutoEvenG2(enabled: Boolean) {
        context.settingsDataStore.edit { it[Keys.COMPANION_AUTO_EVEN_G2] = enabled }
    }

    suspend fun updateCompanionAutoEarphoneTts(enabled: Boolean) {
        context.settingsDataStore.edit { it[Keys.COMPANION_AUTO_EARPHONE_TTS] = enabled }
    }

    suspend fun updateCompanionSpeakerFallbackUrgent(enabled: Boolean) {
        context.settingsDataStore.edit { it[Keys.COMPANION_SPEAKER_FALLBACK_URGENT] = enabled }
    }

    suspend fun updateCompanionMaxSpokenChars(maxChars: Int) {
        context.settingsDataStore.edit { it[Keys.COMPANION_MAX_SPOKEN_CHARS] = maxChars.coerceIn(0, 600) }
    }

    suspend fun updateCompanionReplyWindowSeconds(seconds: Int) {
        context.settingsDataStore.edit { it[Keys.COMPANION_REPLY_WINDOW_SEC] = seconds.coerceIn(0, 120) }
    }

    suspend fun updateCompanionToolsEnabled(enabled: Boolean) {
        context.settingsDataStore.edit { it[Keys.COMPANION_TOOLS_ENABLED] = enabled }
    }

    suspend fun updateCompanionAllowTier2Tools(enabled: Boolean) {
        context.settingsDataStore.edit { it[Keys.COMPANION_ALLOW_TIER2_TOOLS] = enabled }
    }

    suspend fun setAndroidToolPackageEnabled(packageName: String, enabled: Boolean) {
        context.settingsDataStore.edit { prefs ->
            val current = prefs[Keys.ANDROID_TOOL_PACKAGES] ?: emptySet()
            prefs[Keys.ANDROID_TOOL_PACKAGES] = if (enabled) current + packageName else current - packageName
        }
    }

    suspend fun clearAndroidToolPackages() {
        context.settingsDataStore.edit { it[Keys.ANDROID_TOOL_PACKAGES] = emptySet() }
    }

    suspend fun updateAndroidShowPointer(enabled: Boolean) {
        context.settingsDataStore.edit { it[Keys.ANDROID_SHOW_POINTER] = enabled }
    }

    suspend fun setAndroidToolSwitches(switches: Set<AndroidToolSwitch>, enabled: Boolean) {
        val keys = switches.map { it.key }.toSet()
        context.settingsDataStore.edit { prefs ->
            val current = prefs[Keys.ANDROID_TOOL_SWITCHES] ?: emptySet()
            prefs[Keys.ANDROID_TOOL_SWITCHES] = if (enabled) current + keys else current - keys
        }
    }

    /**
     * Atomically replaces all persisted application settings from a decoded backup.
     */
    suspend fun replaceAllSettings(settings: AppSettings) {
        val normLayout = settings.evenG2DisplayLayout
        val normHw = settings.evenG2HardwareDisplayConfig
        context.settingsDataStore.edit { prefs ->
            prefs[Keys.SERVER_URL] = settings.serverUrl.trim()
            prefs[Keys.PROFILE_NAME] = if (settings.profileName.trim() == "default") "" else settings.profileName.trim()
            prefs[Keys.USE_BOT_CHAT] = settings.useBotChat
            prefs[Keys.MODEL_ID] = settings.modelId.trim()
            prefs[Keys.MODEL_PROVIDER] = settings.modelProvider.trim()
            prefs[Keys.REASONING_EFFORT] = settings.reasoningEffort.trim()
            prefs[Keys.MIC_INPUT_SOURCE] = settings.micInputSource.name
            prefs[Keys.SILENCE_TIMEOUT_SEC] = settings.silenceTimeoutSeconds.coerceIn(5, 120)
            prefs[Keys.TTS_SPEECH_RATE] = settings.ttsSpeechRate.coerceIn(0.5f, 2.0f)
            prefs[Keys.TTS_PITCH] = settings.ttsPitch.coerceIn(0.5f, 2.0f)
            prefs[Keys.LANGUAGE_TAG] = settings.languageTag.trim().ifBlank { "ja-JP" }
            prefs[Keys.EVEN_G2_ENABLED] = settings.evenG2Enabled
            prefs[Keys.EVEN_G2_KEEP_ALIVE] = settings.evenG2KeepAlive
            prefs[Keys.EVEN_G2_LEFT_ADDRESS] = settings.evenG2LeftAddress.trim()
            prefs[Keys.EVEN_G2_LEFT_NAME] = settings.evenG2LeftName.trim()
            prefs[Keys.EVEN_G2_RIGHT_ADDRESS] = settings.evenG2RightAddress.trim()
            prefs[Keys.EVEN_G2_RIGHT_NAME] = settings.evenG2RightName.trim()
            prefs[Keys.EVEN_G2_NOTIFICATIONS_ENABLED] = settings.evenG2NotificationsEnabled
            prefs[Keys.EVEN_G2_NOTIFICATION_DURATION_SEC] = settings.evenG2NotificationDurationSeconds.coerceIn(3, 30)
            prefs[Keys.EVEN_G2_NOTIFICATION_PACKAGES] = settings.evenG2NotificationPackages
                .map { it.trim() }
                .filter { it.isNotEmpty() }
                .toSet()
            prefs[Keys.EVEN_G2_AUTO_BRIGHTNESS] = normHw.autoBrightness
            prefs[Keys.EVEN_G2_BRIGHTNESS_LEVEL] = normHw.brightnessLevel
            prefs[Keys.EVEN_G2_DISPLAY_HEIGHT_LEVEL] = normHw.displayHeightLevel
            prefs[Keys.EVEN_G2_DISPLAY_DEPTH_LEVEL] = normHw.displayDepthLevel
            prefs[Keys.EVEN_G2_HEAD_UP_ENABLED] = normHw.headUpEnabled
            prefs[Keys.EVEN_G2_HEAD_UP_ANGLE] = normHw.headUpAngle
            prefs[Keys.EVEN_G2_SYNC_HARDWARE_DISPLAY_ON_CONNECT] = normHw.syncOnConnect
            prefs[Keys.EVEN_G2_CANVAS_X] = normLayout.x
            prefs[Keys.EVEN_G2_CANVAS_Y] = normLayout.y
            prefs[Keys.EVEN_G2_CANVAS_WIDTH] = normLayout.width
            prefs[Keys.EVEN_G2_CANVAS_HEIGHT] = normLayout.height
            prefs[Keys.EVEN_G2_CANVAS_PADDING] = normLayout.padding
            prefs[Keys.EARFUN_ENABLED] = settings.earFunEnabled
            prefs[Keys.EARFUN_DEVICE_ADDRESS] = settings.earFunDeviceAddress.trim()
            prefs[Keys.EARFUN_DEVICE_NAME] = settings.earFunDeviceName.trim()
            prefs[Keys.EARFUN_LEFT_TAP_PROFILE] = settings.earFunLeftTapProfile.trim()
            prefs[Keys.EARFUN_LEFT_USE_BOT_CHAT] = settings.earFunLeftUseBotChat
            prefs[Keys.EARFUN_LEFT_MODEL_ID] = settings.earFunLeftModelId.trim()
            prefs[Keys.EARFUN_LEFT_MODEL_PROVIDER] = settings.earFunLeftModelProvider.trim()
            prefs[Keys.EARFUN_LEFT_REASONING_EFFORT] = settings.earFunLeftReasoningEffort.trim()
            prefs[Keys.EARFUN_RIGHT_TAP_PROFILE] = settings.earFunRightTapProfile.trim()
            prefs[Keys.EARFUN_RIGHT_USE_BOT_CHAT] = settings.earFunRightUseBotChat
            prefs[Keys.EARFUN_RIGHT_MODEL_ID] = settings.earFunRightModelId.trim()
            prefs[Keys.EARFUN_RIGHT_MODEL_PROVIDER] = settings.earFunRightModelProvider.trim()
            prefs[Keys.EARFUN_RIGHT_REASONING_EFFORT] = settings.earFunRightReasoningEffort.trim()
            prefs[Keys.EARFUN_LEFT_TAP_ACTION] = settings.earFunLeftTapAction.name
            prefs[Keys.EARFUN_RIGHT_TAP_ACTION] = settings.earFunRightTapAction.name
            prefs[Keys.EARFUN_DISABLE_SINGLE_TAP_MUSIC] = settings.earFunDisableSingleTapMusic
            prefs[Keys.OVERLAY_AT_TOP] = settings.overlayAtTop
            prefs[Keys.COMPANION_ENABLED] = settings.companionEnabled
            prefs[Keys.COMPANION_BRIDGE_URL] = settings.companionBridgeUrl.trim()
            prefs[Keys.COMPANION_SUBSCRIBED_PROFILE] =
                if (settings.companionSubscribedProfile.trim() == "default") "" else settings.companionSubscribedProfile.trim()
            prefs[Keys.COMPANION_AUTO_EVEN_G2] = settings.companionAutoEvenG2
            prefs[Keys.COMPANION_AUTO_EARPHONE_TTS] = settings.companionAutoEarphoneTts
            prefs[Keys.COMPANION_SPEAKER_FALLBACK_URGENT] = settings.companionSpeakerFallbackUrgent
            prefs[Keys.COMPANION_MAX_SPOKEN_CHARS] = settings.companionMaxSpokenChars.coerceIn(0, 600)
            prefs[Keys.COMPANION_REPLY_WINDOW_SEC] = settings.companionReplyWindowSeconds.coerceIn(0, 120)
            prefs[Keys.COMPANION_TOOLS_ENABLED] = settings.companionToolsEnabled
            prefs[Keys.COMPANION_ALLOW_TIER2_TOOLS] = settings.companionAllowTier2Tools
            prefs[Keys.ANDROID_TOOL_PACKAGES] = settings.androidToolPackages
            prefs[Keys.ANDROID_SHOW_POINTER] = settings.androidShowPointer
            prefs[Keys.ANDROID_TOOL_SWITCHES] = settings.androidToolSwitches.map { it.key }.toSet()
        }
    }
}
