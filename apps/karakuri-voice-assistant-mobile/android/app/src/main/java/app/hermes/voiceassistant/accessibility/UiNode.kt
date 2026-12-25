package app.hermes.voiceassistant.accessibility

data class UiBounds(val left: Int, val top: Int, val right: Int, val bottom: Int) {
    val width: Int get() = (right - left).coerceAtLeast(0)
    val height: Int get() = (bottom - top).coerceAtLeast(0)
    val centerX: Int get() = left + width / 2
    val centerY: Int get() = top + height / 2
    val area: Long get() = width.toLong() * height
    val center: UiPoint get() = UiPoint(centerX, centerY)
}

data class UiPoint(val x: Int, val y: Int)

/** 指 1 本の動き */
data class UiStroke(val from: UiPoint, val to: UiPoint)

/** AccessibilityNodeInfo の写し。Android の型に触れずに [ScreenReader] を試せるようにする */
data class UiNode(
    val className: String = "",
    val text: String = "",
    val description: String = "",
    val hint: String = "",
    /** `パッケージ:id/名前` の名前の部分 */
    val viewId: String = "",
    val bounds: UiBounds = UiBounds(0, 0, 0, 0),
    val clickable: Boolean = false,
    val longClickable: Boolean = false,
    val editable: Boolean = false,
    val scrollable: Boolean = false,
    val canScrollForward: Boolean = false,
    val canScrollBackward: Boolean = false,
    val checkable: Boolean = false,
    val checked: Boolean = false,
    val selected: Boolean = false,
    val enabled: Boolean = true,
    val password: Boolean = false,
    val children: List<UiNode> = emptyList(),
    /** 操作するときに使う、元の要素。中身は [ScreenPort] だけが知っている */
    val handle: Any? = null,
)

/** 前面のウィンドウ。中身は [root] を呼ぶまで読まない */
class FrontWindow(
    val packageName: String,
    val label: String,
    val width: Int,
    val height: Int,
    val root: () -> UiNode?,
)
