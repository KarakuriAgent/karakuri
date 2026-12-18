package app.hermes.voiceassistant.hermes

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable

class CloudflareAuthRequiredException(
    message: String = "Cloudflare Access の認証が必要です",
    val redirectUrl: String? = null,
) : Exception(message)

class HermesAuthException(
    message: String,
    val statusCode: Int = 0,
    val loginRequired: Boolean = false,
) : Exception(message)

class HermesRpcException(
    val code: Int,
    override val message: String,
) : Exception("RPC error $code: $message")

@Serializable
data class ServerStatus(
    val version: String = "",
    @SerialName("gateway_running") val gatewayRunning: Boolean = false,
    @SerialName("auth_required") val authRequired: Boolean = false,
    @SerialName("auth_flows") val authFlows: List<String> = emptyList(),
) {
    val supportsNativePkce: Boolean
        get() = authFlows.contains("native_pkce")
}

@Serializable
data class AuthProviderInfo(
    val name: String = "",
    @SerialName("display_name") val displayName: String = "",
    @SerialName("supports_password") val supportsPassword: Boolean = false,
)

@Serializable
data class AuthMeInfo(
    val provider: String = "",
    @SerialName("user_id") val userId: String = "",
)

data class HermesProfile(
    val name: String,
    val displayName: String,
    val isDefault: Boolean,
    val model: String = "",
    val provider: String = "",
    val description: String = "",
) {
    val effectiveProfileParam: String
        get() = if (isDefault || name == "default") "" else name

    val label: String
        get() = buildString {
            append(displayName.ifBlank { name })
            if (isDefault) append(" (メイン)")
        }
}

data class HermesModelCapability(
    val reasoning: Boolean = false,
    val fast: Boolean = false,
)

data class HermesProviderOption(
    val slug: String,
    val name: String,
    val isCurrent: Boolean,
    val authenticated: Boolean,
    val models: List<String>,
    val capabilities: Map<String, HermesModelCapability> = emptyMap(),
)

data class HermesModelInfo(
    val model: String = "",
    val provider: String = "",
)

data class GatewayReadyInfo(
    val sessionAuthority: Boolean = false,
    val heartbeat: Boolean = false,
    val replayEpoch: String? = null,
)

data class CreatedSessionInfo(
    val runtimeSessionId: String,
    val storedSessionId: String = "",
    val model: String = "",
    val provider: String = "",
    val reasoningEffort: String = "",
)

sealed interface HermesStreamEvent {
    data object TurnStart : HermesStreamEvent
    data class ReasoningDelta(val text: String) : HermesStreamEvent
    data class ReasoningComplete(val text: String) : HermesStreamEvent
    data class ToolStart(val toolName: String, val label: String, val preview: String = "") : HermesStreamEvent
    data class ToolComplete(val toolName: String, val label: String, val preview: String = "") : HermesStreamEvent
    data class Status(val text: String) : HermesStreamEvent
    data class Delta(val text: String) : HermesStreamEvent
    data class Interim(val text: String) : HermesStreamEvent
    data class Complete(val finalText: String) : HermesStreamEvent
    data class Error(val message: String) : HermesStreamEvent
}

data class SessionGatewayEvent(
    val sessionId: String,
    val event: HermesStreamEvent,
)
