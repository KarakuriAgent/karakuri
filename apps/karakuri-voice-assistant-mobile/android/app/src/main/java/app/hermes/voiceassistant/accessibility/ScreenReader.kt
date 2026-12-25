package app.hermes.voiceassistant.accessibility

/** 番号を付けた要素。操作するときに、同じ要素を今の画面から探し直す手がかりになる */
data class ScreenElement(
    val ref: String,
    val label: String,
    val node: UiNode,
)

data class ScreenSnapshot(
    val id: Int,
    val packageName: String,
    val text: String,
    val elements: Map<String, ScreenElement>,
)

/** 要素の木を、モデルが読む一覧にする */
object ScreenReader {
    private const val MAX_LABEL_CHARS = 80
    private const val MAX_LINE_CHARS = 1_000
    private const val MAX_TOTAL_CHARS = 6_000
    private const val PASSWORD_LABEL = "パスワード欄"
    private val SPACES = Regex("\\s+")

    fun read(id: Int, window: FrontWindow, root: UiNode?): ScreenSnapshot {
        val header = "画面 s$id｜${clean(window.label)}（${window.packageName}）"
        val builder = Builder(id, window)
        if (root != null) builder.visit(root)
        val body = when {
            builder.lines.isEmpty() -> "この画面は文字で読めません"
            builder.truncated -> builder.lines.joinToString("\n") + "\n（長いので、ここから下は省きました。スクロールすると続きを読めます）"
            else -> builder.lines.joinToString("\n")
        }
        return ScreenSnapshot(id, window.packageName, "$header\n$body", builder.elements)
    }

    private fun clean(raw: String): String = raw.replace(SPACES, " ").trim()

    private fun cut(text: String, max: Int): String = if (text.length <= max) text else text.take(max) + "…"

    private class Builder(private val id: Int, private val window: FrontWindow) {
        val lines = mutableListOf<String>()
        val elements = LinkedHashMap<String, ScreenElement>()
        var truncated = false
            private set
        private var chars = 0

        fun visit(node: UiNode) {
            if (truncated) return
            when {
                node.password -> element(node, PASSWORD_LABEL, "", PASSWORD_LABEL)
                node.editable -> {
                    val label = clean(node.description).ifEmpty { clean(node.hint) }.ifEmpty { unnamed(node) }
                    val value = clean(node.text)
                    element(node, label, " 値=「${cut(value, MAX_LINE_CHARS)}」", "入力欄")
                }
                isTarget(node) && !isContainer(node) -> target(node)
                else -> {
                    if (node.scrollable) {
                        val label = clean(node.description).ifEmpty { "一覧" }
                        val more = buildString {
                            if (node.canScrollBackward) append(" ↑前あり")
                            if (node.canScrollForward) append(" ↓続きあり")
                        }
                        element(node, label, more, "一覧")
                    }
                    ownText(node).takeIf { it.isNotEmpty() }?.let { line(cut(it, MAX_LINE_CHARS)) }
                    node.children.forEach(::visit)
                }
            }
        }

        private fun target(node: UiNode) {
            val own = clean(node.description).ifEmpty { clean(node.text) }
            val full = own.ifEmpty { clean(innerTexts(node).joinToString(" ")) }
            element(node, full.ifEmpty { unnamed(node) }, "", kind(node))
            // 名前に収まらない文章は、読めるように続けて出す
            if (full.length > MAX_LABEL_CHARS) line(cut(full, MAX_LINE_CHARS))
            visitTargets(node)
        }

        /** 押せる要素の中にある、別の押せる要素だけを出す。文字は親の名前に使った */
        private fun visitTargets(node: UiNode) {
            for (child in node.children) {
                if (isSeparate(child)) visit(child) else visitTargets(child)
            }
        }

        private fun innerTexts(node: UiNode): List<String> = node.children.flatMap { child ->
            if (isSeparate(child)) {
                emptyList()
            } else {
                val own = ownText(child)
                (if (own.isEmpty()) emptyList() else listOf(own)) + innerTexts(child)
            }
        }

        private fun isTarget(node: UiNode) = node.clickable || node.longClickable || node.checkable

        private fun isSeparate(node: UiNode) = isTarget(node) || node.editable || node.password || node.scrollable

        /** 画面の大半を覆う、名前のない入れ物は、押す対象とみなさない。中の文字が 1 行に潰れるため */
        private fun isContainer(node: UiNode): Boolean =
            node.children.isNotEmpty() && ownText(node).isEmpty() && !node.checkable &&
                node.bounds.area * 2 > window.width.toLong() * window.height

        private fun ownText(node: UiNode) = clean(node.text).ifEmpty { clean(node.description) }

        private fun kind(node: UiNode): String {
            val name = node.className.substringAfterLast('.')
            return when {
                name.contains("Switch") || name.contains("ToggleButton") -> "スイッチ"
                name.contains("RadioButton") -> "選択肢"
                node.checkable -> "チェック"
                name.contains("Button") || name.contains("Image") -> "ボタン"
                else -> "項目"
            }
        }

        private fun unnamed(node: UiNode): String {
            val x = node.bounds.centerX * 3 / window.width.coerceAtLeast(1)
            val y = node.bounds.centerY * 3 / window.height.coerceAtLeast(1)
            val horizontal = if (x <= 0) "左" else if (x == 1) "中央" else "右"
            val vertical = if (y <= 0) "上" else if (y == 1) "中央" else "下"
            val position = if (horizontal == vertical) horizontal else horizontal + vertical
            return "名前なし（$position${if (node.viewId.isEmpty()) "" else "、${clean(node.viewId)}"}）"
        }

        private fun element(node: UiNode, name: String, extra: String, kind: String) {
            val label = cut(name, MAX_LABEL_CHARS)
            val ref = "s$id-${elements.size + 1}"
            val state = buildString {
                if (node.checkable) append(if (node.checked) " オン" else " オフ")
                if (node.selected) append(" 選択中")
                if (!node.enabled) append(" 無効")
            }
            val shown = if (label == kind) label else "$kind「$label」"
            if (line("[$ref] $shown$extra$state")) elements[ref] = ScreenElement(ref, label, node)
        }

        private fun line(text: String): Boolean {
            if (truncated) return false
            // 同じ文字を持つ入れ子が続くアプリがある
            if (lines.lastOrNull() == text) return false
            if (chars + text.length > MAX_TOTAL_CHARS) {
                truncated = true
                return false
            }
            lines += text
            chars += text.length + 1
            return true
        }
    }
}
