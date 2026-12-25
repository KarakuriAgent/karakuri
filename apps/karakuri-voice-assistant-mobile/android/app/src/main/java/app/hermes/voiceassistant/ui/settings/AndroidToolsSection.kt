package app.hermes.voiceassistant.ui.settings

import android.content.Intent
import android.provider.Settings
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import app.hermes.voiceassistant.accessibility.AndroidToolSwitch
import app.hermes.voiceassistant.accessibility.KarakuriAccessibilityService
import app.hermes.voiceassistant.data.AppSettings

private val NoteColor = Color(0x88FFFFFF)
private val WarningColor = Color(0xFFEF4444)

/** Bot がスマホを使うための、アクセシビリティ・対象のアプリ・制限の設定 */
@Composable
internal fun AndroidToolsSection(
    settings: AppSettings,
    /** 画面に戻るたびに変わる値。システムの設定を変えて戻ったら、状態を読み直す */
    refreshKey: Int,
    onOpenAppPicker: () -> Unit,
    onSwitch: (Set<AndroidToolSwitch>, Boolean) -> Unit,
    onShowPointer: (Boolean) -> Unit,
    hasUnlockSecret: Boolean,
    onSaveUnlockSecret: (String) -> Unit,
) {
    val context = LocalContext.current
    val serviceEnabled = remember(refreshKey) { KarakuriAccessibilityService.isEnabled(context) }
    var confirming by remember { mutableStateOf<Set<AndroidToolSwitch>>(emptySet()) }
    var editingSecret by remember { mutableStateOf(false) }
    val lifted = settings.androidToolSwitches

    Column(modifier = Modifier.fillMaxWidth()) {
        Spacer(modifier = Modifier.height(8.dp))
        Text(
            text = if (serviceEnabled) "アクセシビリティ：有効" else "アクセシビリティ：無効（画面を読めません）",
            color = if (serviceEnabled) Color.White else WarningColor,
            fontSize = 13.sp,
        )
        if (!serviceEnabled) {
            Text(
                text = "有効にできないときは、スマホの設定でこのアプリの情報を開き、右上のメニューから「制限付き設定を許可」を選んでください。",
                color = NoteColor,
                fontSize = 11.sp,
            )
        }
        OutlinedButton(
            onClick = { runCatching { context.startActivity(Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS)) } },
            modifier = Modifier.fillMaxWidth(),
        ) {
            Text("アクセシビリティの設定を開く", fontSize = 12.sp)
        }
        OutlinedButton(onClick = onOpenAppPicker, modifier = Modifier.fillMaxWidth()) {
            Text("Bot が使うアプリを選択 (${settings.androidToolPackages.size} 件選択中)", fontSize = 12.sp)
        }

        SwitchRow(
            title = "操作の動きを表示",
            note = "Bot が押す場所を、カーソルと軌跡で見せます",
            checked = settings.androidShowPointer,
            onChange = onShowPointer,
        )

        Spacer(modifier = Modifier.height(8.dp))
        Text("制限を外す", color = Color.White, fontSize = 13.sp)
        if (lifted.isNotEmpty()) {
            Text(
                text = "制限を外しています：" + AndroidToolSwitch.entries.filter { it in lifted }.joinToString("、") { it.title },
                color = WarningColor,
                fontSize = 11.sp,
            )
        }
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            TextButton(
                onClick = { confirming = AndroidToolSwitch.entries.toSet() - lifted },
                enabled = lifted.size < AndroidToolSwitch.entries.size,
            ) {
                Text("すべて外す", fontSize = 12.sp)
            }
            TextButton(
                onClick = { onSwitch(AndroidToolSwitch.entries.toSet(), false) },
                enabled = lifted.isNotEmpty(),
            ) {
                Text("すべて戻す", fontSize = 12.sp)
            }
        }
        for (item in AndroidToolSwitch.entries) {
            SwitchRow(
                title = item.title,
                note = item.caution,
                checked = item in lifted,
                onChange = { on -> if (on) confirming = setOf(item) else onSwitch(setOf(item), false) },
            )
            if (item == AndroidToolSwitch.LOCKED && (item in lifted || hasUnlockSecret)) {
                Text(
                    text = "PIN かパスワードのロックを外すには、登録が必要です。この端末の中だけに暗号化して置き、Bot には渡しません。パターンには使えません。",
                    color = NoteColor,
                    fontSize = 11.sp,
                )
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    TextButton(onClick = { editingSecret = true }) {
                        Text(if (hasUnlockSecret) "PIN を変更（登録済み）" else "PIN を登録", fontSize = 12.sp)
                    }
                    if (hasUnlockSecret) {
                        TextButton(onClick = { onSaveUnlockSecret("") }) { Text("PIN を消す", fontSize = 12.sp) }
                    }
                }
            }
        }
    }

    if (editingSecret) {
        UnlockSecretDialog(onSave = onSaveUnlockSecret, onClose = { editingSecret = false })
    }

    if (confirming.isNotEmpty()) {
        AlertDialog(
            onDismissRequest = { confirming = emptySet() },
            title = { Text("制限を外しますか？") },
            text = { Text(confirming.joinToString("\n\n") { "${it.title}\n${it.caution}" }) },
            confirmButton = {
                TextButton(
                    onClick = {
                        onSwitch(confirming, true)
                        confirming = emptySet()
                    },
                ) {
                    Text("外す")
                }
            },
            dismissButton = {
                TextButton(onClick = { confirming = emptySet() }) { Text("やめる") }
            },
        )
    }
}

@Composable
private fun SwitchRow(title: String, note: String, checked: Boolean, onChange: (Boolean) -> Unit) {
    Row(
        modifier = Modifier.fillMaxWidth(),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.SpaceBetween,
    ) {
        Column(modifier = Modifier.weight(1f)) {
            Text(title, color = Color.White, fontSize = 13.sp)
            Text(note, color = NoteColor, fontSize = 11.sp)
        }
        Switch(checked = checked, onCheckedChange = onChange)
    }
}

@Composable
private fun UnlockSecretDialog(onSave: (String) -> Unit, onClose: () -> Unit) {
    // 画面の回転で保存されないよう、rememberSaveable は使わない
    var draft by remember { mutableStateOf("") }
    AlertDialog(
        onDismissRequest = onClose,
        title = { Text("ロックの解除に使う PIN かパスワード") },
        text = {
            OutlinedTextField(
                value = draft,
                onValueChange = { draft = it },
                singleLine = true,
                visualTransformation = PasswordVisualTransformation(),
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password),
            )
        },
        confirmButton = {
            TextButton(
                enabled = draft.isNotEmpty(),
                onClick = {
                    onSave(draft)
                    onClose()
                },
            ) {
                Text("保存")
            }
        },
        dismissButton = {
            TextButton(onClick = onClose) { Text("やめる") }
        },
    )
}
