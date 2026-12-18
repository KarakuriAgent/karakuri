package app.hermes.voiceassistant.notification

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Test

class NotificationContentFormatterTest {

    @Test
    fun `prefers bigText over short text and combines cleanly with title`() {
        val result = NotificationContentFormatter.formatBody(
            title = "田中太郎",
            text = "明日の件ですが...",
            bigText = "明日の件ですが\n10時に駅前でお願いします。",
        )
        assertEquals("田中太郎\n明日の件ですが\n10時に駅前でお願いします。", result)
    }

    @Test
    fun `deduplicates when title and body are identical`() {
        val result = NotificationContentFormatter.formatBody(
            title = "新着メッセージ",
            text = "新着メッセージ",
        )
        assertEquals("新着メッセージ", result)
    }

    @Test
    fun `falls back to subText or ticker and returns null when empty`() {
        assertEquals(
            "リマインダー",
            NotificationContentFormatter.formatBody(title = null, text = "", ticker = "リマインダー"),
        )
        assertNull(
            NotificationContentFormatter.formatBody(title = "  ", text = "\n", bigText = null),
        )
    }
}
