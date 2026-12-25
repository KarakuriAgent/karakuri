package app.hermes.voiceassistant.accessibility

import app.hermes.voiceassistant.data.AppSettings
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.delay
import kotlinx.coroutines.test.runTest
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

private const val OWN = "app.karakuri.voiceassistant"
private const val MEMO = "com.example.memo"
private const val BANK = "com.example.bank"
private const val SETTINGS = "com.android.settings"

private class FakePort : ScreenPort {
    var enabled = true
    var unlocked = true
    var settings = AppSettings(androidToolPackages = setOf(MEMO))
    var frontPackage = MEMO
    var content = "本文"
    var rootReads = 0
    var urlTarget: String? = MEMO
    var launchMoves = true
    var notificationList: List<NotificationEntry>? = emptyList()
    val actions = mutableListOf<String>()
    var running = 0
    var maxRunning = 0

    private val apps = listOf(
        AppEntry(MEMO, "メモ"),
        AppEntry("com.example.memo2", "メモ帳"),
        AppEntry(BANK, "銀行"),
        AppEntry(SETTINGS, "設定"),
    )

    override fun isServiceEnabled() = enabled
    override fun isUnlocked() = unlocked
    override fun access() = AppAccess(settings, OWN)
    override fun front() = FrontWindow(frontPackage, appLabel(frontPackage), 900, 1800) {
        rootReads++
        UiNode(children = listOf(UiNode(text = content)) + nodes)
    }

    var nodes = emptyList<UiNode>()
    var clickWorks = true
    var covered = false
    var canUnlock = true
    var size = UiBounds(0, 0, 900, 1800)
    var visible = setOf(MEMO)
    var onPoint: () -> Unit = {}
    val strokes = mutableListOf<UiStroke>()

    override suspend fun unlock(): Boolean {
        actions += "unlock"
        unlocked = canUnlock
        return canUnlock
    }

    override fun touched() = Unit
    override fun screenSize() = size
    var voiceUiHidden = false
    var hides = 0
    override suspend fun hideVoiceUi() {
        voiceUiHidden = true
        hides++
    }

    override fun showVoiceUi() {
        voiceUiHidden = false
    }

    override suspend fun point(cue: PointerCue) = onPoint()
    override fun click(node: UiNode, long: Boolean): Boolean {
        if (clickWorks) actions += (if (long) "long " else "click ") + node.text + " " + node.bounds.top
        return clickWorks
    }

    override suspend fun setText(node: UiNode, text: String): Boolean {
        actions += "set $text"
        return true
    }

    override fun pressEnter(node: UiNode): Boolean {
        actions += "enter"
        return true
    }

    override fun scroll(node: UiNode, direction: ScrollDirection): Boolean {
        actions += "scroll ${direction.wireName}"
        return true
    }

    override fun coveredBy(at: UiPoint, packageName: String) = if (covered) "通話" else null
    override suspend fun gesture(strokes: List<UiStroke>, durationMs: Long): Boolean {
        actions += "gesture"
        this.strokes += strokes
        return true
    }

    override fun visibleApps() = visible
    override suspend fun screenshot() = Screenshot(450, 900, 900, 1800, "QUJD")

    override fun navigate(action: NavigateAction): Boolean {
        actions += action.wireName
        return true
    }

    override suspend fun settle() {
        running++
        maxRunning = maxOf(maxRunning, running)
        delay(100)
        running--
    }

    override fun launchableApps() = apps
    override fun launch(packageName: String): Boolean {
        actions += "launch $packageName"
        if (launchMoves) frontPackage = packageName
        return true
    }

    override fun appLabel(packageName: String) = apps.firstOrNull { it.packageName == packageName }?.label ?: packageName
    override fun resolveUrl(url: String) = urlTarget
    override fun openUrl(url: String, packageName: String): Boolean {
        actions += "url $url"
        frontPackage = packageName
        return true
    }

    override fun notifications() = notificationList

    fun lift(vararg switches: AndroidToolSwitch) {
        settings = settings.copy(androidToolSwitches = switches.toSet())
    }
}

class ScreenControllerTest {
    private val port = FakePort()
    private val controller = ScreenController(port)

    @Test
    fun `reads a selected app`() = runTest {
        val result = controller.readScreen()
        assertTrue(result.ok)
        assertEquals("画面 s1｜メモ（$MEMO）\n本文", result.text)
    }

    @Test
    fun `does not touch the content of an app that is not selected`() = runTest {
        port.frontPackage = BANK
        val result = controller.readScreen()
        assertFalse(result.ok)
        assertTrue(result.text.contains("銀行"))
        assertEquals(0, port.rootReads)
    }

    @Test
    fun `each switch lifts only its own restriction`() = runTest {
        val targets = mapOf(
            AndroidToolSwitch.ALL_APPS to BANK,
            AndroidToolSwitch.SYSTEM_SCREENS to SETTINGS,
            AndroidToolSwitch.KARAKURI_APPS to AppAccess.KARAKURI_MOBILE_PACKAGE,
        )
        for (switch in targets.keys) {
            port.lift(switch)
            for ((needed, packageName) in targets) {
                port.frontPackage = packageName
                assertEquals(needed == switch, controller.readScreen().ok, "$switch / $packageName")
            }
        }
    }

    @Test
    fun `selecting a system or karakuri app does not lift its restriction`() = runTest {
        port.settings = AppSettings(androidToolPackages = setOf(SETTINGS, OWN))
        for (packageName in listOf(SETTINGS, OWN)) {
            port.frontPackage = packageName
            assertFalse(controller.readScreen().ok)
        }
    }

    @Test
    fun `does nothing while locked or disabled`() = runTest {
        port.unlocked = false
        assertFalse(controller.openApp("メモ").ok)
        assertFalse(controller.readNotifications().ok)
        port.unlocked = true
        port.enabled = false
        assertFalse(controller.openApp("メモ").ok)
        assertTrue(port.actions.isEmpty())
        assertEquals(0, port.rootReads)
    }

    @Test
    fun `opens an app by exact name before partial matches`() = runTest {
        port.lift(AndroidToolSwitch.ALL_APPS)
        assertTrue(controller.openApp("ﾒﾓ").ok)
        assertEquals(listOf("launch $MEMO"), port.actions)
    }

    @Test
    fun `refuses to open an app that is not selected`() = runTest {
        assertFalse(controller.openApp("銀行").ok)
        assertFalse(controller.openApp("設定").ok)
        val unknown = controller.openApp("地図")
        assertTrue(unknown.text.contains(MEMO))
        assertFalse(unknown.text.contains(BANK))
        assertTrue(port.actions.isEmpty())
    }

    @Test
    fun `reports when the app does not come to the front`() = runTest {
        port.launchMoves = false
        port.frontPackage = BANK
        val result = controller.openApp(MEMO)
        assertFalse(result.ok)
        assertTrue(result.text.contains("前面に出ませんでした"))
    }

    @Test
    fun `opens links only in selected apps and only with safe schemes`() = runTest {
        assertTrue(controller.openUrl("https://example.com/").ok)
        port.actions.clear()
        for (url in listOf("intent://x#Intent;end", "INTENT:x", "file:///sdcard/a", "content://a", "javascript:alert(1)", "example.com")) {
            assertFalse(controller.openUrl(url).ok, url)
        }
        port.urlTarget = BANK
        assertFalse(controller.openUrl("https://example.com/").ok)
        port.urlTarget = null
        assertFalse(controller.openUrl("https://example.com/").ok)
        assertTrue(port.actions.isEmpty())
    }

    @Test
    fun `system panels need the system switch but home does not`() = runTest {
        assertFalse(controller.navigate(NavigateAction.NOTIFICATIONS).ok)
        assertFalse(controller.navigate(NavigateAction.RECENTS).ok)
        assertTrue(controller.navigate(NavigateAction.HOME).ok)
        port.frontPackage = BANK
        assertFalse(controller.navigate(NavigateAction.BACK).ok)
        assertEquals(listOf("home"), port.actions)
    }

    @Test
    fun `waits until the text appears`() = runTest {
        val waiting = async { controller.waitFor("完了", 10) }
        delay(1_200)
        port.content = "処理が完了しました"
        assertTrue(waiting.await().text.endsWith("処理が完了しました"))
        assertTrue(testScheduler.currentTime < 3_000)
        // アプリの名前は、待っている文字に数えない
        assertTrue(controller.waitFor("メモ", 1).text.contains("出ませんでした"))
    }

    @Test
    fun `runs one call at a time`() = runTest {
        List(3) { async { controller.navigate(NavigateAction.HOME) } }.awaitAll()
        assertEquals(1, port.maxRunning)
    }

    @Test
    fun `shows notifications of selected apps only`() = runTest {
        port.notificationList = listOf(
            NotificationEntry(MEMO, "メモ", "買い物\n牛乳", "12/25 10:00"),
            NotificationEntry(BANK, "銀行", "残高", "12/25 09:00"),
        )
        assertEquals("12/25 10:00 メモ：買い物 牛乳", controller.readNotifications().text)
        port.notificationList = null
        assertFalse(controller.readNotifications().ok)
    }

    private fun button(text: String, top: Int = 0) =
        UiNode(className = "android.widget.Button", text = text, clickable = true, bounds = UiBounds(0, top, 100, top + 50))

    private val field = UiNode(className = "android.widget.EditText", hint = "本文", editable = true, bounds = UiBounds(0, 0, 100, 50))

    @Test
    fun `taps the element that was shown and returns the new screen`() = runTest {
        port.nodes = listOf(button("保存"))
        controller.readScreen()
        val result = controller.tap(MEMO, "s1-1", "保存", false)
        assertTrue(result.ok)
        assertTrue(result.text.startsWith("画面 s2"))
        assertTrue(controller.tap(MEMO, "s2-1", "保存", true).ok)
        assertEquals(listOf("click 保存 0", "long 保存 0"), port.actions)
    }

    @Test
    fun `accepts the app name in place of the package name`() = runTest {
        port.nodes = listOf(button("保存"))
        controller.readScreen()
        assertTrue(controller.tap("メモ", "s1-1", "保存", false).ok)
        assertEquals(listOf("click 保存 0"), port.actions)
        // ほかのアプリの名前なら、この画面の番号では押さない
        port.actions.clear()
        port.lift(AndroidToolSwitch.ALL_APPS)
        assertFalse(controller.tap("銀行", "s2-1", "保存", false).ok)
        assertFalse(port.actions.any { it.startsWith("click") })
    }

    @Test
    fun `does not tap when the name differs unless allowed`() = runTest {
        port.nodes = listOf(button("購入"))
        controller.readScreen()
        assertFalse(controller.tap(MEMO, "s1-1", "戻る", false).ok)
        assertFalse(controller.tap(MEMO, "s9-1", "購入", false).ok)
        assertTrue(port.actions.isEmpty())
        port.lift(AndroidToolSwitch.LABEL_MISMATCH)
        port.settings = port.settings.copy(androidToolPackages = setOf(MEMO))
        assertTrue(controller.tap(MEMO, "s1-1", "戻る", false).ok)
    }

    @Test
    fun `does not tap when the button changes while the cursor moves`() = runTest {
        port.nodes = listOf(button("保存"))
        controller.readScreen()
        port.onPoint = { port.nodes = listOf(button("削除")) }
        assertFalse(controller.tap(MEMO, "s1-1", "保存", false).ok)
        assertTrue(port.actions.isEmpty())
    }

    @Test
    fun `follows a unique button that moved but not one of many`() = runTest {
        port.nodes = listOf(button("送信", 0))
        controller.readScreen()
        port.nodes = listOf(button("送信", 300))
        assertTrue(controller.tap(MEMO, "s1-1", "送信", false).ok)
        assertEquals(listOf("click 送信 300"), port.actions)

        port.actions.clear()
        port.nodes = listOf(UiNode(text = "A"), button("いいね", 0), UiNode(text = "B"), button("いいね", 100))
        val ref = controller.readScreen().text.lines().first { it.contains("いいね") }.substringAfter('[').substringBefore(']')
        // 1 行ずれて、同じ位置に別の行のボタンが来た
        port.nodes = listOf(UiNode(text = "B"), button("いいね", 0), UiNode(text = "C"), button("いいね", 100))
        assertFalse(controller.tap(MEMO, ref, "いいね", false).ok)
        assertTrue(port.actions.isEmpty())
    }

    @Test
    fun `does not send from a different screen with the same button`() = runTest {
        port.nodes = listOf(UiNode(text = "家族"), UiNode(text = "何時に帰る？"), button("送信"))
        controller.readScreen()
        port.content = "別の会話"
        port.nodes = listOf(UiNode(text = "上司"), UiNode(text = "資料は？"), button("送信"))
        assertFalse(controller.tap(MEMO, "s1-1", "送信", false).ok)
        assertTrue(port.actions.isEmpty())
    }

    @Test
    fun `brings the app back after an approval in another app`() = runTest {
        port.nodes = listOf(button("保存"))
        controller.readScreen()
        port.frontPackage = AppAccess.KARAKURI_MOBILE_PACKAGE
        assertTrue(controller.tap(MEMO, "s1-1", "保存", false).ok)
        assertEquals(listOf("launch $MEMO", "click 保存 0"), port.actions)
    }

    @Test
    fun `falls back to a gesture only when nothing covers the button`() = runTest {
        port.nodes = listOf(button("保存"))
        port.clickWorks = false
        port.covered = true
        controller.readScreen()
        assertFalse(controller.tap(MEMO, "s1-1", "保存", false).ok)
        assertTrue(port.actions.isEmpty())
        port.covered = false
        assertTrue(controller.tap(MEMO, "s1-1", "保存", false).ok)
        assertEquals(listOf("gesture"), port.actions)
    }

    @Test
    fun `types text and presses enter only when asked`() = runTest {
        port.nodes = listOf(field)
        controller.readScreen()
        val typed = controller.inputText(MEMO, "s1-1", "本文", "ひみつの文", false)
        assertTrue(typed.ok)
        // 入力した文章は、端末の記録に残さない
        assertFalse(typed.summary.contains("ひみつ"))
        assertTrue(controller.inputText(MEMO, "s1-1", "本文", "b", true).ok)
        assertEquals(listOf("set ひみつの文", "set b", "enter"), port.actions)
    }

    @Test
    fun `password fields need their own switch`() = runTest {
        port.nodes = listOf(field.copy(password = true))
        controller.readScreen()
        assertFalse(controller.inputText(MEMO, "s1-1", "パスワード欄", "x", false).ok)
        assertTrue(port.actions.isEmpty())
        port.lift(AndroidToolSwitch.PASSWORD_INPUT)
        assertTrue(controller.inputText(MEMO, "s1-1", "パスワード欄", "x", false).ok)
    }

    @Test
    fun `scrolls a list`() = runTest {
        port.nodes = listOf(UiNode(scrollable = true, bounds = UiBounds(0, 0, 900, 1000)))
        controller.readScreen()
        assertTrue(controller.scroll(MEMO, "s1-1", ScrollDirection.DOWN).ok)
        assertEquals(listOf("scroll down"), port.actions)
    }

    @Test
    fun `unlocks only when allowed and gives up when it fails`() = runTest {
        port.unlocked = false
        port.lift(AndroidToolSwitch.LOCKED)
        port.canUnlock = false
        assertFalse(controller.readScreen().ok)
        assertEquals(0, port.rootReads)
        port.canUnlock = true
        assertTrue(controller.readScreen().ok)
    }

    @Test
    fun `screenshots need every visible app to be allowed`() = runTest {
        port.visible = setOf(MEMO, BANK)
        assertFalse(controller.screenshot().ok)
        port.visible = setOf(MEMO)
        assertEquals("QUJD", controller.screenshot().jpegBase64)
    }

    @Test
    fun `hides the voice call while operating and always brings it back`() = runTest {
        port.nodes = listOf(button("保存"))
        controller.readScreen()
        var hiddenWhileTapping = false
        port.onPoint = { hiddenWhileTapping = port.voiceUiHidden }
        assertTrue(controller.tap(MEMO, "s1-1", "保存", false).ok)
        assertTrue(hiddenWhileTapping)
        assertFalse(port.voiceUiHidden)

        port.onPoint = { error("止められた") }
        assertTrue(runCatching { controller.tap(MEMO, "s2-1", "保存", false) }.isFailure)
        assertFalse(port.voiceUiHidden)

        // 待つだけの間と、断るときは隠さない
        val before = port.hides
        controller.waitFor("完了", 1)
        port.unlocked = false
        controller.screenshot()
        assertEquals(before, port.hides)
    }

    @Test
    fun `gestures need the switch and map image positions to the screen`() = runTest {
        controller.screenshot()
        suspend fun swipe(x: Int = 10) =
            controller.gesture(MEMO, "s1", GestureKind.SWIPE, UiPoint(x, 20), UiPoint(30, 40), "地図")
        assertFalse(swipe().ok)
        port.lift(AndroidToolSwitch.COORDINATES)
        assertTrue(swipe().ok)
        assertEquals(listOf(UiStroke(UiPoint(20, 40), UiPoint(60, 80))), port.strokes)
        assertFalse(swipe(x = 450).ok)
        port.size = UiBounds(0, 0, 1800, 900)
        assertFalse(swipe().ok)
        assertEquals(1, port.strokes.size)
    }
}
