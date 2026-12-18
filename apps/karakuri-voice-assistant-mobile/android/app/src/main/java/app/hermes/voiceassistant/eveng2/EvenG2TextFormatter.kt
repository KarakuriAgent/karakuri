package app.hermes.voiceassistant.eveng2

/**
 * Formats Japanese/English text cleanly for Even Realities G2's EvenHub 576x288 display.
 */
object EvenG2TextFormatter {

    const val MAX_VISUAL_COLUMNS = 44
    const val MAX_VISIBLE_LINES = 7

    fun maxVisualColumnsFor(layout: EvenG2DisplayLayout): Int {
        val norm = layout.normalized()
        val effectiveWidth = (norm.width - norm.padding * 2).coerceAtLeast(80)
        return ((effectiveWidth * MAX_VISUAL_COLUMNS) / EvenG2DisplayLayout.CANVAS_WIDTH)
            .coerceIn(10, MAX_VISUAL_COLUMNS)
    }

    fun maxVisibleLinesFor(layout: EvenG2DisplayLayout): Int {
        val norm = layout.normalized()
        val effectiveHeight = (norm.height - norm.padding * 2).coerceAtLeast(40)
        return ((effectiveHeight * MAX_VISIBLE_LINES) / EvenG2DisplayLayout.CANVAS_HEIGHT)
            .coerceIn(2, MAX_VISIBLE_LINES)
    }

    fun visualWidth(ch: Char): Int {
        val code = ch.code
        return when {
            code in 0x20..0x7E -> 1
            code in 0xFF61..0xFF9F -> 1 // Half-width Katakana
            else -> 2 // Full-width CJK / Japanese / Emoji
        }
    }

    fun wrapLines(text: String, maxCols: Int = MAX_VISUAL_COLUMNS): List<String> {
        val cleaned = text.replace("\r\n", "\n").replace('\r', '\n').trim()
        if (cleaned.isEmpty()) return listOf(" ")

        val result = ArrayList<String>()
        for (rawParagraph in cleaned.split('\n')) {
            val paragraph = rawParagraph.trim()
            if (paragraph.isEmpty()) continue
            val current = StringBuilder()
            var cols = 0
            for (ch in paragraph) {
                val w = visualWidth(ch)
                if (cols + w > maxCols && current.isNotEmpty()) {
                    val lastSpace = current.lastIndexOf(' ')
                    if (w == 1 && ch != ' ' && lastSpace > current.length / 2) {
                        result.add(current.substring(0, lastSpace).trimEnd())
                        val tail = current.substring(lastSpace + 1)
                        current.clear()
                        current.append(tail)
                        cols = tail.sumOf { visualWidth(it) }
                    } else {
                        result.add(current.toString().trimEnd())
                        current.clear()
                        cols = 0
                    }
                }
                if (!(current.isEmpty() && ch == ' ')) {
                    current.append(ch)
                    cols += w
                }
            }
            if (current.isNotEmpty()) {
                result.add(current.toString().trimEnd())
            }
        }
        return result.ifEmpty { listOf(" ") }
    }

    /**
     * Formats header + body for EvenHub text-container display.
     * When [followTail] is true (live streaming of reasoning/delta/STT), keeps the header on line 1
     * and shows the latest tail lines so newly arriving text always stays visible on screen.
     */
    fun formatHudText(
        body: String,
        header: String? = null,
        followTail: Boolean = false,
        layout: EvenG2DisplayLayout = EvenG2DisplayLayout.DEFAULT,
    ): String {
        val maxCols = maxVisualColumnsFor(layout)
        val maxLines = maxVisibleLinesFor(layout)
        val bodyLines = wrapLines(body, maxCols)
        val hasHeader = !header.isNullOrBlank()
        val bodyQuota = if (hasHeader) (maxLines - 1).coerceAtLeast(1) else maxLines
        val visibleBody = if (followTail && bodyLines.size > bodyQuota) {
            bodyLines.takeLast(bodyQuota)
        } else {
            bodyLines.take(bodyQuota)
        }

        val lines = ArrayList<String>(maxLines)
        if (hasHeader) {
            lines.add("[$header]")
        }
        lines.addAll(visibleBody)
        return lines.joinToString("\n").ifBlank { " " }
    }
}
