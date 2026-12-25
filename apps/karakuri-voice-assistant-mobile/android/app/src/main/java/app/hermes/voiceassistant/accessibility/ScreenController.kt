package app.hermes.voiceassistant.accessibility

import kotlinx.coroutines.delay
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import java.text.Normalizer

data class AppEntry(val packageName: String, val label: String)

data class NotificationEntry(val packageName: String, val label: String, val body: String, val postedAt: String)

enum class NavigateAction(val wireName: String) {
    BACK("back"),
    HOME("home"),
    RECENTS("recents"),
    NOTIFICATIONS("notifications"),
}

enum class ScrollDirection(val wireName: String) { UP("up"), DOWN("down"), LEFT("left"), RIGHT("right") }

enum class GestureKind(val wireName: String) {
    TAP("tap"),
    LONG("long"),
    SWIPE("swipe"),
    PINCH_IN("pinch_in"),
    PINCH_OUT("pinch_out"),
}

/** 画面に重ねて見せる動き */
sealed interface PointerCue {
    data class Tap(val at: UiPoint) : PointerCue
    data class Field(val bounds: UiBounds) : PointerCue
    data class Stroke(val stroke: UiStroke) : PointerCue
}

/** [width] と [height] は画像、[screenWidth] と [screenHeight] は端末の大きさ */
class Screenshot(
    val width: Int,
    val height: Int,
    val screenWidth: Int,
    val screenHeight: Int,
    val jpegBase64: String,
)

/** 端末とのやりとり。テストでは偽物に差し替える */
interface ScreenPort {
    fun isServiceEnabled(): Boolean
    fun isUnlocked(): Boolean
    fun access(): AppAccess
    fun front(): FrontWindow?
    fun navigate(action: NavigateAction): Boolean

    /** 画面の変化が落ち着くまで待つ */
    suspend fun settle()
    fun launchableApps(): List<AppEntry>
    fun launch(packageName: String): Boolean
    fun appLabel(packageName: String): String

    /** その URL を開くアプリ。決まっていなければ null */
    fun resolveUrl(url: String): String?
    fun openUrl(url: String, packageName: String): Boolean

    /** 通知を読む許可がなければ null */
    fun notifications(): List<NotificationEntry>?

    /** 画面を点けて、ロックを解除する */
    suspend fun unlock(): Boolean

    /** 道具を 1 つ終えた。解除したままの時間を数え直す */
    fun touched()
    fun screenSize(): UiBounds

    /** 操作や撮影の邪魔にならないよう、通話の画面を隠す。隠れてから戻る */
    suspend fun hideVoiceUi()
    fun showVoiceUi()

    /** 動きを見せ終わってから戻る。見せられなくても失敗にしない */
    suspend fun point(cue: PointerCue)
    fun click(node: UiNode, long: Boolean): Boolean
    suspend fun setText(node: UiNode, text: String): Boolean
    fun pressEnter(node: UiNode): Boolean
    fun scroll(node: UiNode, direction: ScrollDirection): Boolean

    /** その位置に [packageName] 以外のウィンドウが重なっていれば、その名前。なければ null */
    fun coveredBy(at: UiPoint, packageName: String): String?
    suspend fun gesture(strokes: List<UiStroke>, durationMs: Long): Boolean

    /** 画面に出ているアプリ。分割画面では複数になる */
    fun visibleApps(): Set<String>
    suspend fun screenshot(): Screenshot?
}

/** [text] はモデルに、[summary] は端末の記録に出す。[jpegBase64] はスクリーンショット */
data class ScreenResult(val ok: Boolean, val text: String, val summary: String, val jpegBase64: String? = null)

/** 画面を読み、操作する。並んで呼ばれても 1 件ずつ動かす */
class ScreenController(private val port: ScreenPort) {
    private val mutex = Mutex()
    private var lastId = 0

    /** 番号から要素を探し直すための、直近の画面 */
    private val snapshots = ArrayDeque<ScreenSnapshot>()
    private val shots = ArrayDeque<Shot>()

    private class Shot(val id: String, val packageName: String, val image: Screenshot)

    suspend fun readScreen(): ScreenResult = guarded { capture() }

    suspend fun waitFor(text: String, seconds: Int): ScreenResult = guarded(hideVoiceUi = false) {
        val wanted = normalize(text)
        var remaining = seconds.coerceIn(1, MAX_WAIT_SECONDS) * 1_000L
        while (remaining > 0) {
            if (wanted.isNotEmpty() && hasText(peek(), wanted)) return@guarded capture()
            val step = minOf(POLL_MS, remaining)
            delay(step)
            remaining -= step
        }
        val result = capture()
        if (wanted.isEmpty() || !result.ok || hasText(result.text, wanted)) {
            result
        } else {
            result.copy(text = "「$text」は $seconds 秒待っても出ませんでした。\n${result.text}")
        }
    }

    suspend fun navigate(action: NavigateAction): ScreenResult = guarded {
        when (action) {
            NavigateAction.HOME -> Unit
            NavigateAction.BACK -> port.front()?.let { front ->
                if (!port.access().allows(front.packageName)) return@guarded refused(front.packageName, front.label)
            }
            NavigateAction.RECENTS, NavigateAction.NOTIFICATIONS ->
                if (!port.access().isOn(AndroidToolSwitch.SYSTEM_SCREENS)) {
                    return@guarded restricted(AndroidToolSwitch.SYSTEM_SCREENS)
                }
        }
        if (!port.navigate(action)) return@guarded failed("スマホが操作を受け付けませんでした。操作していません。")
        port.settle()
        if (action == NavigateAction.HOME) {
            ScreenResult(true, "ホーム画面に移りました。", "ホームに移動")
        } else {
            capture().let { if (it.ok) it else it.copy(ok = true, text = "操作しました。${it.text}") }
        }
    }

    suspend fun openApp(query: String): ScreenResult = guarded {
        val access = port.access()
        val apps = port.launchableApps()
        val found = match(query, apps)
        val allowed = found.filter { access.allows(it.packageName) }
        when {
            found.isEmpty() -> failed("「$query」というアプリは見つかりません。${selectable(apps.filter { access.allows(it.packageName) })}")
            allowed.isEmpty() -> found.first().let { refused(it.packageName, it.label) }
            allowed.size > 1 -> failed("「$query」に当てはまるアプリが複数あります。パッケージ名で選んでください。${selectable(allowed)}")
            !port.launch(allowed.single().packageName) -> failed("「${allowed.single().label}」を開けませんでした。")
            else -> arrive(allowed.single().packageName, allowed.single().label)
        }
    }

    suspend fun openUrl(rawUrl: String): ScreenResult = guarded {
        val url = rawUrl.trim()
        val scheme = url.substringBefore(':', "").lowercase()
        if (!SCHEME.matches(scheme) || scheme in BLOCKED_SCHEMES) {
            return@guarded failed("この形の URL は開けません。http、https か、アプリ用のリンクだけを開けます。")
        }
        val target = port.resolveUrl(url)
            ?: return@guarded failed("この URL を開くアプリが決まっていません。操作していません。")
        val label = port.appLabel(target)
        if (!port.access().allows(target)) return@guarded refused(target, label)
        if (!port.openUrl(url, target)) return@guarded failed("「$label」で URL を開けませんでした。")
        arrive(target, label)
    }

    suspend fun tap(appName: String, ref: String, label: String, long: Boolean): ScreenResult = guarded {
        val app = packageOf(appName, ownerOf(ref))
        bringToFront(app)?.let { return@guarded it }
        val first = locate(app, ref, label) ?: return@guarded changed()
        if (!first.enabled) return@guarded failed("「$label」は今は押せません（無効）。操作していません。")
        port.point(PointerCue.Tap(first.bounds.center))
        // カーソルが動いている間に、画面が変わることがある
        val node = locate(app, ref, label) ?: return@guarded changed()
        val at = node.bounds.center
        if (!port.click(node, long)) {
            port.coveredBy(at, app)?.let { return@guarded covered(it) }
            if (!port.gesture(listOf(UiStroke(at, at)), if (long) LONG_PRESS_MS else TAP_MS)) return@guarded uncertain()
        }
        acted("「$label」を${if (long) "長押し" else "押"}しました")
    }

    suspend fun inputText(appName: String, ref: String, label: String, text: String, enter: Boolean): ScreenResult = guarded {
        val app = packageOf(appName, ownerOf(ref))
        bringToFront(app)?.let { return@guarded it }
        val first = locate(app, ref, label) ?: return@guarded changed()
        if (first.password && !port.access().isOn(AndroidToolSwitch.PASSWORD_INPUT)) {
            return@guarded restricted(AndroidToolSwitch.PASSWORD_INPUT)
        }
        if (!first.editable && !first.password) return@guarded failed("「$label」は入力欄ではありません。操作していません。")
        port.point(PointerCue.Field(first.bounds))
        val node = locate(app, ref, label) ?: return@guarded changed()
        if (!port.setText(node, text)) return@guarded failed("「$label」が入力を受け付けませんでした。")
        if (enter && !port.pressEnter(node)) {
            return@guarded failed("「$label」に入力しましたが、確定キーは押せませんでした。画面のボタンを使ってください。")
        }
        acted("「$label」に入力しました")
    }

    suspend fun scroll(appName: String, ref: String, direction: ScrollDirection): ScreenResult = guarded {
        val app = packageOf(appName, ownerOf(ref))
        bringToFront(app)?.let { return@guarded it }
        val first = locate(app, ref, null) ?: return@guarded changed()
        val stroke = swipeInside(first.bounds, direction)
        port.point(PointerCue.Stroke(stroke))
        val node = locate(app, ref, null) ?: return@guarded changed()
        if (!port.scroll(node, direction)) {
            port.coveredBy(stroke.from, app)?.let { return@guarded covered(it) }
            if (!port.gesture(listOf(stroke), SWIPE_MS)) return@guarded uncertain()
        }
        acted("スクロールしました")
    }

    suspend fun screenshot(): ScreenResult = guarded {
        val front = port.front() ?: return@guarded noFront()
        // 分割画面では、選んでいないアプリも写る
        for (packageName in port.visibleApps() + front.packageName) {
            if (!port.access().allows(packageName)) return@guarded refused(packageName, port.appLabel(packageName))
        }
        val image = port.screenshot()
            ?: return@guarded failed("画面を撮れませんでした。撮影を禁じた画面かもしれません。")
        val id = "s${++lastId}"
        remember(shots, Shot(id, front.packageName, image))
        ScreenResult(
            ok = true,
            text = "画面 $id｜${front.label}（${front.packageName}）の画像。幅 ${image.width}、高さ ${image.height}",
            summary = "「${front.label}」の画面を撮りました",
            jpegBase64 = image.jpegBase64,
        )
    }

    suspend fun gesture(
        appName: String,
        screen: String,
        kind: GestureKind,
        from: UiPoint,
        to: UiPoint,
        label: String,
    ): ScreenResult = guarded {
        if (!port.access().isOn(AndroidToolSwitch.COORDINATES)) return@guarded restricted(AndroidToolSwitch.COORDINATES)
        val shot = shots.firstOrNull { it.id == screen }
            ?: return@guarded failed("画面 $screen の画像がありません。android_screenshot で撮り直してください。操作していません。")
        val app = packageOf(appName, shot.packageName)
        if (shot.packageName != app) return@guarded failed("画面 $screen は「$app」の画像ではありません。操作していません。")
        val image = shot.image
        val used = if (kind == GestureKind.SWIPE) listOf(from, to) else listOf(from)
        if (used.any { it.x !in 0 until image.width || it.y !in 0 until image.height }) {
            return@guarded failed("座標が画像の外です。操作していません。")
        }
        bringToFront(app)?.let { return@guarded it }
        val size = port.screenSize()
        if (size.width != image.screenWidth || size.height != image.screenHeight) {
            return@guarded failed("画面の向きか大きさが変わりました。撮り直してください。操作していません。")
        }
        fun scale(p: UiPoint) = UiPoint(p.x * size.width / image.width, p.y * size.height / image.height)
        val start = scale(from)
        val strokes = when (kind) {
            GestureKind.TAP, GestureKind.LONG -> listOf(UiStroke(start, start))
            GestureKind.SWIPE -> listOf(UiStroke(start, scale(to)))
            GestureKind.PINCH_IN -> pinch(start, size).map { UiStroke(it.to, it.from) }
            GestureKind.PINCH_OUT -> pinch(start, size)
        }
        port.point(if (kind == GestureKind.SWIPE) PointerCue.Stroke(strokes.single()) else PointerCue.Tap(start))
        if (port.front()?.packageName != app) return@guarded failed("前面のアプリが変わったため、操作していません。")
        strokes.firstNotNullOfOrNull { port.coveredBy(it.from, app) }?.let { return@guarded covered(it) }
        val duration = when (kind) {
            GestureKind.TAP -> TAP_MS
            GestureKind.LONG -> LONG_PRESS_MS
            else -> SWIPE_MS
        }
        if (!port.gesture(strokes, duration)) return@guarded uncertain()
        acted("座標で「$label」を操作しました")
    }

    suspend fun readNotifications(): ScreenResult = mutex.withLock {
        if (!port.isUnlocked() && !port.access().isOn(AndroidToolSwitch.LOCKED)) return@withLock locked()
        val all = port.notifications()
            ?: return@withLock failed("通知を読む許可がありません。スマホの設定の「通知へのアクセス」で許可するよう、ユーザーに伝えてください。")
        val access = port.access()
        val shown = all.filter { access.allows(it.packageName) }.take(MAX_NOTIFICATIONS)
        if (shown.isEmpty()) return@withLock ScreenResult(true, "対象のアプリの通知はありません。", "通知 0 件")
        val text = shown.joinToString("\n") { n ->
            val body = n.body.replace(Regex("\\s+"), " ").trim()
            "${n.postedAt} ${n.label}：${if (body.length > MAX_NOTIFICATION_CHARS) body.take(MAX_NOTIFICATION_CHARS) + "…" else body}"
        }
        ScreenResult(true, text, "通知 ${shown.size} 件")
    }

    /** 長く待つだけの道具は [hideVoiceUi] を false にして、その間も通話の画面を使えるようにする */
    private suspend fun guarded(
        hideVoiceUi: Boolean = true,
        block: suspend () -> ScreenResult,
    ): ScreenResult = mutex.withLock {
        when {
            !port.isServiceEnabled() ->
                failed("スマホのアクセシビリティが無効です。アシスタントアプリの設定から有効にするよう、ユーザーに伝えてください。")
            port.isUnlocked() -> perform(hideVoiceUi, block)
            !port.access().isOn(AndroidToolSwitch.LOCKED) -> locked()
            port.unlock() -> perform(hideVoiceUi, block)
            else -> failed("スマホのロックを解除できませんでした。やり直さず、ユーザーに伝えてください。")
        }
    }

    private suspend fun perform(hideVoiceUi: Boolean, block: suspend () -> ScreenResult): ScreenResult = try {
        if (hideVoiceUi) port.hideVoiceUi()
        block()
    } finally {
        // 途中で止められても、必ず戻す
        if (hideVoiceUi) port.showVoiceUi()
        port.touched()
    }

    /** その番号の要素を見せたアプリ */
    private fun ownerOf(ref: String): String? = snapshots.firstOrNull { ref in it.elements }?.packageName

    /**
     * Bot はパッケージ名の代わりに、アプリの表示名を書くことがある。
     * 同じ名前のアプリが複数あっても取り違えないよう、画面を見せたアプリ [shown] を先に確かめる。
     */
    private fun packageOf(name: String, shown: String?): String {
        if (name == shown) return name
        val wanted = normalize(name)
        if (shown != null && normalize(port.appLabel(shown)) == wanted) return shown
        return port.launchableApps().filter { normalize(it.label) == wanted }.singleOrNull()?.packageName ?: name
    }

    /** 承認などで別の画面に移っていたら、[app] を前に戻す。戻せないときだけ、断る結果を返す */
    private suspend fun bringToFront(app: String): ScreenResult? {
        if (!port.access().allows(app)) return refused(app, port.appLabel(app))
        if (port.front()?.packageName == app) return null
        val label = port.appLabel(app)
        if (!port.launch(app)) return failed("「$label」を前面に戻せませんでした。操作していません。")
        return if (comesToFront(app)) null else failed("「$label」が前面に戻りませんでした。操作していません。")
    }

    private suspend fun comesToFront(packageName: String): Boolean {
        var waited = 0L
        while (port.front()?.packageName != packageName && waited < ARRIVE_MS) {
            delay(POLL_MS)
            waited += POLL_MS
        }
        port.settle()
        return port.front()?.packageName == packageName
    }

    /**
     * 前に見せた番号の要素を、今の画面から探す。確かに同じものと言えなければ null。
     * [label] は Bot が押すつもりの名前。null なら名前を確かめない。
     */
    private fun locate(app: String, ref: String, label: String?): UiNode? {
        val old = snapshots.firstOrNull { ref in it.elements } ?: return null
        val target = old.elements.getValue(ref)
        val loose = port.access().isOn(AndroidToolSwitch.LABEL_MISMATCH)
        if (old.packageName != app) return null
        if (label != null && !loose && normalize(label) != normalize(target.label)) return null

        val front = port.front()?.takeIf { it.packageName == app } ?: return null
        // 同じ番号の画面として読み、前の文字とそのまま比べられるようにする
        val now = ScreenReader.read(old.id, front, front.root())
        fun alike(e: ScreenElement) =
            e.node.className == target.node.className && e.node.viewId == target.node.viewId
        fun samePlace(e: ScreenElement) = e.node.bounds == target.node.bounds

        val wasOnly = old.elements.values.count { alike(it) && it.label == target.label } == 1
        val found = now.elements.values.filter { alike(it) && it.label == target.label }
        // 同じ名前が並ぶ一覧では、位置が同じでも別の行のことがあるので、画面が変わっていないことも求める
        val sure = if (wasOnly && found.size == 1) {
            found.single().takeIf { label == null || loose || isSameScreen(old, now) }
        } else {
            found.filter(::samePlace).singleOrNull()?.takeIf { label == null || loose || now.text == old.text }
        }
        return (sure ?: if (loose) now.elements.values.filter { alike(it) && samePlace(it) }.singleOrNull() else null)?.node
    }

    /** 同じ名前のボタンがある別の画面（ほかの人との会話など）を取り違えないよう、前の文字が半分は残っていることを求める */
    private fun isSameScreen(old: ScreenSnapshot, now: ScreenSnapshot): Boolean {
        fun lines(s: ScreenSnapshot) = s.text.lines().drop(1).map { it.replace(REF, "") }.toSet()
        val before = lines(old)
        return before.count { it in lines(now) } * 2 >= before.size
    }

    private suspend fun acted(summary: String): ScreenResult {
        port.settle()
        val result = capture()
        // 押した結果、対象でないアプリに移ることもある。操作は済んでいるので、失敗にしない
        return if (result.ok) result.copy(summary = summary) else ScreenResult(true, "操作しました。${result.text}", summary)
    }

    private fun changed(): ScreenResult {
        val note = "番号や名前が合わないか、画面が変わったため、操作していません。"
        return ScreenResult(false, "$note\n${capture().text}", "画面が変わったため、操作していません")
    }

    private fun covered(by: String) = failed("押す位置に「$by」の画面が重なっているため、操作していません。")

    private fun uncertain() =
        failed("操作の途中で失敗しました。操作された可能性があります。画面を確かめずに、やり直さないでください。")

    private fun noFront() = failed("前面の画面を取れませんでした。少し待ってから試してください。")

    private fun <T> remember(list: ArrayDeque<T>, item: T) {
        list.addLast(item)
        while (list.size > KEPT_SCREENS) list.removeFirst()
    }

    /** 見たい方向と、指を動かす向きは逆になる */
    private fun swipeInside(b: UiBounds, direction: ScrollDirection): UiStroke {
        val low = UiPoint(b.left + b.width / 4, b.top + b.height / 4)
        val high = UiPoint(b.left + b.width * 3 / 4, b.top + b.height * 3 / 4)
        return when (direction) {
            ScrollDirection.DOWN -> UiStroke(UiPoint(b.centerX, high.y), UiPoint(b.centerX, low.y))
            ScrollDirection.UP -> UiStroke(UiPoint(b.centerX, low.y), UiPoint(b.centerX, high.y))
            ScrollDirection.RIGHT -> UiStroke(UiPoint(high.x, b.centerY), UiPoint(low.x, b.centerY))
            ScrollDirection.LEFT -> UiStroke(UiPoint(low.x, b.centerY), UiPoint(high.x, b.centerY))
        }
    }

    /** 中心から左右に開く 2 本の指 */
    private fun pinch(center: UiPoint, size: UiBounds): List<UiStroke> {
        val near = size.width / 20
        val far = size.width * 3 / 10
        fun at(dx: Int) = UiPoint((center.x + dx).coerceIn(0, (size.width - 1).coerceAtLeast(0)), center.y)
        return listOf(UiStroke(at(-near), at(-far)), UiStroke(at(near), at(far)))
    }

    /** 開いたアプリが前に出るまで待って、画面を返す */
    private suspend fun arrive(packageName: String, label: String): ScreenResult {
        // 開いた直後に、ほかのアプリの画面（ログインや権限の確認）へ移ることがある
        if (!comesToFront(packageName)) {
            return failed("「$label」が前面に出ませんでした。今の前面は「${port.front()?.label ?: "不明"}」です。")
        }
        val result = capture()
        return if (result.ok) result.copy(summary = "「$label」を開きました") else result
    }

    /** 1 行目のアプリの名前は数えない */
    private fun hasText(screen: String, wanted: String) =
        normalize(screen.substringAfter('\n', "")).contains(wanted)

    private fun peek(): String {
        val front = port.front() ?: return ""
        if (!port.access().allows(front.packageName)) return ""
        return ScreenReader.read(0, front, front.root()).text
    }

    /** 対象のアプリでなければ、中身を読まない */
    private fun capture(): ScreenResult {
        val front = port.front() ?: return noFront()
        if (!port.access().allows(front.packageName)) return refused(front.packageName, front.label)
        val snapshot = ScreenReader.read(++lastId, front, front.root())
        remember(snapshots, snapshot)
        return ScreenResult(true, snapshot.text, "「${front.label}」の画面を読みました")
    }

    private fun match(query: String, apps: List<AppEntry>): List<AppEntry> {
        val raw = query.trim()
        val wanted = normalize(raw)
        if (wanted.isEmpty()) return emptyList()
        return apps.filter { it.packageName == raw }
            .ifEmpty { apps.filter { normalize(it.label) == wanted } }
            .ifEmpty { apps.filter { normalize(it.label).contains(wanted) } }
    }

    private fun selectable(apps: List<AppEntry>): String =
        if (apps.isEmpty()) {
            "操作を許可されたアプリはありません。アシスタントアプリの設定で選ぶよう、ユーザーに伝えてください。"
        } else {
            "開けるアプリ：" + apps.take(MAX_APPS).joinToString("、") { "${it.label}（${it.packageName}）" } +
                if (apps.size > MAX_APPS) " ほか ${apps.size - MAX_APPS} 個" else ""
        }

    private fun refused(packageName: String, label: String): ScreenResult {
        val access = port.access()
        return when {
            access.isKarakuri(packageName) -> restricted(AndroidToolSwitch.KARAKURI_APPS)
            access.isSystem(packageName) -> restricted(AndroidToolSwitch.SYSTEM_SCREENS)
            else -> failed("「$label」は対象に選ばれていないため、読むことも操作もできません。別の方法で同じことをせず、ユーザーに伝えてください。")
        }
    }

    private fun locked() = failed("スマホがロックされているか、画面が消えています。操作していません。ユーザーに解除を頼んでください。")

    companion object {
        const val MAX_WAIT_SECONDS = 15
        private const val POLL_MS = 500L
        private const val ARRIVE_MS = 5_000L
        private const val MAX_APPS = 30
        private const val KEPT_SCREENS = 3
        private const val TAP_MS = 60L
        private const val LONG_PRESS_MS = 700L
        private const val SWIPE_MS = 350L
        private val REF = Regex("^\\[s\\d+-\\d+] ")
        private const val MAX_NOTIFICATIONS = 20
        private const val MAX_NOTIFICATION_CHARS = 300
        private val SCHEME = Regex("[a-z][a-z0-9+.-]*")
        private val BLOCKED_SCHEMES = setOf("intent", "android-app", "file", "content", "javascript", "data")

        fun failed(text: String) = ScreenResult(false, text, text.substringBefore('。'))

        fun restricted(switch: AndroidToolSwitch) = failed(
            "この操作は、アシスタントアプリの設定で制限されています（${switch.title}）。別の方法で同じことをせず、ユーザーに伝えてください。",
        )

        fun normalize(raw: String): String = Normalizer.normalize(raw, Normalizer.Form.NFKC).trim().lowercase()
    }
}
