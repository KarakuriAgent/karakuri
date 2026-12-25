package app.hermes.voiceassistant.accessibility

import android.accessibilityservice.AccessibilityService
import android.accessibilityservice.AccessibilityServiceInfo
import android.accessibilityservice.GestureDescription
import android.content.BroadcastReceiver
import android.content.ClipData
import android.content.ClipboardManager
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.graphics.Bitmap
import android.graphics.Path
import android.graphics.Rect
import android.graphics.Region
import android.os.Build
import android.os.Bundle
import android.os.PersistableBundle
import android.os.SystemClock
import android.util.Base64
import android.util.Log
import android.view.Display
import android.view.WindowManager
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityManager
import android.view.accessibility.AccessibilityNodeInfo
import android.view.accessibility.AccessibilityWindowInfo
import androidx.core.content.ContextCompat
import app.hermes.voiceassistant.HermesVoiceApplication
import kotlinx.coroutines.delay
import kotlinx.coroutines.suspendCancellableCoroutine
import java.io.ByteArrayOutputStream
import kotlin.coroutines.resume

/** Bot が画面を読み、操作するためのサービス。システムとつなぐだけで、判断は [ScreenController] が行う */
class KarakuriAccessibilityService : AccessibilityService() {

    @Volatile
    private var lastChangeMs: Long = 0L

    val pointer = PointerOverlay(this)

    /** ユーザーが自分で解除したら、登録した PIN をもう一度試してよい */
    private val userPresent = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) {
            (application as? HermesVoiceApplication)?.unlockSecretStore?.blocked = false
        }
    }

    override fun onServiceConnected() {
        super.onServiceConnected()
        instance = this
        ContextCompat.registerReceiver(
            this,
            userPresent,
            IntentFilter(Intent.ACTION_USER_PRESENT),
            ContextCompat.RECEIVER_NOT_EXPORTED,
        )
    }

    override fun onAccessibilityEvent(event: AccessibilityEvent?) {
        lastChangeMs = SystemClock.uptimeMillis()
    }

    override fun onInterrupt() = Unit

    override fun onUnbind(intent: Intent?): Boolean {
        release()
        return super.onUnbind(intent)
    }

    override fun onDestroy() {
        release()
        super.onDestroy()
    }

    private fun release() {
        if (instance === this) instance = null
        pointer.remove()
        // 2 度目は登録がない
        runCatching { unregisterReceiver(userPresent) }
    }

    suspend fun settle() {
        val start = SystemClock.uptimeMillis()
        while (true) {
            val now = SystemClock.uptimeMillis()
            if (now - maxOf(start, lastChangeMs) >= QUIET_MS || now - start >= MAX_SETTLE_MS) return
            delay(SETTLE_POLL_MS)
        }
    }

    /** ユーザーが今見ているウィンドウ。キーボードと、自分が重ねている通話バーは除く */
    fun front(labelOf: (String) -> String): FrontWindow? {
        val candidates = windows.filter { window ->
            window.type == AccessibilityWindowInfo.TYPE_APPLICATION || window.type == AccessibilityWindowInfo.TYPE_SYSTEM
        }.sortedByDescending { it.layer }
        val picked = candidates.firstOrNull { it.isFocused && !isOwnOverlay(it) }
            ?: candidates.firstOrNull { it.isActive && !isOwnOverlay(it) }
            ?: candidates.firstOrNull { it.type == AccessibilityWindowInfo.TYPE_APPLICATION }
        val root = picked?.root ?: rootInActiveWindow ?: return null
        val packageName = root.packageName?.toString() ?: return null
        val size = screenSize()
        return FrontWindow(
            packageName = packageName,
            label = labelOf(packageName),
            width = size.width,
            height = size.height,
            root = { copy(root, 0, intArrayOf(MAX_NODES)) },
        )
    }

    private fun isOwnOverlay(window: AccessibilityWindowInfo): Boolean =
        window.type != AccessibilityWindowInfo.TYPE_APPLICATION &&
            window.root?.packageName?.toString() == packageName

    /** 見えている要素だけを写す。[budget] は、木が大きすぎる画面で止めるための残りの数 */
    private fun copy(node: AccessibilityNodeInfo, depth: Int, budget: IntArray): UiNode? {
        if (!node.isVisibleToUser || depth > MAX_DEPTH || budget[0] <= 0) return null
        budget[0] -= 1
        val children = ArrayList<UiNode>(node.childCount)
        for (i in 0 until node.childCount) {
            val child = node.getChild(i) ?: continue
            copy(child, depth + 1, budget)?.let(children::add)
        }
        val rect = Rect().also { node.getBoundsInScreen(it) }
        val actions = node.actionList
        // パスワード欄の中身は、写しにも持たない
        val text = if (node.isPassword || node.isShowingHintText) "" else node.text?.toString().orEmpty()
        return UiNode(
            className = node.className?.toString().orEmpty(),
            text = text,
            description = node.contentDescription?.toString().orEmpty(),
            hint = node.hintText?.toString().orEmpty(),
            viewId = node.viewIdResourceName?.substringAfter(":id/").orEmpty(),
            bounds = UiBounds(rect.left, rect.top, rect.right, rect.bottom),
            clickable = node.isClickable,
            longClickable = node.isLongClickable,
            editable = node.isEditable,
            scrollable = node.isScrollable,
            canScrollForward = FORWARD.any(actions::contains),
            canScrollBackward = BACKWARD.any(actions::contains),
            checkable = node.isCheckable,
            // isChecked は新しい SDK で非推奨だが、代わりは Android 16 からしか使えない
            checked = @Suppress("DEPRECATION") node.isChecked,
            selected = node.isSelected,
            enabled = node.isEnabled,
            password = node.isPassword,
            children = children,
            handle = node,
        )
    }

    fun screenSize(): UiBounds {
        val b = getSystemService(WindowManager::class.java).maximumWindowMetrics.bounds
        return UiBounds(b.left, b.top, b.right, b.bottom)
    }

    fun click(node: AccessibilityNodeInfo, long: Boolean): Boolean = node.performAction(
        if (long) AccessibilityNodeInfo.ACTION_LONG_CLICK else AccessibilityNodeInfo.ACTION_CLICK,
    )

    suspend fun setText(node: AccessibilityNodeInfo, text: String): Boolean {
        node.performAction(AccessibilityNodeInfo.ACTION_FOCUS)
        val args = Bundle().apply {
            putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, text)
        }
        if (node.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, args)) return true
        return paste(node, text)
    }

    /** 直接の入力を受け付けない欄のための控え。裏からは元のクリップボードを読めないので、使った後は空にする */
    private suspend fun paste(node: AccessibilityNodeInfo, text: String): Boolean {
        val clipboard = getSystemService(ClipboardManager::class.java)
        val clip = ClipData.newPlainText("", text)
        clip.description.extras = PersistableBundle().apply { putBoolean("android.content.extra.IS_SENSITIVE", true) }
        clipboard.setPrimaryClip(clip)
        return try {
            node.performAction(
                AccessibilityNodeInfo.ACTION_SET_SELECTION,
                Bundle().apply {
                    putInt(AccessibilityNodeInfo.ACTION_ARGUMENT_SELECTION_START_INT, 0)
                    putInt(AccessibilityNodeInfo.ACTION_ARGUMENT_SELECTION_END_INT, node.text?.length ?: 0)
                },
            )
            node.performAction(AccessibilityNodeInfo.ACTION_PASTE).also { delay(PASTE_WAIT_MS) }
        } finally {
            clipboard.clearPrimaryClip()
        }
    }

    fun pressEnter(node: AccessibilityNodeInfo): Boolean =
        node.performAction(AccessibilityNodeInfo.AccessibilityAction.ACTION_IME_ENTER.id)

    fun scroll(node: AccessibilityNodeInfo, direction: ScrollDirection): Boolean {
        val (exact, general) = when (direction) {
            ScrollDirection.DOWN ->
                AccessibilityNodeInfo.AccessibilityAction.ACTION_SCROLL_DOWN to
                    AccessibilityNodeInfo.AccessibilityAction.ACTION_SCROLL_FORWARD
            ScrollDirection.UP ->
                AccessibilityNodeInfo.AccessibilityAction.ACTION_SCROLL_UP to
                    AccessibilityNodeInfo.AccessibilityAction.ACTION_SCROLL_BACKWARD
            // 前後の動きが縦か横かは分からないので、横は、横と分かるときだけ頼む
            ScrollDirection.LEFT -> AccessibilityNodeInfo.AccessibilityAction.ACTION_SCROLL_LEFT to null
            ScrollDirection.RIGHT -> AccessibilityNodeInfo.AccessibilityAction.ACTION_SCROLL_RIGHT to null
        }
        val actions = node.actionList
        val action = if (exact in actions) exact else general?.takeIf { it in actions } ?: return false
        return node.performAction(action.id)
    }

    /** 触れる窓のうち、その位置で一番上のもの。自分のカーソルは触れないので除く */
    fun isCovered(at: UiPoint, packageName: String): Boolean {
        val top = windows
            .filter { it.type != AccessibilityWindowInfo.TYPE_ACCESSIBILITY_OVERLAY }
            .sortedByDescending { it.layer }
            .firstOrNull { window ->
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                    Region().also { window.getRegionInScreen(it) }.contains(at.x, at.y)
                } else {
                    Rect().also { window.getBoundsInScreen(it) }.contains(at.x, at.y)
                }
            }
        return top?.root?.packageName?.toString() != packageName
    }

    fun visibleApps(): Set<String> = windows
        .filter { it.type == AccessibilityWindowInfo.TYPE_APPLICATION }
        .mapNotNull { it.root?.packageName?.toString() }
        .toSet()

    suspend fun gesture(strokes: List<UiStroke>, durationMs: Long): Boolean {
        val gesture = GestureDescription.Builder().apply {
            for (stroke in strokes) {
                val path = Path().apply {
                    moveTo(stroke.from.x.toFloat(), stroke.from.y.toFloat())
                    if (stroke.to != stroke.from) lineTo(stroke.to.x.toFloat(), stroke.to.y.toFloat())
                }
                addStroke(GestureDescription.StrokeDescription(path, 0L, durationMs))
            }
        }.build()
        return suspendCancellableCoroutine { continuation ->
            val callback = object : AccessibilityService.GestureResultCallback() {
                override fun onCompleted(gestureDescription: GestureDescription?) {
                    if (continuation.isActive) continuation.resume(true)
                }

                override fun onCancelled(gestureDescription: GestureDescription?) {
                    if (continuation.isActive) continuation.resume(false)
                }
            }
            if (!dispatchGesture(gesture, callback, null) && continuation.isActive) continuation.resume(false)
        }
    }

    suspend fun screenshot(): Screenshot? {
        // 続けて撮ると断られるので、1 回だけ待って撮り直す
        val full = capture() ?: run {
            delay(SCREENSHOT_RETRY_MS)
            capture()
        } ?: return null
        val scale = (MAX_IMAGE_SIDE.toFloat() / maxOf(full.width, full.height)).coerceAtMost(1f)
        val width = (full.width * scale).toInt().coerceAtLeast(1)
        val height = (full.height * scale).toInt().coerceAtLeast(1)
        val small = Bitmap.createScaledBitmap(full, width, height, true)
        val bytes = ByteArrayOutputStream().also { small.compress(Bitmap.CompressFormat.JPEG, JPEG_QUALITY, it) }
        val size = screenSize()
        return Screenshot(
            width = width,
            height = height,
            screenWidth = size.width,
            screenHeight = size.height,
            jpegBase64 = Base64.encodeToString(bytes.toByteArray(), Base64.NO_WRAP),
        )
    }

    private suspend fun capture(): Bitmap? = suspendCancellableCoroutine { continuation ->
        takeScreenshot(
            Display.DEFAULT_DISPLAY,
            mainExecutor,
            object : AccessibilityService.TakeScreenshotCallback {
                override fun onSuccess(screenshot: AccessibilityService.ScreenshotResult) {
                    val bitmap = screenshot.hardwareBuffer.use { buffer ->
                        Bitmap.wrapHardwareBuffer(buffer, screenshot.colorSpace)?.copy(Bitmap.Config.ARGB_8888, false)
                    }
                    if (continuation.isActive) continuation.resume(bitmap)
                }

                override fun onFailure(errorCode: Int) {
                    Log.w(TAG, "screenshot failed: $errorCode")
                    if (continuation.isActive) continuation.resume(null)
                }
            },
        )
    }

    fun lockScreen(): Boolean = performGlobalAction(GLOBAL_ACTION_LOCK_SCREEN)

    /** ロックの解除の画面に、[secret] を入れられるか。まだ何も押さない */
    fun canEnterSecret(secret: String): Boolean = secretField() != null || digitKeys(secret) != null

    suspend fun enterSecret(secret: String): Boolean {
        val field = secretField()
        if (field != null) {
            val args = Bundle().apply {
                putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, secret)
            }
            return field.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, args) && pressEnter(field)
        }
        for (key in digitKeys(secret) ?: return false) {
            if (!key.performAction(AccessibilityNodeInfo.ACTION_CLICK)) return false
            delay(KEY_WAIT_MS)
        }
        // 桁数がそろうと自分で進む端末には、確定キーがない
        findOnLockScreen { idOf(it) == "key_enter" }?.performAction(AccessibilityNodeInfo.ACTION_CLICK)
        return true
    }

    private fun secretField(): AccessibilityNodeInfo? =
        findOnLockScreen { it.isPassword && it.isEditable && it.isVisibleToUser }

    /** 1 つでも見つからなければ null。途中まで押して失敗するのを避ける */
    private fun digitKeys(secret: String): List<AccessibilityNodeInfo>? {
        if (secret.isEmpty() || secret.any { it !in '0'..'9' }) return null
        val keys = secret.toSet().associateWith { digit ->
            findOnLockScreen { it.isVisibleToUser && it.isClickable && idOf(it) == "key$digit" }
                ?: findOnLockScreen {
                    it.isVisibleToUser && it.isClickable &&
                        (it.text?.toString() == "$digit" || it.contentDescription?.toString() == "$digit")
                }
                ?: return null
        }
        return secret.map(keys::getValue)
    }

    private fun idOf(node: AccessibilityNodeInfo) = node.viewIdResourceName?.substringAfter(":id/")

    private fun findOnLockScreen(matches: (AccessibilityNodeInfo) -> Boolean): AccessibilityNodeInfo? {
        fun search(node: AccessibilityNodeInfo, depth: Int): AccessibilityNodeInfo? {
            if (matches(node)) return node
            if (depth >= MAX_DEPTH) return null
            for (i in 0 until node.childCount) {
                node.getChild(i)?.let { search(it, depth + 1) }?.let { return it }
            }
            return null
        }
        return windows.mapNotNull { it.root }
            .filter { it.packageName?.toString() == "com.android.systemui" }
            .firstNotNullOfOrNull { search(it, 0) }
    }

    companion object {
        private const val TAG = "KarakuriAccessibility"
        private const val PASTE_WAIT_MS = 300L
        private const val KEY_WAIT_MS = 80L
        private const val SCREENSHOT_RETRY_MS = 1_100L
        private const val MAX_IMAGE_SIDE = 1_280
        private const val JPEG_QUALITY = 80
        private const val QUIET_MS = 400L
        private const val MAX_SETTLE_MS = 3_000L
        private const val SETTLE_POLL_MS = 100L
        private const val MAX_NODES = 3_000
        private const val MAX_DEPTH = 80

        private val FORWARD = listOf(
            AccessibilityNodeInfo.AccessibilityAction.ACTION_SCROLL_FORWARD,
            AccessibilityNodeInfo.AccessibilityAction.ACTION_SCROLL_DOWN,
        )
        private val BACKWARD = listOf(
            AccessibilityNodeInfo.AccessibilityAction.ACTION_SCROLL_BACKWARD,
            AccessibilityNodeInfo.AccessibilityAction.ACTION_SCROLL_UP,
        )

        @Volatile
        var instance: KarakuriAccessibilityService? = null
            private set

        /** システムの設定で有効になっているか。設定画面に出すために使う */
        fun isEnabled(context: Context): Boolean {
            val manager = context.getSystemService(AccessibilityManager::class.java) ?: return false
            val own = ComponentName(context, KarakuriAccessibilityService::class.java)
            return manager.getEnabledAccessibilityServiceList(AccessibilityServiceInfo.FEEDBACK_ALL_MASK).any { info ->
                val service = info.resolveInfo?.serviceInfo ?: return@any false
                service.packageName == own.packageName && service.name == own.className
            }
        }
    }
}
