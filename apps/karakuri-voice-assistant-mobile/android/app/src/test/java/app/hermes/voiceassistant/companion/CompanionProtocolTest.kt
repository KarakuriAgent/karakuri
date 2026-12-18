package app.hermes.voiceassistant.companion

import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class CompanionProtocolTest {

    @Test
    fun `builds WebSocket node URL cleanly from HTTP or HTTPS base URL`() {
        assertEquals(
            "wss://bridge.example.com/ws/node",
            CompanionProtocol.buildBridgeWsUrl("https://bridge.example.com/"),
        )
        assertEquals(
            "ws://192.168.1.10:8765/ws/node?token=abc%20123",
            CompanionProtocol.buildBridgeWsUrl("http://192.168.1.10:8765", "abc 123"),
        )
        assertEquals(
            "wss://bridge.example.com/ws/node",
            CompanionProtocol.buildBridgeWsUrl("wss://bridge.example.com/ws/node"),
        )
        assertEquals(
            "wss://hermes.example.com/mobile-bridge/ws/node",
            CompanionProtocol.buildBridgeWsUrl("https://hermes.example.com/mobile-bridge"),
        )
    }

    @Test
    fun `parses incoming device notify frame cleanly`() {
        val raw = """
            {
              "jsonrpc": "2.0",
              "method": "device.notify",
              "params": {
                "event_id": 42,
                "profile": "robo-kanon",
                "profile_label": "ロボ花音",
                "session_id": "sess-99",
                "title": "定時通知",
                "body": "16時の会議、あと10分だよ。",
                "spoken_text": "16時の会議、あと10分だよ。",
                "priority": "urgent",
                "channels": ["android_notification", "even_g2", "earphone_tts"],
                "reply_window_sec": 30,
                "expect_reply": true
              }
            }
        """.trimIndent()

        val frame = CompanionProtocol.parseIncomingFrame(raw)
        assertTrue(frame is CompanionIncomingFrame.Notify)
        val notif = (frame as CompanionIncomingFrame.Notify).notification
        assertEquals(42L, notif.eventId)
        assertEquals("robo-kanon", notif.profile)
        assertEquals("ロボ花音", notif.profileLabel)
        assertEquals("sess-99", notif.sessionId)
        assertTrue(notif.isUrgent)
        assertTrue(notif.wantsEvenG2)
        assertTrue(notif.wantsEarphoneTts)
        assertEquals(30, notif.replyWindowSec)
    }

    @Test
    fun `parses incoming tool invoke frame and builds result`() {
        val raw = """
            {
              "jsonrpc": "2.0",
              "id": "tool-123",
              "method": "tool.invoke",
              "params": {
                "tool": "android_set_timer",
                "caller_profile": "robo-kanon",
                "arguments": { "seconds": 180, "label": "カップ麺" },
                "timeout_ms": 15000
              }
            }
        """.trimIndent()

        val frame = CompanionProtocol.parseIncomingFrame(raw)
        assertTrue(frame is CompanionIncomingFrame.ToolInvoke)
        val call = (frame as CompanionIncomingFrame.ToolInvoke).call
        assertEquals("android_set_timer", call.toolName)
        assertEquals("robo-kanon", call.callerProfile)
        assertEquals(180, call.arguments["seconds"]?.jsonPrimitive?.int)
        assertEquals(15_000L, call.timeoutMs)

        val responseJson = CompanionProtocol.buildRpcResult(
            id = call.callId,
            result = buildJsonObject { put("ok", true) },
        )
        assertTrue(responseJson.contains("\"id\":\"tool-123\""))
        assertTrue(responseJson.contains("\"ok\":true"))
    }

    @Test
    fun `normalizes default and main profile names`() {
        assertEquals("", CompanionProtocol.normalizeProfile("default"))
        assertEquals("", CompanionProtocol.normalizeProfile("__main__"))
        assertEquals("robo-kanon", CompanionProtocol.normalizeProfile(" robo-kanon "))

        val silentNotif = CompanionNotification(
            body = "silent",
            channels = listOf("android_notification"),
        )
        assertFalse(silentNotif.wantsEvenG2)
        assertFalse(silentNotif.wantsEarphoneTts)
    }
}
