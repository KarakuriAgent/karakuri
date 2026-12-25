package app.hermes.voiceassistant.accessibility

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class ScreenReaderTest {
    private val full = UiBounds(0, 0, 900, 1800)
    private val small = UiBounds(0, 0, 100, 100)

    private fun read(vararg nodes: UiNode): ScreenSnapshot {
        val root = UiNode(bounds = full, children = nodes.toList())
        return ScreenReader.read(3, FrontWindow("com.example.memo", "メモ", 900, 1800) { root }, root)
    }

    private fun body(vararg nodes: UiNode) = read(*nodes).text.lines().drop(1)

    @Test
    fun `lists text and numbered elements`() {
        val snapshot = read(
            UiNode(className = "android.widget.Button", description = "戻る", clickable = true, bounds = small),
            UiNode(text = "今日は\n何時に帰る？"),
            UiNode(className = "android.widget.EditText", hint = "メッセージ", editable = true, clickable = true, bounds = small),
            UiNode(className = "android.widget.Button", text = "送信", clickable = true, enabled = false, bounds = small),
            UiNode(className = "android.widget.Switch", text = "通知", checkable = true, checked = true, clickable = true, bounds = small),
        )
        assertEquals(
            """
            画面 s3｜メモ（com.example.memo）
            [s3-1] ボタン「戻る」
            今日は 何時に帰る？
            [s3-2] 入力欄「メッセージ」 値=「」
            [s3-3] ボタン「送信」 無効
            [s3-4] スイッチ「通知」 オン
            """.trimIndent(),
            snapshot.text,
        )
        assertEquals("送信", snapshot.elements.getValue("s3-3").label)
    }

    @Test
    fun `names an element after its inner text without repeating it`() {
        val row = UiNode(
            clickable = true,
            bounds = small,
            children = listOf(
                UiNode(text = "家族"),
                UiNode(children = listOf(UiNode(text = "了解"))),
                UiNode(className = "android.widget.ImageButton", description = "メニュー", clickable = true, bounds = small),
            ),
        )
        assertEquals(listOf("[s3-1] 項目「家族 了解」", "[s3-2] ボタン「メニュー」"), body(row))
    }

    @Test
    fun `describes elements without a name by position and id`() {
        val icon = UiNode(
            className = "android.widget.ImageView",
            clickable = true,
            viewId = "send_button",
            bounds = UiBounds(800, 1700, 900, 1800),
        )
        assertEquals(listOf("[s3-1] ボタン「名前なし（右下、send_button）」"), body(icon))
    }

    @Test
    fun `does not flatten a full screen clickable container`() {
        val container = UiNode(clickable = true, bounds = full, children = listOf(UiNode(text = "1 行目"), UiNode(text = "2 行目")))
        assertEquals(listOf("1 行目", "2 行目"), body(container))
    }

    @Test
    fun `never shows the value of a password field`() {
        val snapshot = read(
            UiNode(text = "himitsu", description = "himitsu", editable = true, password = true, bounds = small),
        )
        assertFalse(snapshot.text.contains("himitsu"))
        assertTrue(snapshot.text.contains("[s3-1] パスワード欄"))
    }

    @Test
    fun `shows where a list can scroll`() {
        val list = UiNode(scrollable = true, canScrollForward = true, bounds = full, children = listOf(UiNode(text = "a")))
        assertEquals(listOf("[s3-1] 一覧 ↓続きあり", "a"), body(list))
    }

    @Test
    fun `keeps long text readable when the name is cut`() {
        val long = "あ".repeat(200)
        val lines = body(UiNode(text = long, clickable = true, bounds = small))
        assertEquals("[s3-1] 項目「${"あ".repeat(80)}…」", lines[0])
        assertEquals(long, lines[1])
    }

    @Test
    fun `stops at the total limit and says so`() {
        val snapshot = read(*Array(100) { UiNode(text = "$it" + "あ".repeat(200)) })
        assertTrue(snapshot.text.length < 6_200)
        assertTrue(snapshot.text.endsWith("（長いので、ここから下は省きました。スクロールすると続きを読めます）"))
    }

    @Test
    fun `says when nothing can be read`() {
        assertEquals(listOf("この画面は文字で読めません"), body())
    }
}
