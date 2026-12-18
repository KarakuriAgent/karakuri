package app.hermes.voiceassistant.hermes

import kotlinx.serialization.json.jsonPrimitive
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class HermesJsonRpcCodecTest {

    @Test
    fun `builds wss url from https base url with ticket`() {
        val url = HermesJsonRpcCodec.buildWsUrl(
            "https://hermes.example.com/",
            WsAuthCredential.Ticket("abc+123"),
        )
        assertEquals("wss://hermes.example.com/api/ws?ticket=abc%2B123", url)
    }

    @Test
    fun `canonical session create uses gui source and reasoning key`() {
        val params = HermesJsonRpcCodec.buildCreateSessionParams(
            canonical = true,
            profileName = "bots",
            modelId = "claude-sonnet-4-5",
            providerSlug = "anthropic",
            reasoningEffort = "medium",
            requestId = "sub-1",
        )
        assertEquals("gui", params["source"]?.jsonPrimitive?.content)
        assertEquals("bots", params["profile"]?.jsonPrimitive?.content)
        assertEquals("medium", params["reasoning"]?.jsonPrimitive?.content)
        assertNull(params["reasoning_effort"])
    }

    @Test
    fun `standalone session create omits default profile and uses reasoning_effort`() {
        val params = HermesJsonRpcCodec.buildCreateSessionParams(
            canonical = false,
            profileName = "default",
            modelId = "hermes-agent",
            providerSlug = "",
            reasoningEffort = "high",
        )
        assertEquals("desktop", params["source"]?.jsonPrimitive?.content)
        assertNull(params["profile"])
        assertNull(params["model"])
        assertEquals("high", params["reasoning_effort"]?.jsonPrimitive?.content)
    }

    @Test
    fun `parses gateway ready and message complete events`() {
        val readyRaw = """{"jsonrpc":"2.0","method":"event","params":{"type":"gateway.ready","session_id":"","payload":{"session_authority":true,"heartbeat":true}}}"""
        val frame = HermesJsonRpcCodec.parseIncomingFrame(readyRaw) as HermesJsonRpcCodec.IncomingFrame.GatewayEvent
        val ready = HermesJsonRpcCodec.parseGatewayReady(frame.payload)
        assertTrue(ready.sessionAuthority)
        assertTrue(ready.heartbeat)

        val completeRaw = """{"jsonrpc":"2.0","method":"event","params":{"type":"message.complete","session_id":"s1","payload":{"text":"完了しました","status":"ok"}}}"""
        val completeFrame = HermesJsonRpcCodec.parseIncomingFrame(completeRaw) as HermesJsonRpcCodec.IncomingFrame.GatewayEvent
        val mapped = HermesJsonRpcCodec.mapSessionEvent(completeFrame.type, completeFrame.payload)
        assertEquals(HermesStreamEvent.Complete("完了しました"), mapped)

        val reasoningRaw = """{"jsonrpc":"2.0","method":"event","params":{"type":"reasoning.delta","session_id":"s1","payload":{"delta":"天気を調べる手順を考えています"}}}"""
        val reasoningFrame = HermesJsonRpcCodec.parseIncomingFrame(reasoningRaw) as HermesJsonRpcCodec.IncomingFrame.GatewayEvent
        assertEquals(
            HermesStreamEvent.ReasoningDelta("天気を調べる手順を考えています"),
            HermesJsonRpcCodec.mapSessionEvent(reasoningFrame.type, reasoningFrame.payload),
        )
    }

    @Test
    fun `builds resume params and extracts canonical bot chat id`() {
        val resume = HermesJsonRpcCodec.buildResumeSessionParams(
            sessionId = "sess-bot-123",
            profileName = "bots",
        )
        assertEquals("sess-bot-123", resume["session_id"]?.jsonPrimitive?.content)
        assertEquals("desktop", resume["source"]?.jsonPrimitive?.content)
        assertEquals("bots", resume["profile"]?.jsonPrimitive?.content)
        assertEquals("true", resume["omit_messages"]?.jsonPrimitive?.content)

        val profilesPayload = kotlinx.serialization.json.Json.parseToJsonElement(
            """{"profiles":[{"name":"default","is_default":true,"canonical_session":{"id":"raw-1","resolved_id":"tip-2"}}]}""",
        )
        assertEquals(
            "tip-2",
            HermesJsonRpcCodec.extractCanonicalBotChatIdFromProfiles(profilesPayload, ""),
        )
    }

    @Test
    fun `preserves all origin cookies and separates hermes session cookies`() {
        val (origin, hermes) = HermesHttpClient.parseCookieString(
            "CF_Authorization=cf_jwt_val; __Host-hermes_session_at=at_val; hermes_session_rt=rt_val; custom_cookie=keep_me",
        )
        assertEquals(
            mapOf("CF_Authorization" to "cf_jwt_val", "custom_cookie" to "keep_me"),
            origin,
        )
        assertEquals(
            mapOf("__Host-hermes_session_at" to "at_val", "hermes_session_rt" to "rt_val"),
            hermes,
        )
        assertFalse(hermes.containsKey("CF_Authorization"))
    }
}
