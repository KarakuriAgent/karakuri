package app.hermes.voiceassistant.voice

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonObject
import kotlin.math.log10
import kotlin.math.sqrt

sealed interface KarakuriVoiceTarget {
    data class Bot(val botId: String) : KarakuriVoiceTarget
    data class Chat(val sessionId: String? = null) : KarakuriVoiceTarget
}

/**
 * 音声通話中に届いた道具の承認依頼。`label` / `detail` はサーバーが付けないこともある。
 */
data class KarakuriVoiceApproval(
    val id: String,
    val agentName: String,
    val tool: String,
    val label: String? = null,
    val detail: String? = null,
    val expiresAt: String? = null,
) {
    /** 画面に出す見出し。`label` が無ければ道具名を使う */
    val title: String
        get() = label?.takeIf { it.isNotBlank() } ?: tool
}

enum class KarakuriApprovalDecision(val wire: String) {
    APPROVE("approve"),
    DENY("deny"),
}

sealed interface KarakuriServerEvent {
    data class SessionReady(
        val sessionId: String,
        val agentId: String,
        val agentName: String,
        val inputSampleRate: Int,
        val outputSampleRate: Int,
    ) : KarakuriServerEvent

    data object UserSpeechStarted : KarakuriServerEvent

    data class UserTranscript(
        val text: String,
        val final: Boolean,
    ) : KarakuriServerEvent

    data class AgentStatus(
        val phase: String, // "listening" | "thinking" | "tool" | "speaking" | "waiting_approval"
        val label: String? = null,
        val runId: String? = null,
    ) : KarakuriServerEvent

    data class TtsSegmentStart(
        val segmentId: Int,
        val text: String,
        val sampleRate: Int,
    ) : KarakuriServerEvent

    data class TtsSegmentEnd(
        val segmentId: Int,
        val samples: Int,
    ) : KarakuriServerEvent

    data class TtsClear(
        val reason: String, // "barge_in" | "interrupt" | "abort"
    ) : KarakuriServerEvent

    data class SessionEnded(
        val reason: String, // "user" | "farewell" | "silence_timeout" | "error"
        val message: String? = null,
    ) : KarakuriServerEvent

    data class Error(
        val code: String,
        val message: String,
    ) : KarakuriServerEvent

    data class ApprovalPrompt(
        val approval: KarakuriVoiceApproval,
    ) : KarakuriServerEvent

    data class ApprovalClosed(
        val approvalId: String,
        val status: String, // "approved" | "denied" | "expired" | "cancelled" | "questioned"
    ) : KarakuriServerEvent

    data class Unknown(val rawType: String) : KarakuriServerEvent
}

object KarakuriVoiceProtocol {
    private val json = Json {
        ignoreUnknownKeys = true
        isLenient = true
    }

    private val ALLOWED_THINKING_LEVELS = setOf("off", "minimal", "low", "medium", "high", "xhigh")

    fun normalizeThinkingLevel(raw: String): String? {
        return when (val clean = raw.trim().lowercase()) {
            "" -> null
            "none" -> "off"
            "max", "ultra" -> "xhigh"
            in ALLOWED_THINKING_LEVELS -> clean
            else -> null
        }
    }

    fun resolveKarakuriModelId(modelId: String, providerSlug: String): String? {
        val m = modelId.trim()
        if (m.isEmpty()) return null
        if (m.contains('/')) return m
        val p = providerSlug.trim()
        return if (p.isNotEmpty()) "$p/$m" else m
    }

    fun encodeSessionStart(
        target: KarakuriVoiceTarget,
        inputSampleRate: Int = 16_000,
        preferredOutputSampleRate: Int = 24_000,
        modelId: String = "",
        modelProvider: String = "",
        reasoningEffort: String = "",
        handsFree: Boolean = true,
        silenceTimeoutSeconds: Int = 0,
    ): String {
        val resolvedModel = resolveKarakuriModelId(modelId, modelProvider)
        val resolvedThinking = normalizeThinkingLevel(reasoningEffort)

        return buildJsonObject {
            put("type", "session.start")
            putJsonObject("target") {
                when (target) {
                    is KarakuriVoiceTarget.Bot -> {
                        put("kind", "bot")
                        put("botId", target.botId)
                    }
                    is KarakuriVoiceTarget.Chat -> {
                        put("kind", "chat")
                        if (!target.sessionId.isNullOrBlank()) {
                            put("sessionId", target.sessionId)
                        }
                    }
                }
            }
            put("inputSampleRate", if (inputSampleRate == 24_000) 24_000 else 16_000)
            put("preferredOutputSampleRate", if (preferredOutputSampleRate == 48_000) 48_000 else 24_000)
            if (resolvedModel != null || resolvedThinking != null) {
                putJsonObject("override") {
                    if (resolvedModel != null) put("modelId", resolvedModel)
                    if (resolvedThinking != null) put("thinkingLevel", resolvedThinking)
                }
            }
            put("handsFree", handsFree)
            if (silenceTimeoutSeconds >= 5) {
                put("silenceTimeoutSeconds", silenceTimeoutSeconds.coerceAtMost(3600))
            }
        }.toString()
    }

    fun encodeTtsPlayed(segmentId: Int): String = buildJsonObject {
        put("type", "tts.played")
        put("segmentId", segmentId)
    }.toString()

    fun encodeTtsPlaybackFinished(segmentId: Int): String = buildJsonObject {
        put("type", "tts.playback_finished")
        put("segmentId", segmentId)
    }.toString()

    fun encodeInputMute(muted: Boolean): String = buildJsonObject {
        put("type", "input.mute")
        put("muted", muted)
    }.toString()

    fun encodeInputInterrupt(): String = buildJsonObject {
        put("type", "input.interrupt")
    }.toString()

    fun encodeApprovalDecide(approvalId: String, decision: KarakuriApprovalDecision): String = buildJsonObject {
        put("type", "approval.decide")
        put("approvalId", approvalId)
        put("decision", decision.wire)
    }.toString()

    fun encodeSessionStop(): String = buildJsonObject {
        put("type", "session.stop")
    }.toString()

    fun decodeServerEvent(rawJson: String): KarakuriServerEvent? {
        val obj: JsonObject = runCatching { json.parseToJsonElement(rawJson).jsonObject }.getOrNull()
            ?: return null
        val type = obj["type"]?.jsonPrimitive?.contentOrNull ?: return null
        return when (type) {
            "session.ready" -> KarakuriServerEvent.SessionReady(
                sessionId = obj["sessionId"]?.jsonPrimitive?.contentOrNull.orEmpty(),
                agentId = obj["agentId"]?.jsonPrimitive?.contentOrNull.orEmpty(),
                agentName = obj["agentName"]?.jsonPrimitive?.contentOrNull.orEmpty(),
                inputSampleRate = obj["inputSampleRate"]?.jsonPrimitive?.intOrNull ?: 16_000,
                outputSampleRate = obj["outputSampleRate"]?.jsonPrimitive?.intOrNull ?: 24_000,
            )
            "user.speech_started" -> KarakuriServerEvent.UserSpeechStarted
            "user.transcript" -> KarakuriServerEvent.UserTranscript(
                text = obj["text"]?.jsonPrimitive?.contentOrNull.orEmpty(),
                final = obj["final"]?.jsonPrimitive?.booleanOrNull ?: false,
            )
            "agent.status" -> KarakuriServerEvent.AgentStatus(
                phase = obj["phase"]?.jsonPrimitive?.contentOrNull.orEmpty(),
                label = obj["label"]?.jsonPrimitive?.contentOrNull,
                runId = obj["runId"]?.jsonPrimitive?.contentOrNull,
            )
            "tts.segment_start" -> KarakuriServerEvent.TtsSegmentStart(
                segmentId = obj["segmentId"]?.jsonPrimitive?.intOrNull ?: 0,
                text = obj["text"]?.jsonPrimitive?.contentOrNull.orEmpty(),
                sampleRate = obj["sampleRate"]?.jsonPrimitive?.intOrNull ?: 24_000,
            )
            "tts.segment_end" -> KarakuriServerEvent.TtsSegmentEnd(
                segmentId = obj["segmentId"]?.jsonPrimitive?.intOrNull ?: 0,
                samples = obj["samples"]?.jsonPrimitive?.intOrNull ?: 0,
            )
            "tts.clear" -> KarakuriServerEvent.TtsClear(
                reason = obj["reason"]?.jsonPrimitive?.contentOrNull.orEmpty(),
            )
            "session.ended" -> KarakuriServerEvent.SessionEnded(
                reason = obj["reason"]?.jsonPrimitive?.contentOrNull.orEmpty(),
                message = obj["message"]?.jsonPrimitive?.contentOrNull,
            )
            "error" -> KarakuriServerEvent.Error(
                code = obj["code"]?.jsonPrimitive?.contentOrNull.orEmpty(),
                message = obj["message"]?.jsonPrimitive?.contentOrNull.orEmpty(),
            )
            "approval.prompt" -> {
                // id の無い依頼は答えようがないので、知らない種類として読み捨てる
                val a = obj["approval"] as? JsonObject
                val id = a?.get("id")?.jsonPrimitive?.contentOrNull
                if (a == null || id.isNullOrBlank()) {
                    KarakuriServerEvent.Unknown(type)
                } else {
                    KarakuriServerEvent.ApprovalPrompt(
                        KarakuriVoiceApproval(
                            id = id,
                            agentName = a["agentName"]?.jsonPrimitive?.contentOrNull.orEmpty(),
                            tool = a["tool"]?.jsonPrimitive?.contentOrNull.orEmpty(),
                            label = a["label"]?.jsonPrimitive?.contentOrNull?.takeIf { it.isNotBlank() },
                            detail = a["detail"]?.jsonPrimitive?.contentOrNull?.takeIf { it.isNotBlank() },
                            expiresAt = a["expiresAt"]?.jsonPrimitive?.contentOrNull,
                        ),
                    )
                }
            }
            "approval.closed" -> {
                val id = obj["approvalId"]?.jsonPrimitive?.contentOrNull
                if (id.isNullOrBlank()) {
                    KarakuriServerEvent.Unknown(type)
                } else {
                    KarakuriServerEvent.ApprovalClosed(
                        approvalId = id,
                        status = obj["status"]?.jsonPrimitive?.contentOrNull.orEmpty(),
                    )
                }
            }
            else -> KarakuriServerEvent.Unknown(type)
        }
    }

    /**
     * Computes 0..1 normalized UI waveform amplitude from 16-bit little-endian mono PCM bytes.
     */
    fun computePcm16LeRmsNormalized(pcmBytes: ByteArray, byteCount: Int = pcmBytes.size): Float {
        val usable = minOf(pcmBytes.size, byteCount) and 0x7FFFFFFE
        val samples = usable ushr 1
        if (samples <= 0) return 0f
        var sumSq = 0.0
        for (i in 0 until samples) {
            val lo = pcmBytes[i * 2].toInt() and 0xFF
            val hi = pcmBytes[i * 2 + 1].toInt() // signed!
            val sample = (hi shl 8) or lo
            sumSq += sample.toDouble() * sample.toDouble()
        }
        val rms = sqrt(sumSq / samples)
        if (rms <= 10.0) return 0f
        val db = (10.0 * log10(rms / 120.0)).toFloat().coerceIn(-2f, 12f)
        return ((db + 2f) / 12f).coerceIn(0f, 1f)
    }
}
