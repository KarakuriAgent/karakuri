package app.hermes.voiceassistant.voice

data class ParsedVoiceReply(
    val displayText: String,
    val spokenText: String,
    val shouldEndSession: Boolean,
)

/**
 * Handles prompt-injected stop detection and text preparation for TTS + Even G2 display.
 */
object VoicePromptProcessor {

    const val END_SESSION_TOKEN = "[[END_SESSION]]"

    private val END_TOKEN_REGEX = Regex("""\[\[?\s*END_SESSION\s*\]?\]""", RegexOption.IGNORE_CASE)
    private val CODE_BLOCK_REGEX = Regex("""```[\s\S]*?```""")
    private val INLINE_CODE_REGEX = Regex("""`([^`]+)`""")
    private val MARKDOWN_LINK_REGEX = Regex("""\[([^\]]+)]\([^)]+\)""")
    private val MARKDOWN_BOLD_ITALIC_REGEX = Regex("""(\*\*|__|~~|\*)""")
    private val HEADING_REGEX = Regex("""(?m)^#{1,6}\s+""")
    private val MULTI_SPACE_REGEX = Regex("""[ \t]{2,}""")

    fun decorateUserPrompt(utterance: String, isFirstTurn: Boolean): String {
        val clean = utterance.trim()
        return if (isFirstTurn) {
            """
            |[音声チャットモード]
            |あなたはユーザーと音声で会話しています。
            |- 詳しい説明・前置き・補足・長文の列挙は省き、結論と要点だけを短く正確に伝えてください（原則1〜3文程度、自然な話し言葉で）。
            |- 詳細が必要な場合は、ユーザーから詳しく聞かれたときだけ答えてください。
            |- 他のエージェントから長い結果が届いた場合も、音声向けに要点だけ簡潔にまとめて伝えてください。
            |- Markdown記号・箇条書き記号・URLの読み上げは避けてください。
            |- ユーザーが会話を終了する意図（「ストップ」「終わり」「もう大丈夫」「ありがとう、バイバイ」「おやすみ」など）を示した場合は、短い締めの返答の末尾に必ず $END_SESSION_TOKEN を付けてください。会話を続ける場合は絶対に付けないでください。
            |
            |ユーザー: $clean
            """.trimMargin()
        } else {
            """
            |[音声チャット継続中: 詳しい説明や前置きは省き、結論と要点だけを1〜3文程度で短く正確に返答してください（終了意図がある場合のみ末尾に $END_SESSION_TOKEN を付与）]
            |$clean
            """.trimMargin()
        }
    }

    fun parseReply(rawText: String): ParsedVoiceReply {
        val shouldEnd = END_TOKEN_REGEX.containsMatchIn(rawText)
        val stripped = END_TOKEN_REGEX.replace(rawText, "").trim()
        val spoken = cleanForSpeechAndHud(stripped)
        return ParsedVoiceReply(
            displayText = stripped,
            spokenText = spoken,
            shouldEndSession = shouldEnd,
        )
    }

    /**
     * Strips interim segments that were already spoken earlier in the same turn so
     * message.complete never reads the first segment twice (handles both split and
     * concatenated server implementations).
     */
    fun stripAlreadySpokenPrefix(fullText: String, spokenInterims: List<String>): String {
        var remaining = fullText.trim()
        for (interim in spokenInterims) {
            val cleanInterim = interim.trim()
            if (cleanInterim.isEmpty()) continue
            if (remaining.startsWith(cleanInterim)) {
                remaining = remaining.removePrefix(cleanInterim).trim()
            }
        }
        return remaining
    }

    fun isBackgroundDelegationTool(toolName: String): Boolean {
        val lower = toolName.lowercase()
        return lower.contains("message_agent") ||
            lower.contains("message agent") ||
            lower.contains("delegate") ||
            lower.contains("background") ||
            lower.contains("subagent")
    }

    fun cleanForSpeechAndHud(text: String): String {
        return text
            .replace(CODE_BLOCK_REGEX, "（コード省略）")
            .replace(MARKDOWN_LINK_REGEX, "$1")
            .replace(INLINE_CODE_REGEX, "$1")
            .replace(HEADING_REGEX, "")
            .replace(MARKDOWN_BOLD_ITALIC_REGEX, "")
            .replace(MULTI_SPACE_REGEX, " ")
            .trim()
    }

    /**
     * Splits text into natural spoken sentences for TTS + synchronized Even G2 HUD updates.
     */
    fun splitIntoSentences(text: String, maxChunkLength: Int = 55): List<String> {
        val normalized = text.replace("\r\n", "\n").replace('\r', '\n').trim()
        if (normalized.isEmpty()) return emptyList()

        val rawSentences = ArrayList<String>()
        val buf = StringBuilder()

        for (i in normalized.indices) {
            val ch = normalized[i]
            if (ch == '\n') {
                val s = buf.toString().trim()
                if (s.isNotEmpty()) rawSentences.add(s)
                buf.clear()
                continue
            }
            buf.append(ch)
            val isSentenceEnd = ch == '。' || ch == '！' || ch == '？' ||
                ((ch == '.' || ch == '!' || ch == '?') &&
                    (i + 1 >= normalized.length || normalized[i + 1].isWhitespace()))
            if (isSentenceEnd) {
                val s = buf.toString().trim()
                if (s.isNotEmpty()) rawSentences.add(s)
                buf.clear()
            }
        }
        val tail = buf.toString().trim()
        if (tail.isNotEmpty()) rawSentences.add(tail)

        // Sub-split overly long sentences on Japanese commas for tighter G2 HUD sync
        val result = ArrayList<String>()
        for (sentence in rawSentences) {
            if (sentence.length <= maxChunkLength) {
                result.add(sentence)
            } else {
                val subBuf = StringBuilder()
                for (ch in sentence) {
                    subBuf.append(ch)
                    if ((ch == '、' || ch == ',') && subBuf.length >= maxChunkLength / 2) {
                        val part = subBuf.toString().trim()
                        if (part.isNotEmpty()) result.add(part)
                        subBuf.clear()
                    }
                }
                val rem = subBuf.toString().trim()
                if (rem.isNotEmpty()) result.add(rem)
            }
        }
        return result
    }
}
