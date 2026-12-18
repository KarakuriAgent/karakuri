package app.hermes.voiceassistant.notification

/**
 * Pure text formatter for mirroring Android notifications to Even G2 HUD.
 */
object NotificationContentFormatter {

    fun formatBody(
        title: CharSequence?,
        text: CharSequence?,
        bigText: CharSequence? = null,
        subText: CharSequence? = null,
        ticker: CharSequence? = null,
    ): String? {
        val cleanTitle = cleanLine(title)
        val cleanBig = cleanMultiline(bigText)
        val cleanText = cleanMultiline(text)
        val cleanSub = cleanLine(subText)
        val cleanTicker = cleanMultiline(ticker)

        val primaryBody = when {
            cleanBig.isNotEmpty() -> cleanBig
            cleanText.isNotEmpty() -> cleanText
            cleanSub.isNotEmpty() -> cleanSub
            cleanTicker.isNotEmpty() -> cleanTicker
            else -> ""
        }

        val combined = when {
            cleanTitle.isNotEmpty() && primaryBody.isNotEmpty() && cleanTitle != primaryBody -> {
                "$cleanTitle\n$primaryBody"
            }
            cleanTitle.isNotEmpty() -> cleanTitle
            primaryBody.isNotEmpty() -> primaryBody
            else -> ""
        }

        return combined.trim().take(400).ifBlank { null }
    }

    private fun cleanLine(raw: CharSequence?): String =
        raw?.toString()
            ?.replace("\r\n", " ")
            ?.replace('\n', ' ')
            ?.replace(Regex("""\s{2,}"""), " ")
            ?.trim()
            .orEmpty()

    private fun cleanMultiline(raw: CharSequence?): String =
        raw?.toString()
            ?.replace("\r\n", "\n")
            ?.replace('\r', '\n')
            ?.lines()
            ?.map { it.trim() }
            ?.filter { it.isNotEmpty() }
            ?.joinToString("\n")
            ?.trim()
            .orEmpty()
}
