package app.hermes.voiceassistant.accessibility

import app.hermes.voiceassistant.data.AppSettings

/**
 * 安全のための制限を外すスイッチ。どれもオフ（制限した状態）から始まる。
 * Bot から変える道具は作らず、設定の控えにも入れない。
 */
enum class AndroidToolSwitch(val key: String, val title: String, val caution: String) {
    OUTSIDE_VOICE(
        "outside_voice",
        "音声アシスタントの起動中以外も使う",
        "文字のチャットや予定の実行など、見ていないときにもスマホが使われます。",
    ),
    ALL_APPS(
        "all_apps",
        "すべてのアプリを対象にする",
        "銀行や決済のアプリも読まれ、操作されます。",
    ),
    SYSTEM_SCREENS(
        "system_screens",
        "システムの画面も対象にする",
        "設定、権限の確認、アプリの導入も操作されます。Bot が自分の権限を増やせます。",
    ),
    KARAKURI_APPS(
        "karakuri_apps",
        "karakuri のアプリも対象にする",
        "Bot が自分の承認を押せます。この画面で、ほかの制限も外せます。",
    ),
    LOCKED(
        "locked",
        "ロック中も使う",
        "画面を点け、ロックを解除してから使います。手元にないスマホが、しばらく解除されたままになります。",
    ),
    PASSWORD_INPUT(
        "password_input",
        "パスワード欄に入力する",
        "入力したパスワードが、会話の履歴と Bot のモデルに残ります。",
    ),
    LABEL_MISMATCH(
        "label_mismatch",
        "名前が違っても押す",
        "承認したものと違うボタンが押されることがあります。",
    ),
    COORDINATES(
        "coordinates",
        "座標で操作する",
        "何を押すのかを、自動判定でも承認でも確かめられません。",
    ),
    ;

    companion object {
        fun fromKeys(keys: Set<String>): Set<AndroidToolSwitch> = entries.filter { it.key in keys }.toSet()
    }
}

/** そのアプリを読み、操作してよいか */
class AppAccess(
    private val settings: AppSettings,
    private val ownPackage: String,
    /** 端末ごとに違う、設定アプリなどのパッケージ */
    private val extraSystemPackages: Set<String> = emptySet(),
) {
    fun isKarakuri(packageName: String) = packageName == ownPackage || packageName == KARAKURI_MOBILE_PACKAGE

    fun isSystem(packageName: String) = packageName in SYSTEM_PACKAGES || packageName in extraSystemPackages

    fun isOn(switch: AndroidToolSwitch) = switch in settings.androidToolSwitches

    fun allows(packageName: String): Boolean = when {
        isKarakuri(packageName) -> isOn(AndroidToolSwitch.KARAKURI_APPS)
        isSystem(packageName) -> isOn(AndroidToolSwitch.SYSTEM_SCREENS)
        else -> isOn(AndroidToolSwitch.ALL_APPS) || packageName in settings.androidToolPackages
    }

    companion object {
        const val KARAKURI_MOBILE_PACKAGE = "app.karakuri.mobile"

        val SYSTEM_PACKAGES = setOf(
            "android",
            "com.android.systemui",
            "com.android.settings",
            "com.android.permissioncontroller",
            "com.google.android.permissioncontroller",
            "com.android.packageinstaller",
            "com.google.android.packageinstaller",
            "com.android.vending",
        )
    }
}
