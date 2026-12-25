package app.hermes.voiceassistant.accessibility

import android.accessibilityservice.AccessibilityService
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.provider.Settings
import android.view.accessibility.AccessibilityNodeInfo
import app.hermes.voiceassistant.assistant.AssistantSessionBridge
import app.hermes.voiceassistant.data.AppSettings
import app.hermes.voiceassistant.notification.EvenG2NotificationListenerService
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.withContext
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.concurrent.ConcurrentHashMap

class AndroidScreenPort(context: Context, secrets: UnlockSecretStore) : ScreenPort {
    private val appContext = context.applicationContext
    private val unlocker by lazy { DeviceUnlocker(appContext, secrets) }
    private val packageManager: PackageManager get() = appContext.packageManager
    private val labels = ConcurrentHashMap<String, String>()
    private val timeFormat = DateTimeFormatter.ofPattern("M/d HH:mm")

    /** 道具を呼ぶたびに、今の設定に差し替える */
    @Volatile
    var settings: AppSettings = AppSettings()

    /** 設定アプリのパッケージ名は、メーカーによって違う */
    private val systemPackages: Set<String> by lazy { systemPackages(appContext) }

    private val service: KarakuriAccessibilityService? get() = KarakuriAccessibilityService.instance

    override fun isServiceEnabled(): Boolean = service != null

    override fun isUnlocked(): Boolean = unlocker.isUnlocked()

    override suspend fun unlock(): Boolean = unlocker.unlock()

    override fun touched() = unlocker.touched()

    override fun screenSize(): UiBounds = service?.screenSize() ?: UiBounds(0, 0, 0, 0)

    override suspend fun hideVoiceUi() = AssistantSessionBridge.hideUi()

    override fun showVoiceUi() = AssistantSessionBridge.showUi()

    override suspend fun point(cue: PointerCue) {
        if (settings.androidShowPointer) service?.pointer?.show(cue)
    }

    override fun click(node: UiNode, long: Boolean): Boolean = act(node) { click(it, long) }

    override suspend fun setText(node: UiNode, text: String): Boolean {
        val handle = node.handle as? AccessibilityNodeInfo ?: return false
        return service?.setText(handle, text) ?: false
    }

    override fun pressEnter(node: UiNode): Boolean = act(node) { pressEnter(it) }

    override fun scroll(node: UiNode, direction: ScrollDirection): Boolean = act(node) { scroll(it, direction) }

    override fun coveredBy(at: UiPoint, packageName: String): String? {
        val top = service?.topPackageAt(at)
        return if (top == packageName) null else top?.let(::appLabel) ?: "不明"
    }

    override suspend fun gesture(strokes: List<UiStroke>, durationMs: Long): Boolean =
        service?.gesture(strokes, durationMs) ?: false

    override fun visibleApps(): Set<String> = service?.visibleApps().orEmpty()

    override suspend fun screenshot(): Screenshot? {
        val service = service ?: return null
        return try {
            service.pointer.conceal()
            service.screenshot()
        } finally {
            withContext(NonCancellable) { service.pointer.reveal() }
        }
    }

    private fun act(node: UiNode, action: KarakuriAccessibilityService.(AccessibilityNodeInfo) -> Boolean): Boolean {
        val handle = node.handle as? AccessibilityNodeInfo ?: return false
        return service?.action(handle) ?: false
    }

    override fun access(): AppAccess = AppAccess(settings, appContext.packageName, systemPackages)

    override fun front(): FrontWindow? = service?.front(::appLabel)

    override fun navigate(action: NavigateAction): Boolean = service?.performGlobalAction(
        when (action) {
            NavigateAction.BACK -> AccessibilityService.GLOBAL_ACTION_BACK
            NavigateAction.HOME -> AccessibilityService.GLOBAL_ACTION_HOME
            NavigateAction.RECENTS -> AccessibilityService.GLOBAL_ACTION_RECENTS
            NavigateAction.NOTIFICATIONS -> AccessibilityService.GLOBAL_ACTION_NOTIFICATIONS
        },
    ) ?: false

    override suspend fun settle() {
        service?.settle()
    }

    override fun launchableApps(): List<AppEntry> {
        val launcher = Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER)
        return packageManager.queryIntentActivities(launcher, 0)
            .mapNotNull { it.activityInfo?.packageName }
            .distinct()
            .map { AppEntry(it, appLabel(it)) }
            .sortedBy { it.label.lowercase() }
    }

    override fun launch(packageName: String): Boolean {
        val intent = packageManager.getLaunchIntentForPackage(packageName) ?: return false
        return start(intent)
    }

    override fun appLabel(packageName: String): String = labels.getOrPut(packageName) {
        runCatching {
            packageManager.getApplicationLabel(packageManager.getApplicationInfo(packageName, 0)).toString().trim()
        }.getOrDefault("").ifBlank { packageName }
    }

    override fun resolveUrl(url: String): String? =
        packageManager.resolveActivity(viewIntent(url), PackageManager.MATCH_DEFAULT_ONLY)
            ?.activityInfo?.packageName
            // 開くアプリを選ばせる画面
            ?.takeIf { it != "android" && !it.endsWith(".intentresolver") }

    override fun openUrl(url: String, packageName: String): Boolean = start(viewIntent(url).setPackage(packageName))

    override fun notifications(): List<NotificationEntry>? {
        if (!EvenG2NotificationListenerService.isNotificationAccessGranted(appContext)) return null
        return EvenG2NotificationListenerService.getActiveNotificationsSnapshot(MAX_NOTIFICATIONS).map {
            NotificationEntry(
                packageName = it.packageName,
                label = it.appLabel,
                body = it.body,
                postedAt = timeFormat.format(Instant.ofEpochMilli(it.postedAtMs).atZone(ZoneId.systemDefault())),
            )
        }
    }

    private fun viewIntent(url: String) =
        Intent(Intent.ACTION_VIEW, Uri.parse(url)).addCategory(Intent.CATEGORY_BROWSABLE)

    private fun start(intent: Intent): Boolean {
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        // 裏からの起動が許されるのは、有効なアクセシビリティサービスを持つため
        return runCatching { (service ?: appContext).startActivity(intent) }.isSuccess
    }

    companion object {
        /** 対象のアプリで絞る前の数 */
        private const val MAX_NOTIFICATIONS = 200

        fun systemPackages(context: Context): Set<String> =
            listOf(Settings.ACTION_SETTINGS, Settings.ACTION_ACCESSIBILITY_SETTINGS)
                .mapNotNull { context.packageManager.resolveActivity(Intent(it), 0)?.activityInfo?.packageName }
                .toSet()
    }
}
