package app.hermes.voiceassistant.voice

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.jupiter.api.Assertions.assertEquals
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
