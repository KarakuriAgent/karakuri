package app.hermes.voiceassistant.tools

import app.hermes.voiceassistant.accessibility.GestureKind
import app.hermes.voiceassistant.accessibility.NavigateAction
import app.hermes.voiceassistant.accessibility.ScreenController
import app.hermes.voiceassistant.accessibility.ScreenResult
import app.hermes.voiceassistant.accessibility.ScrollDirection
import app.hermes.voiceassistant.accessibility.UiPoint
import app.hermes.voiceassistant.companion.CompanionToolSchema
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.put

/**
 * 画面を読み、操作する道具。引数はすべて必須にする
 * （省略できると、karakuri の承認の条件が「分からない」になるため）。
 */
fun screenTools(controller: ScreenController): List<AndroidTool> = listOf(
    ScreenTool(
        name = "android_open_app",
        description = "ユーザーのスマホでアプリを開き、開いた画面を返す。",
        risk = ToolRiskLevel.SAFE_ACTION,
        properties = mapOf("app" to string("アプリの表示名かパッケージ名")),
    ) { controller.openApp(it.text("app")) },
    ScreenTool(
        name = "android_open_url",
        description = "ユーザーのスマホで URL を開き、開いた画面を返す。Web ページかアプリ用のリンクだけ。",
        risk = ToolRiskLevel.SAFE_ACTION,
        properties = mapOf("url" to string("開く URL")),
    ) { controller.openUrl(it.text("url")) },
    ScreenTool(
        name = "android_read_screen",
        description = "ユーザーのスマホに今出ている画面を、文字の一覧で返す。[s1-2] のような番号は、押したり入力したりできる要素。",
        risk = ToolRiskLevel.READ_ONLY,
        properties = emptyMap(),
    ) { controller.readScreen() },
    ScreenTool(
        name = "android_wait",
        description = "ユーザーのスマホの画面に文字が出るまで待ち、画面を返す。読み込みを待つときに使う。",
        risk = ToolRiskLevel.READ_ONLY,
        properties = mapOf(
            "text" to string("待つ文字。空なら、秒数だけ待つ"),
            "seconds" to buildJsonObject {
                put("type", "integer")
                put("minimum", 1)
                put("maximum", ScreenController.MAX_WAIT_SECONDS)
                put("description", "待つ長さの上限（秒）")
            },
        ),
    ) { controller.waitFor(it.text("text"), it.number("seconds") ?: DEFAULT_WAIT_SECONDS) },
    ScreenTool(
        name = "android_tap",
        description = "ユーザーのスマホで、画面の要素を押し、押した後の画面を返す。app・ref・label は、android_read_screen などが返した画面のとおりに書く。",
        risk = ToolRiskLevel.SAFE_ACTION,
        properties = mapOf(
            "app" to string(APP),
            "ref" to string(REF),
            "label" to string("その要素の「」の中の名前。画面と違うと押さない"),
            "long" to boolean("長押しするか"),
        ),
    ) { controller.tap(it.text("app"), it.text("ref"), it.text("label"), it.flag("long")) },
    ScreenTool(
        name = "android_input_text",
        description = "ユーザーのスマホの入力欄の中身を、text に置き換える。app・ref・label は画面のとおりに書く。",
        risk = ToolRiskLevel.SAFE_ACTION,
        properties = mapOf(
            "app" to string(APP),
            "ref" to string(REF),
            "label" to string("入力欄の「」の中の名前"),
            "text" to string("入れる文章。空なら消す"),
            "enter" to boolean("入れた後に確定キーを押すか。検索に使う。アプリによっては送信になる"),
        ),
    ) { controller.inputText(it.text("app"), it.text("ref"), it.text("label"), it.text("text"), it.flag("enter")) },
    ScreenTool(
        name = "android_scroll",
        description = "ユーザーのスマホで、画面の「一覧」をスクロールする。",
        risk = ToolRiskLevel.SAFE_ACTION,
        properties = mapOf(
            "app" to string(APP),
            "ref" to string("一覧の番号"),
            "direction" to choice(ScrollDirection.entries.map { it.wireName }, "続きを見たい向き"),
        ),
    ) { args ->
        val direction = ScrollDirection.entries.firstOrNull { it.wireName == args.text("direction") }
        if (direction == null) {
            ScreenController.failed("direction は up、down、left、right のどれかにしてください。")
        } else {
            controller.scroll(args.text("app"), args.text("ref"), direction)
        }
    },
    ScreenTool(
        name = "android_screenshot",
        description = "ユーザーのスマホの画面を画像で返す。文字で読めない画面にだけ使う。",
        risk = ToolRiskLevel.READ_ONLY,
        properties = emptyMap(),
    ) { controller.screenshot() },
    ScreenTool(
        name = "android_gesture",
        description = "ユーザーのスマホで、android_screenshot の画像の上の位置を指定して操作する。要素の番号がない画面にだけ使う。",
        risk = ToolRiskLevel.SAFE_ACTION,
        properties = mapOf(
            "app" to string(APP),
            "screen" to string("画像の番号（例：s12）"),
            "kind" to choice(GestureKind.entries.map { it.wireName }, "押す、長押し、なぞる、縮める、広げる"),
            "x" to integer("画像の上の横の位置"),
            "y" to integer("画像の上の縦の位置"),
            "x2" to integer("swipe の終わりの横の位置。ほかは 0"),
            "y2" to integer("swipe の終わりの縦の位置。ほかは 0"),
            "label" to string("何を操作するか"),
        ),
    ) { args ->
        val kind = GestureKind.entries.firstOrNull { it.wireName == args.text("kind") }
        val points = listOf("x", "y", "x2", "y2").map { args.number(it) }
        val (x, y, x2, y2) = points
        if (kind == null || x == null || y == null || (kind == GestureKind.SWIPE && (x2 == null || y2 == null))) {
            ScreenController.failed("kind と座標を確かめてください。操作していません。")
        } else {
            controller.gesture(
                appName = args.text("app"),
                screen = args.text("screen"),
                kind = kind,
                from = UiPoint(x, y),
                to = UiPoint(x2 ?: 0, y2 ?: 0),
                label = args.text("label"),
            )
        }
    },
    ScreenTool(
        name = "android_navigate",
        description = "ユーザーのスマホで、戻る（back）、ホーム（home）、最近使ったアプリ（recents）、通知欄（notifications）を操作する。",
        risk = ToolRiskLevel.SAFE_ACTION,
        properties = mapOf(
            "action" to choice(NavigateAction.entries.map { it.wireName }, "操作"),
        ),
    ) { args ->
        val action = NavigateAction.entries.firstOrNull { it.wireName == args.text("action") }
        if (action == null) {
            ScreenController.failed("action は back、home、recents、notifications のどれかにしてください。")
        } else {
            controller.navigate(action)
        }
    },
    ScreenTool(
        name = "android_read_notifications",
        description = "ユーザーのスマホに今出ている通知を、新しい順に返す。",
        risk = ToolRiskLevel.READ_ONLY,
        properties = emptyMap(),
    ) { controller.readNotifications() },
)

private const val DEFAULT_WAIT_SECONDS = 5
private const val APP = "画面の 1 行目の（）の中のパッケージ名"
private const val REF = "要素の番号（例：s12-3）"

private fun string(description: String): JsonObject = buildJsonObject {
    put("type", "string")
    put("description", description)
}

private fun boolean(description: String): JsonObject = buildJsonObject {
    put("type", "boolean")
    put("description", description)
}

private fun integer(description: String): JsonObject = buildJsonObject {
    put("type", "integer")
    put("description", description)
}

private fun choice(values: List<String>, description: String): JsonObject = buildJsonObject {
    put("type", "string")
    put("enum", JsonArray(values.map { JsonPrimitive(it) }))
    put("description", description)
}

private fun JsonObject.flag(key: String): Boolean = text(key) == "true"

/** 小数で書くモデルもある */
private fun JsonObject.number(key: String): Int? = text(key).toDoubleOrNull()?.takeIf { it.isFinite() }?.toInt()

private fun JsonObject.text(key: String): String = (this[key] as? JsonPrimitive)?.contentOrNull.orEmpty()

private class ScreenTool(
    name: String,
    description: String,
    risk: ToolRiskLevel,
    properties: Map<String, JsonObject>,
    private val run: suspend (JsonObject) -> ScreenResult,
) : AndroidTool {
    override val riskLevel: ToolRiskLevel = risk

    override val schema = CompanionToolSchema(
        name = name,
        description = description,
        inputSchema = buildJsonObject {
            put("type", "object")
            put("properties", JsonObject(properties))
            put("required", JsonArray(properties.keys.map { JsonPrimitive(it) }))
            put("additionalProperties", false)
        },
        riskLevel = risk.wireName,
    )

    override suspend fun execute(args: JsonObject): JsonObject = run(args).toJson()
}

fun ScreenResult.toJson(): JsonObject = buildJsonObject {
    put("ok", ok)
    put("text", text)
    put("summary", summary)
    if (jpegBase64 != null) {
        put(
            "image",
            buildJsonObject {
                put("mimeType", "image/jpeg")
                put("data", jpegBase64)
            },
        )
    }
}
