package app.hermes.voiceassistant.tools

import android.content.Context
import app.hermes.voiceassistant.companion.CompanionToolCall
import app.hermes.voiceassistant.companion.CompanionToolSchema
import app.hermes.voiceassistant.data.AppSettings
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put

enum class ToolRiskLevel(val wireName: String) {
    READ_ONLY("read_only"),
    SAFE_ACTION("safe_action"),
    SENSITIVE_ACTION("sensitive_action"),
}

data class ToolExecutionLogEntry(
    val timestampMs: Long,
    val toolName: String,
    val callerProfile: String,
    val ok: Boolean,
    val summary: String,
)

interface AndroidTool {
    val schema: CompanionToolSchema
    val riskLevel: ToolRiskLevel
    suspend fun execute(args: JsonObject): JsonObject
}

class AndroidToolExecutor(
    context: Context,
) {
    @Suppress("unused") // used by tool implementations added later
    private val appContext = context.applicationContext

    private val _auditLog = MutableStateFlow<List<ToolExecutionLogEntry>>(emptyList())
    val auditLog: StateFlow<List<ToolExecutionLogEntry>> = _auditLog.asStateFlow()

    /**
     * Android tools exposed to Hermes via the Companion Bridge (`tool.invoke`).
     *
     * Currently empty. To add a tool, implement [AndroidTool] (an inner class here can use
     * [appContext]) and list it below. Pick [ToolRiskLevel.READ_ONLY] for read-only tools
     * (always exposed) or [ToolRiskLevel.SAFE_ACTION] for tools that act on the phone
     * (exposed only when "operation tools" are allowed in settings).
     */
    private val tools: Map<String, AndroidTool> = listOf<AndroidTool>(
    ).associateBy { it.schema.name }

    fun listExposedTools(settings: AppSettings): List<CompanionToolSchema> {
        if (!settings.companionToolsEnabled) return emptyList()
        return tools.values
            .filter { tool ->
                when (tool.riskLevel) {
                    ToolRiskLevel.READ_ONLY -> true
                    ToolRiskLevel.SAFE_ACTION -> settings.companionAllowTier2Tools
                    ToolRiskLevel.SENSITIVE_ACTION -> false
                }
            }
            .map { it.schema }
    }

    suspend fun execute(call: CompanionToolCall, settings: AppSettings): JsonObject {
        if (!settings.companionToolsEnabled) {
            return recordAndReturn(call, ok = false, summary = "Android ツールは無効化されています") {
                buildJsonObject {
                    put("ok", false)
                    put("error", "Android tools are disabled in app settings")
                }
            }
        }
        val tool = tools[call.toolName]
            ?: return recordAndReturn(call, ok = false, summary = "未登録のツール") {
                buildJsonObject {
                    put("ok", false)
                    put("error", "Unknown Android tool: ${call.toolName}")
                }
            }

        if (tool.riskLevel == ToolRiskLevel.SAFE_ACTION && !settings.companionAllowTier2Tools) {
            return recordAndReturn(call, ok = false, summary = "Tier 2 操作ツールが拒否設定") {
                buildJsonObject {
                    put("ok", false)
                    put("error", "Action tool '${call.toolName}' is disabled in settings")
                }
            }
        }

        val timeoutMs = call.timeoutMs.coerceIn(3_000L, 30_000L)
        return try {
            val result = withTimeout(timeoutMs) {
                withContext(Dispatchers.IO) {
                    tool.execute(call.arguments)
                }
            }
            val ok = result["ok"]?.jsonPrimitive?.booleanOrNull ?: true
            val msg = result["summary"]?.jsonPrimitive?.contentOrNull
                ?: result["error"]?.jsonPrimitive?.contentOrNull
                ?: if (ok) "成功" else "失敗"
            recordAndReturn(call, ok = ok, summary = msg) { result }
        } catch (e: Exception) {
            val msg = e.message ?: e.javaClass.simpleName
            recordAndReturn(call, ok = false, summary = msg) {
                buildJsonObject {
                    put("ok", false)
                    put("error", msg)
                }
            }
        }
    }

    private fun recordAndReturn(
        call: CompanionToolCall,
        ok: Boolean,
        summary: String,
        block: () -> JsonObject,
    ): JsonObject {
        val entry = ToolExecutionLogEntry(
            timestampMs = System.currentTimeMillis(),
            toolName = call.toolName,
            callerProfile = call.callerProfile.ifBlank { "メイン" },
            ok = ok,
            summary = summary.take(120),
        )
        _auditLog.value = (listOf(entry) + _auditLog.value).take(MAX_AUDIT_ENTRIES)
        return block()
    }

    companion object {
        private const val MAX_AUDIT_ENTRIES = 20
    }
}
