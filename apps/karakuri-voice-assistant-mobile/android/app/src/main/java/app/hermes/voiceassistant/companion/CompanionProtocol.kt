package app.hermes.voiceassistant.companion

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.longOrNull
import kotlinx.serialization.json.put
import java.net.URLEncoder

sealed interface CompanionConnectionState {
    data object Disconnected : CompanionConnectionState
    data object Connecting : CompanionConnectionState
    data class Connected(
        val deviceId: String,
        val registeredToolCount: Int,
    ) : CompanionConnectionState
    data class Error(val message: String) : CompanionConnectionState
}

data class CompanionDeviceState(
    val evenG2Connected: Boolean = false,
    val earphoneConnected: Boolean = false,
    val screenUnlocked: Boolean = false,
    val inCall: Boolean = false,
    val voiceModeActive: Boolean = false,
    val activeVoiceProfile: String = "",
    val activeVoiceSessionId: String = "",
) {
    fun toJson(): JsonObject = buildJsonObject {
        put("even_g2_connected", evenG2Connected)
        put("earphone_connected", earphoneConnected)
        put("screen_unlocked", screenUnlocked)
        put("in_call", inCall)
        put("voice_mode_active", voiceModeActive)
        put("active_voice_profile", activeVoiceProfile)
        put("active_voice_session_id", activeVoiceSessionId)
    }
}

data class CompanionToolSchema(
    val name: String,
    val description: String,
    val inputSchema: JsonObject,
    val riskLevel: String = "read_only",
) {
    fun toJson(): JsonObject = buildJsonObject {
        put("name", name)
        put("description", description)
        put("inputSchema", inputSchema)
        put("risk_level", riskLevel)
    }
}

@Serializable
data class CompanionNotification(
    val eventId: Long = 0L,
    val profile: String = "",
    val profileLabel: String = "メイン",
    val sessionId: String = "",
    val source: String = "bot_chat",
    val title: String = "Karakuri",
    val body: String = "",
    val spokenText: String = "",
    val truncated: Boolean = false,
    val priority: String = "normal",
    val channels: List<String> = listOf("android_notification", "even_g2", "earphone_tts"),
    val replyWindowSec: Int = 25,
    val expectReply: Boolean = false,
    val createdAtMs: Long = 0L,
    val isReplayBatch: Boolean = false,
) {
    val wantsEvenG2: Boolean
        get() = channels.isEmpty() || channels.contains("even_g2")

    val wantsEarphoneTts: Boolean
        get() = channels.isEmpty() || channels.contains("earphone_tts")

    val isUrgent: Boolean
        get() = priority.equals("urgent", ignoreCase = true)
}

data class CompanionToolCall(
    val callId: JsonElement,
    val toolName: String,
    val arguments: JsonObject,
    val callerProfile: String = "",
    val reason: String = "",
    val timeoutMs: Long = 20_000L,
)

sealed interface CompanionIncomingFrame {
    data class RpcResponse(val id: Int, val result: JsonElement?, val errorMessage: String?) : CompanionIncomingFrame
    data class Notify(val notification: CompanionNotification) : CompanionIncomingFrame
    data class ToolInvoke(val call: CompanionToolCall) : CompanionIncomingFrame
    data class ToolCancel(val callId: String, val toolName: String) : CompanionIncomingFrame
    data object Ignored : CompanionIncomingFrame
}

object CompanionProtocol {

    val json = Json {
        ignoreUnknownKeys = true
        isLenient = true
        encodeDefaults = true
    }

    fun normalizeProfile(raw: String?): String {
        val trimmed = raw.orEmpty().trim()
        return if (trimmed.isEmpty() || trimmed == "default" || trimmed == "__main__") "" else trimmed
    }

    fun buildBridgeWsUrl(baseUrl: String, authToken: String = ""): String {
        val clean = baseUrl.trim().trimEnd('/')
        val wsBase = when {
            clean.startsWith("wss://") || clean.startsWith("ws://") -> clean
            clean.startsWith("https://") -> "wss://${clean.removePrefix("https://")}"
            clean.startsWith("http://") -> "ws://${clean.removePrefix("http://")}"
            else -> "wss://$clean"
        }
        val pathUrl = if (wsBase.endsWith("/ws/node")) wsBase else "$wsBase/ws/node"
        val cleanToken = authToken.trim()
        return if (cleanToken.isNotEmpty()) {
            val sep = if (pathUrl.contains('?')) '&' else '?'
            val encoded = URLEncoder.encode(cleanToken, "UTF-8").replace("+", "%20")
            "$pathUrl${sep}token=$encoded"
        } else {
            pathUrl
        }
    }

    fun buildRpcRequest(id: Int, method: String, params: JsonObject): String = buildJsonObject {
        put("jsonrpc", "2.0")
        put("id", id)
        put("method", method)
        put("params", params)
    }.toString()

    fun buildRpcNotification(method: String, params: JsonObject): String = buildJsonObject {
        put("jsonrpc", "2.0")
        put("method", method)
        put("params", params)
    }.toString()

    fun buildRpcResult(id: JsonElement, result: JsonElement): String = buildJsonObject {
        put("jsonrpc", "2.0")
        put("id", id)
        put("result", result)
    }.toString()

    fun buildRpcError(id: JsonElement, code: Int, message: String): String = buildJsonObject {
        put("jsonrpc", "2.0")
        put("id", id)
        put(
            "error",
            buildJsonObject {
                put("code", code)
                put("message", message)
            },
        )
    }.toString()

    fun buildRegisterParams(
        deviceId: String,
        subscribedProfiles: List<String>,
        lastAckEventId: Long,
        capabilities: CompanionDeviceState,
        tools: List<CompanionToolSchema>,
    ): JsonObject = buildJsonObject {
        put("device_id", deviceId)
        put("last_ack_event_id", lastAckEventId)
        put("capabilities", capabilities.toJson())
        put(
            "subscribed_profiles",
            buildJsonArray {
                for (p in subscribedProfiles) {
                    add(kotlinx.serialization.json.JsonPrimitive(normalizeProfile(p)))
                }
            },
        )
        put(
            "tools",
            buildJsonArray {
                for (tool in tools) {
                    add(tool.toJson())
                }
            },
        )
    }

    fun buildNotificationAckEvent(eventId: Long): String = buildRpcNotification(
        method = "node.event",
        params = buildJsonObject {
            put("type", "notification.ack")
            put("event_id", eventId)
        },
    )

    fun buildDeviceStateChangedEvent(state: CompanionDeviceState): String = buildRpcNotification(
        method = "node.event",
        params = buildJsonObject {
            put("type", "device.state_changed")
            put("capabilities", state.toJson())
        },
    )

    fun buildNotificationTextReplyEvent(
        profile: String,
        sessionId: String,
        eventId: Long,
        text: String,
    ): String = buildRpcNotification(
        method = "node.event",
        params = buildJsonObject {
            put("type", "notification.text_reply")
            put("profile", normalizeProfile(profile))
            put("session_id", sessionId)
            put("event_id", eventId)
            put("text", text)
        },
    )

    fun parseIncomingFrame(raw: String): CompanionIncomingFrame {
        val obj = runCatching { json.parseToJsonElement(raw).jsonObject }.getOrNull()
            ?: return CompanionIncomingFrame.Ignored

        val method = obj["method"]?.jsonPrimitive?.contentOrNull
        val idEl = obj["id"]
        val params = obj["params"] as? JsonObject ?: buildJsonObject {}

        if (method == "device.notify") {
            return CompanionIncomingFrame.Notify(parseNotification(params))
        }

        if (method == "tool.invoke" && idEl != null) {
            val toolName = params["tool"]?.jsonPrimitive?.contentOrNull.orEmpty().trim()
            if (toolName.isEmpty()) return CompanionIncomingFrame.Ignored
            val args = params["arguments"] as? JsonObject ?: buildJsonObject {}
            return CompanionIncomingFrame.ToolInvoke(
                CompanionToolCall(
                    callId = idEl,
                    toolName = toolName,
                    arguments = args,
                    callerProfile = normalizeProfile(params["caller_profile"]?.jsonPrimitive?.contentOrNull),
                    reason = params["reason"]?.jsonPrimitive?.contentOrNull.orEmpty(),
                    timeoutMs = params["timeout_ms"]?.jsonPrimitive?.longOrNull ?: 20_000L,
                ),
            )
        }

        if (method == "tool.cancel") {
            val callId = params["call_id"]?.jsonPrimitive?.contentOrNull.orEmpty()
            val toolName = params["tool"]?.jsonPrimitive?.contentOrNull.orEmpty()
            return CompanionIncomingFrame.ToolCancel(callId = callId, toolName = toolName)
        }

        if (method == null && idEl != null) {
            val id = idEl.jsonPrimitive.intOrNull ?: return CompanionIncomingFrame.Ignored
            val errObj = obj["error"] as? JsonObject
            if (errObj != null) {
                val msg = errObj["message"]?.jsonPrimitive?.contentOrNull ?: "Unknown bridge error"
                return CompanionIncomingFrame.RpcResponse(id = id, result = null, errorMessage = msg)
            }
            return CompanionIncomingFrame.RpcResponse(id = id, result = obj["result"], errorMessage = null)
        }

        return CompanionIncomingFrame.Ignored
    }

    fun parseNotification(obj: JsonObject): CompanionNotification {
        val profile = normalizeProfile(obj["profile"]?.jsonPrimitive?.contentOrNull)
        val label = obj["profile_label"]?.jsonPrimitive?.contentOrNull?.takeIf { it.isNotBlank() }
            ?: profile.ifBlank { "メイン" }
        val body = obj["body"]?.jsonPrimitive?.contentOrNull.orEmpty()
        val spoken = obj["spoken_text"]?.jsonPrimitive?.contentOrNull?.takeIf { it.isNotBlank() } ?: body
        val channels = (obj["channels"] as? JsonArray)
            ?.mapNotNull { it.jsonPrimitive.contentOrNull }
            ?: listOf("android_notification", "even_g2", "earphone_tts")

        return CompanionNotification(
            eventId = obj["event_id"]?.jsonPrimitive?.longOrNull ?: 0L,
            profile = profile,
            profileLabel = label,
            sessionId = obj["session_id"]?.jsonPrimitive?.contentOrNull.orEmpty(),
            source = obj["source"]?.jsonPrimitive?.contentOrNull ?: "bot_chat",
            title = obj["title"]?.jsonPrimitive?.contentOrNull?.takeIf { it.isNotBlank() } ?: label,
            body = body,
            spokenText = spoken,
            truncated = obj["truncated"]?.jsonPrimitive?.booleanOrNull ?: false,
            priority = obj["priority"]?.jsonPrimitive?.contentOrNull ?: "normal",
            channels = channels,
            replyWindowSec = obj["reply_window_sec"]?.jsonPrimitive?.intOrNull ?: 25,
            expectReply = obj["expect_reply"]?.jsonPrimitive?.booleanOrNull ?: false,
            createdAtMs = obj["created_at_ms"]?.jsonPrimitive?.longOrNull ?: System.currentTimeMillis(),
            isReplayBatch = obj["is_replay_batch"]?.jsonPrimitive?.booleanOrNull ?: false,
        )
    }

    fun parseHistoryItems(result: JsonElement?): List<CompanionNotification> {
        val items = (result as? JsonObject)?.get("items") as? JsonArray ?: return emptyList()
        return items.mapNotNull { el ->
            val row = el as? JsonObject ?: return@mapNotNull null
            parseNotification(row)
        }
    }
}
