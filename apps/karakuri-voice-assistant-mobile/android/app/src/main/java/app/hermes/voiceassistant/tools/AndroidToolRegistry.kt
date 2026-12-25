package app.hermes.voiceassistant.tools

import android.content.Context
import app.hermes.voiceassistant.accessibility.AndroidScreenPort
import app.hermes.voiceassistant.accessibility.AndroidToolSwitch
import app.hermes.voiceassistant.accessibility.ScreenController
import app.hermes.voiceassistant.accessibility.UnlockSecretStore
import app.hermes.voiceassistant.assistant.AssistantSessionBridge
import app.hermes.voiceassistant.companion.CompanionToolCall
import app.hermes.voiceassistant.companion.CompanionToolSchema
import app.hermes.voiceassistant.data.AppSettings
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.TimeoutCancellationException
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import java.util.concurrent.ConcurrentHashMap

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
    secrets: UnlockSecretStore,
) {
    private val screenPort = AndroidScreenPort(context, secrets)
    private val notifier by lazy { AndroidToolNotifier(context) }

    /** 動いている操作。「止める」で取り消す */
    private val running: MutableSet<Job> = ConcurrentHashMap.newKeySet()

    private val _auditLog = MutableStateFlow<List<ToolExecutionLogEntry>>(emptyList())
    val auditLog: StateFlow<List<ToolExecutionLogEntry>> = _auditLog.asStateFlow()

    /**
     * Android tools exposed to Hermes via the Companion Bridge (`tool.invoke`).
     *
     * Pick [ToolRiskLevel.READ_ONLY] for read-only tools or [ToolRiskLevel.SAFE_ACTION] for tools
     * that act on the phone (refused unless "operation tools" are allowed in settings).
     */
    private val tools: Map<String, AndroidTool> =
        screenTools(ScreenController(screenPort)).associateBy { it.schema.name }

    /** Restricted tools stay listed and fail when called: a changing list would break the prompt cache. */
    fun listExposedTools(settings: AppSettings): List<CompanionToolSchema> {
        if (!settings.companionToolsEnabled) return emptyList()
        return tools.values
            .filter { it.riskLevel != ToolRiskLevel.SENSITIVE_ACTION }
            .map { it.schema }
    }

    suspend fun execute(call: CompanionToolCall, settings: AppSettings): JsonObject {
        if (!settings.companionToolsEnabled) {
            return recordAndReturn(call, ok = false, summary = "Android ツールは無効化されています") {
                buildJsonObject {
                    put("ok", false)
                    put("error", "スマホの道具は、アシスタントアプリの設定で無効になっています。ユーザーに伝えてください")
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
                    put("error", "スマホの操作は、アシスタントアプリの設定で許可されていません。別の方法で同じことをせず、ユーザーに伝えてください")
                }
            }
        }

        if (AndroidToolSwitch.OUTSIDE_VOICE !in settings.androidToolSwitches && !AssistantSessionBridge.isRunning.value) {
            val refused = ScreenController.restricted(AndroidToolSwitch.OUTSIDE_VOICE)
            return recordAndReturn(call, ok = false, summary = refused.summary) { refused.toJson() }
        }
        screenPort.settings = settings

        val timeoutMs = call.timeoutMs.coerceIn(3_000L, 30_000L)
        return try {
            val result = withTimeout(timeoutMs) { run(tool, call.arguments) }
            val ok = result["ok"]?.jsonPrimitive?.booleanOrNull ?: true
            val msg = result["summary"]?.jsonPrimitive?.contentOrNull
                ?: result["error"]?.jsonPrimitive?.contentOrNull
                ?: if (ok) "成功" else "失敗"
            recordAndReturn(call, ok = ok, summary = msg) { result }
        } catch (e: Exception) {
            val msg = when (e) {
                is TimeoutCancellationException ->
                    "時間内に終わりませんでした。操作された可能性があります。画面を確かめずに、やり直さないでください"
                else -> e.message ?: e.javaClass.simpleName
            }
            recordAndReturn(call, ok = false, summary = msg) {
                buildJsonObject {
                    put("ok", false)
                    put("error", msg)
                }
            }
        }
    }

    private suspend fun run(tool: AndroidTool, args: JsonObject): JsonObject = coroutineScope {
        val job = async(Dispatchers.IO) { tool.execute(args) }
        if (tool.riskLevel == ToolRiskLevel.SAFE_ACTION) {
            running += job
            notifier.show()
        }
        try {
            job.await()
        } finally {
            running -= job
        }
    }

    /** 通知の「止める」。操作の許可をオフにするのは、呼び出した側が行う */
    fun stopActions() {
        val stopped = CancellationException("ユーザーが操作を止めました。続けないでください")
        running.forEach { it.cancel(stopped) }
        notifier.hide()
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
