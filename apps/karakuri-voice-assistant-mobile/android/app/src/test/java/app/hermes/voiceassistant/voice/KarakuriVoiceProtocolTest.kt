package app.hermes.voiceassistant.voice

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertInstanceOf
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class KarakuriVoiceProtocolTest {

    @Test
    fun `encodes session start for Bot with model and thinkingLevel override`() {
        val encoded = KarakuriVoiceProtocol.encodeSessionStart(
            target = KarakuriVoiceTarget.Bot("dog"),
            inputSampleRate = 16_000,
            preferredOutputSampleRate = 24_000,
            modelId = "qwen3-30b",
            modelProvider = "omlx",
            reasoningEffort = "none",
            handsFree = true,
            silenceTimeoutSeconds = 20,
        )
        val obj = Json.parseToJsonElement(encoded).jsonObject
        assertEquals("session.start", obj["type"]?.jsonPrimitive?.content)
        assertEquals("bot", obj["target"]?.jsonObject?.get("kind")?.jsonPrimitive?.content)
        assertEquals("dog", obj["target"]?.jsonObject?.get("botId")?.jsonPrimitive?.content)
        assertEquals("16000", obj["inputSampleRate"]?.jsonPrimitive?.content)
        assertEquals("24000", obj["preferredOutputSampleRate"]?.jsonPrimitive?.content)
        assertEquals("omlx/qwen3-30b", obj["override"]?.jsonObject?.get("modelId")?.jsonPrimitive?.content)
        assertEquals("off", obj["override"]?.jsonObject?.get("thinkingLevel")?.jsonPrimitive?.content)
        assertEquals("true", obj["handsFree"]?.jsonPrimitive?.content)
        assertEquals("20", obj["silenceTimeoutSeconds"]?.jsonPrimitive?.content)
    }

    @Test
    fun `decodes Karakuri server events accurately`() {
        val ready = KarakuriVoiceProtocol.decodeServerEvent(
            """{"type":"session.ready","sessionId":"ses_1","agentId":"dog","agentName":"アルゴリズムの犬","inputSampleRate":16000,"outputSampleRate":24000}""",
        ) as KarakuriServerEvent.SessionReady
        assertEquals("ses_1", ready.sessionId)
        assertEquals("アルゴリズムの犬", ready.agentName)
        assertEquals(24_000, ready.outputSampleRate)

        val transcript = KarakuriVoiceProtocol.decodeServerEvent(
            """{"type":"user.transcript","text":"明日の予定は？","final":true}""",
        ) as KarakuriServerEvent.UserTranscript
        assertEquals("明日の予定は？", transcript.text)
        assertTrue(transcript.final)

        val segStart = KarakuriVoiceProtocol.decodeServerEvent(
            """{"type":"tts.segment_start","segmentId":3,"text":"明日は10時から会議です。","sampleRate":24000}""",
        ) as KarakuriServerEvent.TtsSegmentStart
        assertEquals(3, segStart.segmentId)
        assertEquals("明日は10時から会議です。", segStart.text)

        val clear = KarakuriVoiceProtocol.decodeServerEvent(
            """{"type":"tts.clear","reason":"barge_in"}""",
        ) as KarakuriServerEvent.TtsClear
        assertEquals("barge_in", clear.reason)
    }

    @Test
    fun `decodes approval prompt with label and detail`() {
        val ev = KarakuriVoiceProtocol.decodeServerEvent(
            """{"type":"approval.prompt","approval":{"id":"apr_1","agentName":"PC操作マン","tool":"desktop_type_admin_password","label":"管理者パスワードを入力","detail":"目的: apt install のための sudo","expiresAt":"2026-12-19T11:00:00.000Z"}}""",
        ) as KarakuriServerEvent.ApprovalPrompt
        assertEquals("apr_1", ev.approval.id)
        assertEquals("PC操作マン", ev.approval.agentName)
        assertEquals("desktop_type_admin_password", ev.approval.tool)
        assertEquals("管理者パスワードを入力", ev.approval.title)
        assertEquals("目的: apt install のための sudo", ev.approval.detail)
        assertEquals("2026-12-19T11:00:00.000Z", ev.approval.expiresAt)
    }

    @Test
    fun `approval prompt without label falls back to tool name`() {
        val ev = KarakuriVoiceProtocol.decodeServerEvent(
            """{"type":"approval.prompt","approval":{"id":"apr_2","agentName":"犬","tool":"shell_exec","label":"","detail":null}}""",
        ) as KarakuriServerEvent.ApprovalPrompt
        assertNull(ev.approval.label)
        assertNull(ev.approval.detail)
        assertEquals("shell_exec", ev.approval.title)
    }

    @Test
    fun `approval prompt without id is ignored as unknown`() {
        val ev = KarakuriVoiceProtocol.decodeServerEvent(
            """{"type":"approval.prompt","approval":{"agentName":"犬","tool":"shell_exec"}}""",
        )
        assertInstanceOf(KarakuriServerEvent.Unknown::class.java, ev)
        val noObj = KarakuriVoiceProtocol.decodeServerEvent("""{"type":"approval.prompt"}""")
        assertInstanceOf(KarakuriServerEvent.Unknown::class.java, noObj)
    }

    @Test
    fun `decodes approval closed`() {
        val ev = KarakuriVoiceProtocol.decodeServerEvent(
            """{"type":"approval.closed","approvalId":"apr_1","status":"expired"}""",
        ) as KarakuriServerEvent.ApprovalClosed
        assertEquals("apr_1", ev.approvalId)
        assertEquals("expired", ev.status)
    }

    @Test
    fun `encodes approval decide`() {
        val approve = Json.parseToJsonElement(
            KarakuriVoiceProtocol.encodeApprovalDecide("apr_1", KarakuriApprovalDecision.APPROVE),
        ).jsonObject
        assertEquals("approval.decide", approve["type"]?.jsonPrimitive?.content)
        assertEquals("apr_1", approve["approvalId"]?.jsonPrimitive?.content)
        assertEquals("approve", approve["decision"]?.jsonPrimitive?.content)

        val deny = Json.parseToJsonElement(
            KarakuriVoiceProtocol.encodeApprovalDecide("apr_2", KarakuriApprovalDecision.DENY),
        ).jsonObject
        assertEquals("deny", deny["decision"]?.jsonPrimitive?.content)
    }

    @Test
    fun `active approval is the first pending one`() {
        val a = KarakuriVoiceApproval(id = "apr_1", agentName = "犬", tool = "t1")
        val b = KarakuriVoiceApproval(id = "apr_2", agentName = "犬", tool = "t2")
        assertNull(VoiceModeState().activeApproval)
        assertEquals("apr_1", VoiceModeState(pendingApprovals = listOf(a, b)).activeApproval?.id)
    }

    @Test
    fun `computes normalized RMS amplitude from 16-bit little-endian PCM`() {
        val silence = ByteArray(640)
        assertEquals(0f, KarakuriVoiceProtocol.computePcm16LeRmsNormalized(silence))

        // Loud 4000-amplitude square wave
        val loud = ByteArray(640)
        for (i in 0 until 320) {
            val s = if (i % 2 == 0) 4000 else -4000
            loud[i * 2] = (s and 0xFF).toByte()
            loud[i * 2 + 1] = ((s ushr 8) and 0xFF).toByte()
        }
        val amp = KarakuriVoiceProtocol.computePcm16LeRmsNormalized(loud)
        assertTrue(amp > 0.5f)
    }
}
