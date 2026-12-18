package app.hermes.voiceassistant.voice

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class VoicePromptProcessorTest {

    @Test
    fun `decorates first turn with concise voice instructions and end token`() {
        val decorated = VoicePromptProcessor.decorateUserPrompt("今日の天気は？", isFirstTurn = true)
        assertTrue(decorated.contains(VoicePromptProcessor.END_SESSION_TOKEN))
        assertTrue(decorated.contains("要点だけを短く正確に"))
        assertTrue(decorated.contains("今日の天気は？"))
    }

    @Test
    fun `decorates follow-up turns with concise reminder and end token`() {
        val decorated = VoicePromptProcessor.decorateUserPrompt("明日は？", isFirstTurn = false)
        assertTrue(decorated.contains(VoicePromptProcessor.END_SESSION_TOKEN))
        assertTrue(decorated.contains("要点だけを1〜3文程度で短く正確に"))
        assertTrue(decorated.contains("明日は？"))
    }

    @Test
    fun `detects and strips end session token from reply`() {
        val parsed = VoicePromptProcessor.parseReply("どういたしまして！また話しかけてくださいね。 [[END_SESSION]]")
        assertTrue(parsed.shouldEndSession)
        assertEquals("どういたしまして！また話しかけてくださいね。", parsed.displayText)
        assertFalse(parsed.spokenText.contains("END_SESSION"))
    }

    @Test
    fun `does not trigger end session on normal reply and cleans markdown`() {
        val parsed = VoicePromptProcessor.parseReply("明日の東京は **晴れ** です。`24度` の予報です。")
        assertFalse(parsed.shouldEndSession)
        assertEquals("明日の東京は 晴れ です。24度 の予報です。", parsed.spokenText)
    }

    @Test
    fun `splits Japanese text into sentences for synchronized G2 display`() {
        val sentences = VoicePromptProcessor.splitIntoSentences("こんにちは。今日の予定を確認します！何かありますか？")
        assertEquals(
            listOf("こんにちは。", "今日の予定を確認します！", "何かありますか？"),
            sentences,
        )
    }

    @Test
    fun `strips already spoken interim prefix without losing second message`() {
        val interim = "天気の確認は調査担当の仕事ですので、リサーチマンに頼みます。"
        val combined = "$interim\n\n明日の東京の天気は、いまリサーチマンに調べてもらっています。"
        assertEquals(
            "明日の東京の天気は、いまリサーチマンに調べてもらっています。",
            VoicePromptProcessor.stripAlreadySpokenPrefix(combined, listOf(interim)),
        )
        // Separate second segment remains intact
        assertEquals(
            "明日の東京の天気は、いまリサーチマンに調べてもらっています。",
            VoicePromptProcessor.stripAlreadySpokenPrefix(
                "明日の東京の天気は、いまリサーチマンに調べてもらっています。",
                listOf(interim),
            ),
        )
    }

    @Test
    fun `identifies background bot delegation tools`() {
        assertTrue(VoicePromptProcessor.isBackgroundDelegationTool("message_agent"))
        assertTrue(VoicePromptProcessor.isBackgroundDelegationTool("Message Agent"))
        assertFalse(VoicePromptProcessor.isBackgroundDelegationTool("web_search"))
    }
}
