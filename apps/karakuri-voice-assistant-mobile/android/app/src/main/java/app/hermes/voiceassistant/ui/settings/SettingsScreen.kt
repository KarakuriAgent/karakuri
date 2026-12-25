package app.hermes.voiceassistant.ui.settings

import android.Manifest
import android.app.AlarmManager
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.PowerManager
import android.provider.Settings
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.Login
import androidx.compose.material.icons.automirrored.rounded.Logout
import androidx.compose.material.icons.rounded.Bluetooth
import androidx.compose.material.icons.rounded.BluetoothConnected
import androidx.compose.material.icons.rounded.CheckCircle
import androidx.compose.material.icons.rounded.ContentCopy
import androidx.compose.material.icons.rounded.ContentPaste
import androidx.compose.material.icons.rounded.Download
import androidx.compose.material.icons.rounded.Key
import androidx.compose.material.icons.rounded.Public
import androidx.compose.material.icons.rounded.Refresh
import androidx.compose.material.icons.rounded.Tune
import androidx.compose.material.icons.rounded.Upload
import androidx.compose.material.icons.rounded.Warning
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.Checkbox
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Slider
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.content.ContextCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import app.hermes.voiceassistant.companion.CompanionConnectionState
import app.hermes.voiceassistant.data.AgentPreset
import app.hermes.voiceassistant.data.AgentTriggerSlot
import app.hermes.voiceassistant.data.AppSettings
import app.hermes.voiceassistant.data.AuthMode
import app.hermes.voiceassistant.data.DecodedSettingsBackup
import app.hermes.voiceassistant.data.MicInputSource
import app.hermes.voiceassistant.earfun.EarFunConnectionState
import app.hermes.voiceassistant.eveng2.EvenG2ConnectionState
import app.hermes.voiceassistant.hermes.HermesProfile
import app.hermes.voiceassistant.notification.EvenG2NotificationListenerService
import app.hermes.voiceassistant.ui.login.HermesLoginActivity
import kotlin.math.roundToInt

private val BgDark = Color(0xFF0B0F1E)
private val CardDark = Color(0xFF14182C)
private val AccentCyan = Color(0xFF00D4FF)
private val AccentGreen = Color(0xFF22C55E)
private val AccentWarn = Color(0xFFFBBF24)
private val AccentError = Color(0xFFEF4444)

@OptIn(ExperimentalLayoutApi::class)
@Composable
fun SettingsScreen(
    viewModel: SettingsViewModel,
    onOpenNotificationAppPicker: () -> Unit = {},
    onOpenAndroidToolAppPicker: () -> Unit = {},
    onOpenEvenG2DisplaySettings: () -> Unit = {},
) {
    val context = LocalContext.current
    val lifecycleOwner = LocalLifecycleOwner.current

    val settings by viewModel.settings.collectAsState()
    val authState by viewModel.authState.collectAsState()
    val uiState by viewModel.uiState.collectAsState()
    val evenG2State by viewModel.evenG2State.collectAsState()
    val isScanningG2 by viewModel.isScanningG2.collectAsState()
    val scannedG2Pairs by viewModel.scannedG2Pairs.collectAsState()
    val earFunState by viewModel.earFunState.collectAsState()
    val earFunDebugSummary by viewModel.earFunDebugSummary.collectAsState()
    val bondedEarFunCandidates by viewModel.bondedEarFunCandidates.collectAsState()
    val companionState by viewModel.companionState.collectAsState()
    val recentBotHistory by viewModel.recentBotHistory.collectAsState()
    val toolAuditLog by viewModel.toolAuditLog.collectAsState()
    val hasUnlockSecret by viewModel.hasUnlockSecret.collectAsState()

    var serverUrlDraft by remember(settings.serverUrl) { mutableStateOf(settings.serverUrl) }
    var bridgeUrlDraft by remember(settings.companionBridgeUrl) { mutableStateOf(settings.companionBridgeUrl) }
    var bridgeTokenDraft by remember(authState.companionBridgeToken) {
        mutableStateOf(authState.companionBridgeToken.orEmpty())
    }
    var companionProfileDraft by remember(settings.companionSubscribedProfile) {
        mutableStateOf(settings.companionSubscribedProfile)
    }
    var showCustomBridgeFields by remember {
        mutableStateOf(
            settings.companionBridgeUrl.isNotBlank() ||
                !authState.companionBridgeToken.isNullOrBlank(),
        )
    }
    var selectedPresetSlot by remember { mutableStateOf(AgentTriggerSlot.VOICE_COMMAND) }
    val activePreset = settings.presetFor(selectedPresetSlot)
    var profileDraft by remember(selectedPresetSlot, activePreset.profileName) {
        mutableStateOf(activePreset.profileName)
    }
    var cfClientIdDraft by remember(authState.cfAccessClientId) { mutableStateOf(authState.cfAccessClientId.orEmpty()) }
    var cfClientSecretDraft by remember(authState.cfAccessClientSecret) { mutableStateOf(authState.cfAccessClientSecret.orEmpty()) }
    var showCfTokenFields by remember { mutableStateOf(false) }
    var showApiTokenDialog by remember { mutableStateOf(false) }
    var showPasswordDialog by remember { mutableStateOf(false) }
    var includeAuthInBackup by remember { mutableStateOf(false) }
    var showPasteBackupDialog by remember { mutableStateOf(false) }
    var pendingImportBackup by remember { mutableStateOf<DecodedSettingsBackup?>(null) }
    var permissionRefreshKey by remember { mutableIntStateOf(0) }

    DisposableEffect(lifecycleOwner) {
        val observer = LifecycleEventObserver { _, event ->
            when (event) {
                Lifecycle.Event.ON_RESUME -> {
                    viewModel.setAppForeground(true)
                    permissionRefreshKey += 1
                }
                Lifecycle.Event.ON_PAUSE -> {
                    viewModel.setAppForeground(false)
                }
                else -> Unit
            }
        }
        lifecycleOwner.lifecycle.addObserver(observer)
        onDispose { lifecycleOwner.lifecycle.removeObserver(observer) }
    }

    val loginLauncher = rememberLauncherForActivityResult(
        ActivityResultContracts.StartActivityForResult(),
    ) {
        viewModel.onWebViewLoginReturned()
    }

    val exportBackupLauncher = rememberLauncherForActivityResult(
        ActivityResultContracts.CreateDocument("application/json"),
    ) { uri ->
        if (uri != null) {
            viewModel.exportSettingsBackupToUri(uri, includeAuthCredentials = includeAuthInBackup)
        }
    }

    val importBackupLauncher = rememberLauncherForActivityResult(
        ActivityResultContracts.OpenDocument(),
    ) { uri ->
        if (uri != null) {
            viewModel.parseSettingsBackupFromUri(uri) { decoded ->
                pendingImportBackup = decoded
            }
        }
    }

    val hasNotificationAccess = remember(permissionRefreshKey) {
        EvenG2NotificationListenerService.isNotificationAccessGranted(context)
    }
    val isBatteryUnrestricted = remember(permissionRefreshKey) {
        val pm = context.getSystemService(PowerManager::class.java)
        pm?.isIgnoringBatteryOptimizations(context.packageName) == true
    }
    val canScheduleExactAlarms = remember(permissionRefreshKey) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            val am = context.getSystemService(AlarmManager::class.java)
            am?.canScheduleExactAlarms() == true
        } else {
            true
        }
    }

    val permissionLauncher = rememberLauncherForActivityResult(
        ActivityResultContracts.RequestMultiplePermissions(),
    ) {
        permissionRefreshKey += 1
    }

    val hasMicPermission = remember(permissionRefreshKey) {
        ContextCompat.checkSelfPermission(context, Manifest.permission.RECORD_AUDIO) ==
            PackageManager.PERMISSION_GRANTED
    }
    val hasOverlayPermission = remember(permissionRefreshKey) {
        Settings.canDrawOverlays(context)
    }
    val hasBlePermissions = remember(permissionRefreshKey) {
        ContextCompat.checkSelfPermission(context, Manifest.permission.BLUETOOTH_SCAN) ==
            PackageManager.PERMISSION_GRANTED &&
            ContextCompat.checkSelfPermission(context, Manifest.permission.BLUETOOTH_CONNECT) ==
            PackageManager.PERMISSION_GRANTED
    }
    val hasNotificationPermission = remember(permissionRefreshKey) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) ==
                PackageManager.PERMISSION_GRANTED
        } else {
            true
        }
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(BgDark)
            .statusBarsPadding()
            .verticalScroll(rememberScrollState())
            .padding(horizontal = 16.dp, vertical = 14.dp),
        verticalArrangement = Arrangement.spacedBy(14.dp),
    ) {
        // Title
        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.SpaceBetween,
        ) {
            Column {
                Text(
                    text = "Karakuri Voice 設定",
                    color = Color.White,
                    fontSize = 22.sp,
                    fontWeight = FontWeight.Bold,
                )
                Text(
                    text = "デジタルアシスタント / VOICE_COMMAND 起動設定",
                    color = Color(0x99FFFFFF),
                    fontSize = 12.sp,
                )
            }
            if (uiState.isLoadingMetadata || uiState.isLoggingInBrowser) {
                CircularProgressIndicator(
                    modifier = Modifier.size(22.dp),
                    strokeWidth = 2.dp,
                    color = AccentCyan,
                )
            }
        }

        // Feedback banners
        uiState.errorMessage?.let { msg ->
            Card(
                colors = CardDefaults.cardColors(containerColor = AccentError.copy(alpha = 0.16f)),
                shape = RoundedCornerShape(12.dp),
            ) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(12.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Icon(Icons.Rounded.Warning, contentDescription = null, tint = AccentError)
                    Spacer(modifier = Modifier.width(8.dp))
                    Text(msg, color = Color.White, fontSize = 13.sp, modifier = Modifier.weight(1f))
                    TextButton(onClick = { viewModel.clearBanner() }) {
                        Text("閉じる", color = AccentError)
                    }
                }
            }
        }
        uiState.infoMessage?.let { msg ->
            Card(
                colors = CardDefaults.cardColors(containerColor = AccentGreen.copy(alpha = 0.15f)),
                shape = RoundedCornerShape(12.dp),
            ) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(12.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Icon(Icons.Rounded.CheckCircle, contentDescription = null, tint = AccentGreen)
                    Spacer(modifier = Modifier.width(8.dp))
                    Text(msg, color = Color.White, fontSize = 13.sp, modifier = Modifier.weight(1f))
                }
            }
        }

        // 1. Karakuri Connection & Login
        SettingsCard(title = "Karakuri 接続・ログイン") {
            OutlinedTextField(
                value = serverUrlDraft,
                onValueChange = {
                    serverUrlDraft = it
                    viewModel.updateServerUrl(it)
                },
                label = { Text("サーバー URL") },
                placeholder = { Text(AppSettings.SERVER_URL_PLACEHOLDER) },
                singleLine = true,
                modifier = Modifier.fillMaxWidth(),
            )

            Spacer(modifier = Modifier.height(10.dp))

            val authSummary = buildString {
                if (authState.hasCloudflareServiceToken) append("CF Service Token")
                else if (authState.hasCloudflareCookie) append("Cookie 取得済")
                if (authState.authMode != AuthMode.NONE) {
                    if (isNotEmpty()) append(" / ")
                    append(
                        when (authState.authMode) {
                            AuthMode.API_TOKEN -> "Karakuri API トークン認証済"
                            AuthMode.NATIVE_PKCE -> "PKCE 認証済"
                            AuthMode.COOKIE_SESSION -> "セッション認証済"
                            AuthMode.SESSION_TOKEN -> "トークン取得済"
                            AuthMode.NONE -> ""
                        },
                    )
                }
                if (isEmpty()) append("未ログイン")
            }

            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Box(
                    modifier = Modifier
                        .size(9.dp)
                        .clip(CircleShape)
                        .background(if (authState.hasHermesCredentials) AccentGreen else AccentWarn),
                )
                Text(
                    text = authSummary + (authState.userLabel?.takeIf { it.isNotBlank() }?.let { " ($it)" } ?: ""),
                    color = Color(0xCCFFFFFF),
                    fontSize = 13.sp,
                )
            }

            Spacer(modifier = Modifier.height(10.dp))

            // Primary login: RFC 8252 external browser PKCE OAuth (/auth/native/authorize -> /auth/native/token)
            Button(
                onClick = {
                    if (uiState.isLoggingInBrowser) {
                        viewModel.cancelBrowserLogin()
                    } else {
                        viewModel.loginWithExternalBrowser(serverUrlDraft) { authorizeUrl ->
                            runCatching {
                                val browserIntent = Intent(Intent.ACTION_VIEW, Uri.parse(authorizeUrl)).apply {
                                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                                }
                                context.startActivity(browserIntent)
                                true
                            }.getOrDefault(false)
                        }
                    }
                },
                enabled = serverUrlDraft.isNotBlank() && !uiState.isLoggingInPassword,
                modifier = Modifier.fillMaxWidth(),
                colors = ButtonDefaults.buttonColors(
                    containerColor = if (uiState.isLoggingInBrowser) AccentWarn else AccentCyan,
                    contentColor = BgDark,
                ),
            ) {
                Icon(Icons.Rounded.Public, contentDescription = null, modifier = Modifier.size(18.dp))
                Spacer(modifier = Modifier.width(6.dp))
                Text(if (uiState.isLoggingInBrowser) "ブラウザログインをキャンセル" else "ブラウザでログイン (PKCE)")
            }

            Spacer(modifier = Modifier.height(8.dp))

            // Secondary auth options: WebView (Cloudflare Cookie + PKCE), API Token, Logout
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                OutlinedButton(
                    onClick = {
                        val url = AppSettings.normalizeBaseUrl(serverUrlDraft)
                        viewModel.updateServerUrl(url)
                        if (url.isNotBlank()) {
                            loginLauncher.launch(HermesLoginActivity.createIntent(context, url))
                        }
                    },
                    enabled = serverUrlDraft.isNotBlank(),
                    modifier = Modifier.weight(1f),
                ) {
                    Icon(Icons.AutoMirrored.Rounded.Login, contentDescription = null, modifier = Modifier.size(16.dp))
                    Spacer(modifier = Modifier.width(6.dp))
                    Text("WebViewログイン", fontSize = 12.sp)
                }

                OutlinedButton(
                    onClick = { showApiTokenDialog = true },
                    enabled = serverUrlDraft.isNotBlank() && !uiState.isLoggingInPassword,
                ) {
                    Icon(Icons.Rounded.Key, contentDescription = "API トークン認証", modifier = Modifier.size(18.dp))
                }

                if (authState.hasHermesCredentials || authState.hasCloudflareCookie) {
                    OutlinedButton(onClick = { viewModel.logout() }) {
                        Icon(Icons.AutoMirrored.Rounded.Logout, contentDescription = "ログアウト", modifier = Modifier.size(18.dp))
                    }
                }
            }

            Spacer(modifier = Modifier.height(4.dp))
            TextButton(onClick = { showCfTokenFields = !showCfTokenFields }) {
                Text(
                    text = if (showCfTokenFields) "Cloudflare Service Token 設定を隠す" else "Cloudflare Service Token を設定（任意）",
                    color = Color(0x99FFFFFF),
                    fontSize = 12.sp,
                )
            }

            if (showCfTokenFields) {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    OutlinedTextField(
                        value = cfClientIdDraft,
                        onValueChange = {
                            cfClientIdDraft = it
                            viewModel.updateCloudflareServiceToken(it, cfClientSecretDraft)
                        },
                        label = { Text("CF-Access-Client-Id") },
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth(),
                    )
                    OutlinedTextField(
                        value = cfClientSecretDraft,
                        onValueChange = {
                            cfClientSecretDraft = it
                            viewModel.updateCloudflareServiceToken(cfClientIdDraft, it)
                        },
                        label = { Text("CF-Access-Client-Secret") },
                        singleLine = true,
                        visualTransformation = PasswordVisualTransformation(),
                        modifier = Modifier.fillMaxWidth(),
                    )
                }
            }
        }

        // 2. Agent Profile, Model & Reasoning Effort (per trigger slot)
        SettingsCard(
            title = "プロファイル・モデル設定",
            trailing = {
                IconButton(
                    onClick = { viewModel.refreshServerMetadata() },
                    enabled = !uiState.isLoadingMetadata,
                ) {
                    Icon(Icons.Rounded.Refresh, contentDescription = "再取得", tint = AccentCyan)
                }
            },
        ) {
            val rightEnabled = settings.presetFor(AgentTriggerSlot.EARFUN_RIGHT_TAP).enabled

            LaunchedEffect(selectedPresetSlot) {
                if (selectedPresetSlot == AgentTriggerSlot.EARFUN_LEFT_TAP) {
                    selectedPresetSlot = AgentTriggerSlot.VOICE_COMMAND
                }
            }

            Text("トリガー別の設定対象", color = Color(0x99FFFFFF), fontSize = 12.sp)
            Spacer(modifier = Modifier.height(6.dp))
            FlowRow(
                horizontalArrangement = Arrangement.spacedBy(6.dp),
                verticalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                FilterChip(
                    selected = selectedPresetSlot == AgentTriggerSlot.VOICE_COMMAND,
                    onClick = {
                        selectedPresetSlot = AgentTriggerSlot.VOICE_COMMAND
                        viewModel.onPresetTabSelected(AgentTriggerSlot.VOICE_COMMAND)
                    },
                    label = { Text("長押し / 通常", fontSize = 12.sp) },
                )
                FilterChip(
                    selected = selectedPresetSlot == AgentTriggerSlot.EARFUN_RIGHT_TAP,
                    onClick = {
                        selectedPresetSlot = AgentTriggerSlot.EARFUN_RIGHT_TAP
                        viewModel.onPresetTabSelected(AgentTriggerSlot.EARFUN_RIGHT_TAP)
                    },
                    label = {
                        Text(
                            if (rightEnabled) "右1回タップ ●" else "右1回タップ",
                            fontSize = 12.sp,
                        )
                    },
                )
            }

            Spacer(modifier = Modifier.height(10.dp))

            if (selectedPresetSlot != AgentTriggerSlot.VOICE_COMMAND) {
                val sideTitle = if (selectedPresetSlot == AgentTriggerSlot.EARFUN_LEFT_TAP) {
                    "左 1 回タップで起動する"
                } else {
                    "右 1 回タップで起動する"
                }
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.SpaceBetween,
                ) {
                    Column(modifier = Modifier.weight(1f)) {
                        Text(sideTitle, color = Color.White, fontSize = 14.sp)
                        Text(
                            if (activePreset.enabled) {
                                "待機中の1回タップで下のプロファイル・モデル設定を使って起動します"
                            } else {
                                "無効（待機中の1回タップでは起動しません）"
                            },
                            color = Color(0x99FFFFFF),
                            fontSize = 11.sp,
                        )
                    }
                    Switch(
                        checked = activePreset.enabled,
                        onCheckedChange = { viewModel.updatePresetEnabled(selectedPresetSlot, it) },
                    )
                }
                if (!activePreset.enabled) {
                    Spacer(modifier = Modifier.height(4.dp))
                } else {
                    Spacer(modifier = Modifier.height(10.dp))
                }
            }

            if (selectedPresetSlot == AgentTriggerSlot.VOICE_COMMAND || activePreset.enabled) {
                // Profile selector
                var profileMenuExpanded by remember(selectedPresetSlot) { mutableStateOf(false) }
                val activeProfileLabel = uiState.profiles
                    .firstOrNull { it.effectiveProfileParam == activePreset.profileName }
                    ?.label
                    ?: activePreset.profileName.ifBlank { "default (メインエージェント)" }

                Text("接続プロファイル", color = Color(0x99FFFFFF), fontSize = 12.sp)
                Spacer(modifier = Modifier.height(4.dp))
                if (uiState.profiles.isNotEmpty()) {
                    Box(modifier = Modifier.fillMaxWidth()) {
                        OutlinedButton(
                            onClick = { profileMenuExpanded = true },
                            modifier = Modifier.fillMaxWidth(),
                        ) {
                            Text(
                                text = activeProfileLabel,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                                modifier = Modifier.weight(1f),
                            )
                        }
                        DropdownMenu(
                            expanded = profileMenuExpanded,
                            onDismissRequest = { profileMenuExpanded = false },
                        ) {
                            for (profile in uiState.profiles) {
                                DropdownMenuItem(
                                    text = {
                                        Column {
                                            Text(profile.label, fontWeight = FontWeight.Medium)
                                            if (profile.model.isNotBlank()) {
                                                Text(
                                                    "${profile.provider}/${profile.model}",
                                                    fontSize = 11.sp,
                                                    color = Color.Gray,
                                                )
                                            }
                                        }
                                    },
                                    onClick = {
                                        profileMenuExpanded = false
                                        profileDraft = profile.effectiveProfileParam
                                        viewModel.updatePresetProfile(selectedPresetSlot, profile.effectiveProfileParam)
                                    },
                                )
                            }
                        }
                    }
                    Spacer(modifier = Modifier.height(8.dp))
                }

                OutlinedTextField(
                    value = profileDraft,
                    onValueChange = {
                        profileDraft = it
                        viewModel.updatePresetProfile(selectedPresetSlot, it)
                    },
                    label = { Text("プロファイル名（空欄 = メインエージェント）") },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth(),
                )

                Spacer(modifier = Modifier.height(12.dp))

                // Session mode selector (Bot Chat vs New Session)
                Text("セッション方式", color = Color(0x99FFFFFF), fontSize = 12.sp)
                Spacer(modifier = Modifier.height(4.dp))
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    FilterChip(
                        selected = activePreset.useBotChat,
                        onClick = { viewModel.updatePresetUseBotChat(selectedPresetSlot, true) },
                        label = { Text("Bot Chat (他Bot連携)", fontSize = 12.sp) },
                    )
                    FilterChip(
                        selected = !activePreset.useBotChat,
                        onClick = { viewModel.updatePresetUseBotChat(selectedPresetSlot, false) },
                        label = { Text("新規セッション", fontSize = 12.sp) },
                    )
                }
                Text(
                    text = if (activePreset.useBotChat) {
                        "正規の Bot Chat に接続し、他 Bot との連携 (message_agent) が使えます"
                    } else {
                        "起動ごとに独立した新規チャットセッションを作成します"
                    },
                    color = Color(0x88FFFFFF),
                    fontSize = 11.sp,
                )

                Spacer(modifier = Modifier.height(12.dp))

                // Model selector (scoped to the active tab's profile)
                var modelMenuExpanded by remember(selectedPresetSlot) { mutableStateOf(false) }
                val activeProviders = uiState.providersForProfile(activePreset.profileName)
                val flatModels = remember(activeProviders) {
                    activeProviders.flatMap { provider ->
                        provider.models.map { model -> provider.slug to model }
                    }
                }
                val currentModelLabel = if (activePreset.modelId.isBlank()) {
                    "プロファイルのデフォルトモデル"
                } else if (activePreset.modelProvider.isNotBlank()) {
                    "${activePreset.modelProvider} / ${activePreset.modelId}"
                } else {
                    activePreset.modelId
                }

                Text("モデル", color = Color(0x99FFFFFF), fontSize = 12.sp)
                Spacer(modifier = Modifier.height(4.dp))
                Box(modifier = Modifier.fillMaxWidth()) {
                    OutlinedButton(
                        onClick = { modelMenuExpanded = true },
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        Text(
                            text = currentModelLabel,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.weight(1f),
                        )
                    }
                    DropdownMenu(
                        expanded = modelMenuExpanded,
                        onDismissRequest = { modelMenuExpanded = false },
                    ) {
                        DropdownMenuItem(
                            text = { Text("プロファイルのデフォルト") },
                            onClick = {
                                modelMenuExpanded = false
                                viewModel.updatePresetModel(selectedPresetSlot, "", "")
                            },
                        )
                        for ((providerSlug, modelId) in flatModels) {
                            DropdownMenuItem(
                                text = { Text("$providerSlug / $modelId") },
                                onClick = {
                                    modelMenuExpanded = false
                                    viewModel.updatePresetModel(selectedPresetSlot, modelId, providerSlug)
                                },
                            )
                        }
                    }
                }

                Spacer(modifier = Modifier.height(12.dp))

                // Reasoning Effort chips
                Text("Reasoning Effort", color = Color(0x99FFFFFF), fontSize = 12.sp)
                Spacer(modifier = Modifier.height(6.dp))
                FlowRow(
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                    verticalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    for (effort in AppSettings.REASONING_EFFORTS) {
                        val label = effort.ifBlank { "デフォルト" }
                        FilterChip(
                            selected = activePreset.reasoningEffort == effort,
                            onClick = { viewModel.updatePresetReasoningEffort(selectedPresetSlot, effort) },
                            label = { Text(label, fontSize = 12.sp) },
                        )
                    }
                }
            }
        }

        // 3. System Assistant & Voice Settings
        SettingsCard(title = "音声・アシスタント設定") {
            PermissionRow(
                label = "デジタルアシスタント登録",
                granted = true,
                actionLabel = "システム設定を開く",
                onAction = {
                    val intent = Intent(Settings.ACTION_VOICE_INPUT_SETTINGS)
                    runCatching { context.startActivity(intent) }
                        .onFailure { context.startActivity(Intent(Settings.ACTION_SETTINGS)) }
                },
            )
            HorizontalDivider(color = Color(0x1AFFFFFF), modifier = Modifier.padding(vertical = 6.dp))
            PermissionRow(
                label = "オーバーレイ表示権限",
                granted = hasOverlayPermission,
                actionLabel = if (hasOverlayPermission) "許可済" else "許可する",
                onAction = {
                    context.startActivity(
                        Intent(
                            Settings.ACTION_MANAGE_OVERLAY_PERMISSION,
                            Uri.parse("package:${context.packageName}"),
                        ),
                    )
                },
            )
            HorizontalDivider(color = Color(0x1AFFFFFF), modifier = Modifier.padding(vertical = 6.dp))
            PermissionRow(
                label = "マイク / 通知権限",
                granted = hasMicPermission && hasNotificationPermission,
                actionLabel = if (hasMicPermission && hasNotificationPermission) "許可済" else "許可する",
                onAction = {
                    val perms = buildList {
                        add(Manifest.permission.RECORD_AUDIO)
                        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                            add(Manifest.permission.POST_NOTIFICATIONS)
                        }
                    }.toTypedArray()
                    permissionLauncher.launch(perms)
                },
            )
            HorizontalDivider(color = Color(0x1AFFFFFF), modifier = Modifier.padding(vertical = 6.dp))
            PermissionRow(
                label = "バッテリー最適化除外（常駐維持）",
                granted = isBatteryUnrestricted,
                actionLabel = if (isBatteryUnrestricted) "制限なし" else "設定する",
                onAction = {
                    val reqIntent = Intent(
                        Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS,
                        Uri.parse("package:${context.packageName}"),
                    )
                    runCatching { context.startActivity(reqIntent) }
                        .onFailure {
                            runCatching {
                                context.startActivity(Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS))
                            }
                        }
                },
            )
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                HorizontalDivider(color = Color(0x1AFFFFFF), modifier = Modifier.padding(vertical = 6.dp))
                PermissionRow(
                    label = "正確なアラーム（画面オフ接続維持）",
                    granted = canScheduleExactAlarms,
                    actionLabel = if (canScheduleExactAlarms) "許可済" else "許可する",
                    onAction = {
                        val reqIntent = Intent(
                            Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM,
                            Uri.parse("package:${context.packageName}"),
                        )
                        runCatching { context.startActivity(reqIntent) }
                            .onFailure {
                                runCatching {
                                    context.startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:${context.packageName}")))
                                }
                            }
                    },
                )
            }

            Spacer(modifier = Modifier.height(14.dp))

            Text("マイク入力ソース", color = Color.White, fontSize = 13.sp)
            Spacer(modifier = Modifier.height(6.dp))
            FlowRow(
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                FilterChip(
                    selected = settings.micInputSource == MicInputSource.BUILT_IN,
                    onClick = { viewModel.updateMicInputSource(MicInputSource.BUILT_IN) },
                    label = { Text("本体のマイク", fontSize = 12.sp) },
                )
                FilterChip(
                    selected = settings.micInputSource == MicInputSource.BLUETOOTH,
                    onClick = {
                        viewModel.updateMicInputSource(MicInputSource.BLUETOOTH)
                        if (!hasBlePermissions) {
                            permissionLauncher.launch(
                                arrayOf(
                                    Manifest.permission.BLUETOOTH_CONNECT,
                                    Manifest.permission.BLUETOOTH_SCAN,
                                ),
                            )
                        }
                    },
                    label = { Text("Bluetooth マイク", fontSize = 12.sp) },
                )
                FilterChip(
                    selected = settings.micInputSource == MicInputSource.EVEN_G2,
                    onClick = {
                        viewModel.updateMicInputSource(MicInputSource.EVEN_G2)
                        if (!hasBlePermissions) {
                            permissionLauncher.launch(
                                arrayOf(
                                    Manifest.permission.BLUETOOTH_CONNECT,
                                    Manifest.permission.BLUETOOTH_SCAN,
                                ),
                            )
                        }
                    },
                    label = { Text("Even G2 のマイク", fontSize = 12.sp) },
                )
            }
            val micDescription = when (settings.micInputSource) {
                MicInputSource.BUILT_IN ->
                    "スマホ本体のマイクで音声認識します（読み上げはA2DP高音質のまま再生）"
                MicInputSource.BLUETOOTH ->
                    "接続中のBluetoothイヤホン／ヘッドセットのマイクを使用します（未接続時は本体マイクへ自動切替）"
                MicInputSource.EVEN_G2 -> when {
                    Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU ->
                        "Even G2 マイクは Android 13 以降に対応しています（現在は本体マイクへフォールバックします）"
                    !settings.hasPairedEvenG2 ->
                        "下の「Even G2 連携」でグラスをスキャン・選択してください（未接続時は本体マイクへ自動切替）"
                    else ->
                        "Even G2 内蔵マイク（BLE LC3 ストリーム）を使用します（未接続時は本体マイクへ自動切替）"
                }
            }
            Text(
                text = micDescription,
                color = if (
                    settings.micInputSource == MicInputSource.EVEN_G2 &&
                    (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU || !settings.hasPairedEvenG2)
                ) {
                    AccentWarn
                } else {
                    Color(0x88FFFFFF)
                },
                fontSize = 11.sp,
            )

            Spacer(modifier = Modifier.height(12.dp))

            Text(
                text = "読み上げ速度: ${"%.1f".format(settings.ttsSpeechRate)}x",
                color = Color.White,
                fontSize = 13.sp,
            )
            Slider(
                value = settings.ttsSpeechRate,
                onValueChange = { viewModel.updateTtsSpeechRate(it) },
                valueRange = 0.6f..1.8f,
                steps = 11,
            )

            Spacer(modifier = Modifier.height(6.dp))

            Text(
                text = "無音自動終了タイムアウト: ${settings.silenceTimeoutSeconds} 秒",
                color = Color.White,
                fontSize = 13.sp,
            )
            Slider(
                value = settings.silenceTimeoutSeconds.toFloat(),
                onValueChange = { viewModel.updateSilenceTimeout(it.roundToInt()) },
                valueRange = 5f..60f,
                steps = 10,
            )
        }

        // 4. Even G2 BLE Direct Connection
        SettingsCard(title = "Even G2 連携 (BLE直接接続)") {
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween,
            ) {
                Column(modifier = Modifier.weight(1f)) {
                    Text("読み上げ連動表示を有効化", color = Color.White, fontSize = 14.sp)
                    Text(
                        "接続中のみ音声読み上げに合わせてG2にも表示します",
                        color = Color(0x99FFFFFF),
                        fontSize = 12.sp,
                    )
                }
                Switch(
                    checked = settings.evenG2Enabled,
                    onCheckedChange = { viewModel.updateEvenG2Enabled(it) },
                )
            }

            if (settings.evenG2Enabled) {
                Spacer(modifier = Modifier.height(8.dp))

                Row(
                    modifier = Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.SpaceBetween,
                ) {
                    Column(modifier = Modifier.weight(1f)) {
                        Text("常駐接続を維持（自動再接続）", color = Color.White, fontSize = 14.sp)
                        Text(
                            "画面オフのまま BLE 接続と定期キープアライブを維持します",
                            color = Color(0x99FFFFFF),
                            fontSize = 12.sp,
                        )
                    }
                    Switch(
                        checked = settings.evenG2KeepAlive,
                        onCheckedChange = { viewModel.updateEvenG2KeepAlive(it) },
                    )
                }

                Spacer(modifier = Modifier.height(10.dp))

                if (!hasBlePermissions) {
                    OutlinedButton(
                        onClick = {
                            permissionLauncher.launch(
                                arrayOf(
                                    Manifest.permission.BLUETOOTH_SCAN,
                                    Manifest.permission.BLUETOOTH_CONNECT,
                                ),
                            )
                        },
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        Icon(Icons.Rounded.Bluetooth, contentDescription = null)
                        Spacer(modifier = Modifier.width(6.dp))
                        Text("Bluetooth 権限を許可")
                    }
                } else {
                    val g2StatusText = when (val st = evenG2State) {
                        EvenG2ConnectionState.Disconnected -> "未接続"
                        EvenG2ConnectionState.Connecting -> "BLE 接続中…"
                        EvenG2ConnectionState.Authenticating -> "G2 認証ハンドシェイク中…"
                        is EvenG2ConnectionState.Connected -> {
                            val sides = buildList {
                                if (st.leftConnected) add("L")
                                if (st.rightConnected) add("R")
                            }.joinToString("+")
                            "接続済 ($sides)"
                        }
                        is EvenG2ConnectionState.Error -> "エラー: ${st.message}"
                    }

                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        Icon(
                            imageVector = if (evenG2State is EvenG2ConnectionState.Connected) {
                                Icons.Rounded.BluetoothConnected
                            } else {
                                Icons.Rounded.Bluetooth
                            },
                            contentDescription = null,
                            tint = if (evenG2State is EvenG2ConnectionState.Connected) AccentCyan else Color(0x99FFFFFF),
                            modifier = Modifier.size(18.dp),
                        )
                        Text(g2StatusText, color = Color(0xDDFFFFFF), fontSize = 13.sp)
                    }

                    if (settings.hasPairedEvenG2) {
                        Spacer(modifier = Modifier.height(6.dp))
                        Text(
                            text = buildList {
                                if (settings.evenG2LeftAddress.isNotBlank()) {
                                    add("L: ${settings.evenG2LeftName.ifBlank { settings.evenG2LeftAddress }}")
                                }
                                if (settings.evenG2RightAddress.isNotBlank()) {
                                    add("R: ${settings.evenG2RightName.ifBlank { settings.evenG2RightAddress }}")
                                }
                            }.joinToString("\n"),
                            color = Color(0x99FFFFFF),
                            fontSize = 12.sp,
                        )
                    }

                    Spacer(modifier = Modifier.height(10.dp))

                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        Button(
                            onClick = {
                                if (isScanningG2) viewModel.stopEvenG2Scan() else viewModel.startEvenG2Scan()
                            },
                            modifier = Modifier.weight(1f),
                            colors = ButtonDefaults.buttonColors(
                                containerColor = AccentCyan,
                                contentColor = BgDark,
                            ),
                        ) {
                            Text(if (isScanningG2) "スキャン停止" else "G2 をスキャン")
                        }

                        if (settings.hasPairedEvenG2) {
                            OutlinedButton(
                                onClick = {
                                    if (evenG2State is EvenG2ConnectionState.Connected) {
                                        viewModel.disconnectEvenG2()
                                    } else {
                                        viewModel.connectSavedEvenG2()
                                    }
                                },
                            ) {
                                Text(if (evenG2State is EvenG2ConnectionState.Connected) "切断" else "接続")
                            }
                            OutlinedButton(onClick = { viewModel.clearSavedEvenG2() }) {
                                Text("解除")
                            }
                        }
                    }

                    if (isScanningG2) {
                        Spacer(modifier = Modifier.height(8.dp))
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            CircularProgressIndicator(
                                modifier = Modifier.size(16.dp),
                                strokeWidth = 2.dp,
                                color = AccentCyan,
                            )
                            Spacer(modifier = Modifier.width(8.dp))
                            Text(
                                "Even G2 を探索中…（公式Evenアプリ切断状態にしてください）",
                                color = Color(0x99FFFFFF),
                                fontSize = 12.sp,
                            )
                        }
                    }

                    if (scannedG2Pairs.isNotEmpty()) {
                        Spacer(modifier = Modifier.height(8.dp))
                        for (pair in scannedG2Pairs) {
                            Card(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .padding(vertical = 3.dp)
                                    .clickable { viewModel.selectEvenG2Pair(pair) },
                                colors = CardDefaults.cardColors(containerColor = Color(0xFF1E2440)),
                                shape = RoundedCornerShape(10.dp),
                            ) {
                                Column(modifier = Modifier.padding(10.dp)) {
                                    Text(pair.displayTitle, color = Color.White, fontWeight = FontWeight.SemiBold)
                                    Text(pair.summary, color = Color(0xB3FFFFFF), fontSize = 12.sp)
                                }
                            }
                        }
                    }
                }

                Spacer(modifier = Modifier.height(12.dp))
                HorizontalDivider(color = Color(0x1AFFFFFF))
                Spacer(modifier = Modifier.height(10.dp))

                val g2Hw = settings.evenG2HardwareDisplayConfig
                val g2Layout = settings.evenG2DisplayLayout
                val depthText = when (g2Hw.displayDepthLevel) {
                    0 -> "近"
                    2 -> "遠"
                    else -> "中"
                }
                val brightnessText = if (g2Hw.autoBrightness) "自動" else "${g2Hw.brightnessLevel}%"
                val layoutText = if (g2Layout.isDefaultFullScreen) {
                    "全画面"
                } else {
                    "X:${g2Layout.x} Y:${g2Layout.y} ${g2Layout.width}×${g2Layout.height}"
                }

                OutlinedButton(
                    onClick = onOpenEvenG2DisplaySettings,
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Icon(Icons.Rounded.Tune, contentDescription = null, modifier = Modifier.size(18.dp))
                    Spacer(modifier = Modifier.width(8.dp))
                    Text("表示位置・明るさを詳細調整", fontSize = 13.sp)
                }
                Text(
                    text = "明るさ: $brightnessText / 高さ: ${g2Hw.displayHeightLevel} / 距離: $depthText / 枠: $layoutText",
                    color = Color(0x88FFFFFF),
                    fontSize = 11.sp,
                    modifier = Modifier.padding(top = 4.dp),
                )
            }
        }

        // 5. Even G2 Notification Mirroring (G2 display only, read-only, no TTS)
        SettingsCard(title = "Even G2 通知表示 (G2専用)") {
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween,
            ) {
                Column(modifier = Modifier.weight(1f)) {
                    Text("通知を Even G2 へ表示する", color = Color.White, fontSize = 14.sp)
                    Text(
                        "元の通知は変更せず Even G2 だけに一時表示します（読み上げ・スマホ通知追加なし）",
                        color = Color(0x99FFFFFF),
                        fontSize = 12.sp,
                    )
                }
                Switch(
                    checked = settings.evenG2NotificationsEnabled,
                    onCheckedChange = { viewModel.updateEvenG2NotificationsEnabled(it) },
                )
            }

            if (settings.evenG2NotificationsEnabled) {
                Spacer(modifier = Modifier.height(10.dp))

                PermissionRow(
                    label = "通知へのアクセス権限",
                    granted = hasNotificationAccess,
                    actionLabel = if (hasNotificationAccess) "許可済" else "許可する",
                    onAction = {
                        runCatching {
                            context.startActivity(Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS))
                        }.onFailure {
                            context.startActivity(Intent(Settings.ACTION_SETTINGS))
                        }
                    },
                )

                HorizontalDivider(color = Color(0x1AFFFFFF), modifier = Modifier.padding(vertical = 8.dp))

                Text(
                    text = "Even G2 表示時間: ${settings.evenG2NotificationDurationSeconds} 秒",
                    color = Color.White,
                    fontSize = 13.sp,
                )
                Slider(
                    value = settings.evenG2NotificationDurationSeconds.toFloat(),
                    onValueChange = { viewModel.updateEvenG2NotificationDuration(it.roundToInt()) },
                    valueRange = 3f..30f,
                    steps = 26,
                )

                Spacer(modifier = Modifier.height(6.dp))

                OutlinedButton(
                    onClick = onOpenNotificationAppPicker,
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Text(
                        text = "通知対象アプリを選択 (${settings.evenG2NotificationPackages.size} 件選択中)",
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }

                if (settings.evenG2NotificationPackages.isEmpty()) {
                    Spacer(modifier = Modifier.height(4.dp))
                    Text(
                        "まだ対象アプリが選ばれていません。上のボタンから検索して選択してください",
                        color = AccentWarn,
                        fontSize = 11.sp,
                    )
                } else if (!settings.evenG2Enabled || !settings.hasPairedEvenG2) {
                    Spacer(modifier = Modifier.height(4.dp))
                    Text(
                        "※ Even G2 連携を有効にしてペアリングすると通知が表示されます",
                        color = Color(0x99FFFFFF),
                        fontSize = 11.sp,
                    )
                }
            }
        }

        // 6. EarFun Clip 2 SPP Tap-to-Profile Launcher
        SettingsCard(title = "EarFun Clip 2 連携 (タップ別プロファイル)") {
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween,
            ) {
                Column(modifier = Modifier.weight(1f)) {
                    Text("1回タップ監視を有効化 (SPP)", color = Color.White, fontSize = 14.sp)
                    Text(
                        "待機中: 左タップで最新 Bot Chat 再生 / 右タップで音声会話 / 起動中: 停止・キャンセル",
                        color = Color(0x99FFFFFF),
                        fontSize = 12.sp,
                    )
                }
                Switch(
                    checked = settings.earFunEnabled,
                    onCheckedChange = { viewModel.updateEarFunEnabled(it) },
                )
            }

            if (settings.earFunEnabled) {
                Spacer(modifier = Modifier.height(10.dp))

                if (!hasBlePermissions) {
                    OutlinedButton(
                        onClick = {
                            permissionLauncher.launch(
                                arrayOf(
                                    Manifest.permission.BLUETOOTH_SCAN,
                                    Manifest.permission.BLUETOOTH_CONNECT,
                                ),
                            )
                        },
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        Icon(Icons.Rounded.Bluetooth, contentDescription = null)
                        Spacer(modifier = Modifier.width(6.dp))
                        Text("Bluetooth 権限を許可")
                    }
                } else {
                    val earFunStatusText = when (val st = earFunState) {
                        EarFunConnectionState.Disconnected -> "未接続"
                        EarFunConnectionState.Connecting -> "SPP 接続中…"
                        is EarFunConnectionState.Connected -> buildString {
                            append("接続済 (${st.deviceName})")
                            if (st.firmwareVersion.isNotBlank()) {
                                append(" · ${st.firmwareVersion}")
                            }
                        }
                        is EarFunConnectionState.Error -> "エラー: ${st.message}"
                    }

                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        Icon(
                            imageVector = if (earFunState is EarFunConnectionState.Connected) {
                                Icons.Rounded.BluetoothConnected
                            } else {
                                Icons.Rounded.Bluetooth
                            },
                            contentDescription = null,
                            tint = if (earFunState is EarFunConnectionState.Connected) AccentCyan else Color(0x99FFFFFF),
                            modifier = Modifier.size(18.dp),
                        )
                        Text(earFunStatusText, color = Color(0xDDFFFFFF), fontSize = 13.sp)
                    }

                    if (earFunState is EarFunConnectionState.Connected && earFunDebugSummary.isNotBlank()) {
                        Text(
                            text = "SPP 診断: $earFunDebugSummary",
                            color = Color(0x9980DEEA),
                            fontSize = 11.sp,
                            modifier = Modifier.padding(top = 4.dp),
                        )
                    }

                    Text(
                        "※ EarFun 公式アプリが起動中だと SPP が競合するため終了してください",
                        color = Color(0x88FFFFFF),
                        fontSize = 11.sp,
                        modifier = Modifier.padding(top = 4.dp),
                    )

                    if (settings.hasPairedEarFun) {
                        Spacer(modifier = Modifier.height(6.dp))
                        Text(
                            text = "対象イヤホン: ${settings.earFunDeviceName.ifBlank { settings.earFunDeviceAddress }}",
                            color = Color(0x99FFFFFF),
                            fontSize = 12.sp,
                        )
                    }

                    Spacer(modifier = Modifier.height(10.dp))

                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        Button(
                            onClick = { viewModel.refreshBondedEarFunDevices() },
                            modifier = Modifier.weight(1f),
                            colors = ButtonDefaults.buttonColors(
                                containerColor = AccentCyan,
                                contentColor = BgDark,
                            ),
                        ) {
                            Text("ペアリング済から選択")
                        }

                        if (settings.hasPairedEarFun) {
                            OutlinedButton(
                                onClick = {
                                    if (earFunState is EarFunConnectionState.Connected) {
                                        viewModel.disconnectEarFun()
                                    } else {
                                        viewModel.connectSavedEarFun()
                                    }
                                },
                            ) {
                                Text(if (earFunState is EarFunConnectionState.Connected) "切断" else "接続")
                            }
                            OutlinedButton(onClick = { viewModel.clearSavedEarFun() }) {
                                Text("解除")
                            }
                        }
                    }

                    if (bondedEarFunCandidates.isNotEmpty()) {
                        Spacer(modifier = Modifier.height(8.dp))
                        for (dev in bondedEarFunCandidates) {
                            Card(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .padding(vertical = 3.dp)
                                    .clickable { viewModel.selectEarFunDevice(dev) },
                                colors = CardDefaults.cardColors(containerColor = Color(0xFF1E2440)),
                                shape = RoundedCornerShape(10.dp),
                            ) {
                                Column(modifier = Modifier.padding(10.dp)) {
                                    Text(
                                        text = if (dev.isLikelyEarFun) "${dev.name} (推奨)" else dev.name,
                                        color = Color.White,
                                        fontWeight = FontWeight.SemiBold,
                                    )
                                    Text(dev.address, color = Color(0xB3FFFFFF), fontSize = 12.sp)
                                }
                            }
                        }
                    }

                    Spacer(modifier = Modifier.height(14.dp))
                    HorizontalDivider(color = Color(0x1AFFFFFF))
                    Spacer(modifier = Modifier.height(10.dp))

                    val rightSummary = formatPresetSummary(
                        preset = settings.presetFor(AgentTriggerSlot.EARFUN_RIGHT_TAP),
                        profiles = uiState.profiles,
                    )

                    Text("左 1 回タップ: 最新 Bot Chat 履歴を再生 (Even G2 + イヤホン)", color = Color(0xCCFFFFFF), fontSize = 12.sp)
                    Spacer(modifier = Modifier.height(3.dp))
                    Text("右 1 回タップ: $rightSummary", color = Color(0xCCFFFFFF), fontSize = 12.sp)
                    Spacer(modifier = Modifier.height(4.dp))
                    Text(
                        "※ プロファイル・セッション方式・モデル・Reasoning は上の「プロファイル・モデル設定」のタブで設定できます",
                        color = Color(0x88FFFFFF),
                        fontSize = 11.sp,
                    )

                    Spacer(modifier = Modifier.height(12.dp))

                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.SpaceBetween,
                    ) {
                        Column(modifier = Modifier.weight(1f)) {
                            Text("接続中は1回タップの音楽操作を無効化", color = Color.White, fontSize = 13.sp)
                            Text(
                                "割り当て側の1回タップを一時的に「なし」(20 75)へ変更し、切断時に元へ戻します",
                                color = Color(0x88FFFFFF),
                                fontSize = 11.sp,
                            )
                        }
                        Switch(
                            checked = settings.earFunDisableSingleTapMusic,
                            onCheckedChange = { viewModel.updateEarFunDisableSingleTapMusic(it) },
                        )
                    }
                }
            }
        }

        // 7. Companion Bridge (Bidirectional Bot Chat Notifications & Android Tools)
        SettingsCard(title = "双方向通知・Androidツール連携 (Bridge)") {
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween,
            ) {
                Column(modifier = Modifier.weight(1f)) {
                    Text("Companion Bridge に常時接続する", color = Color.White, fontSize = 14.sp)
                    Text(
                        "選択した Bot Chat の自律発話を通知欄・Even G2・イヤホンへ配信し、Android ツールを Karakuri に公開します",
                        color = Color(0x99FFFFFF),
                        fontSize = 11.sp,
                    )
                }
                Switch(
                    checked = settings.companionEnabled,
                    onCheckedChange = { viewModel.updateCompanionEnabled(it) },
                )
            }

            if (settings.companionEnabled) {
                Spacer(modifier = Modifier.height(10.dp))
                val bridgeStatusText = when (val st = companionState) {
                    CompanionConnectionState.Disconnected -> "未接続"
                    CompanionConnectionState.Connecting -> "Bridge 接続中…"
                    is CompanionConnectionState.Connected ->
                        "接続済 (${st.deviceId} / ${st.registeredToolCount} ツール公開中)"
                    is CompanionConnectionState.Error -> "接続エラー: ${st.message}"
                }
                val bridgeStatusColor = when (companionState) {
                    is CompanionConnectionState.Connected -> AccentGreen
                    CompanionConnectionState.Connecting -> AccentWarn
                    is CompanionConnectionState.Error -> AccentError
                    CompanionConnectionState.Disconnected -> Color(0x99FFFFFF)
                }
                Text(
                    text = "状態: $bridgeStatusText",
                    color = bridgeStatusColor,
                    fontSize = 12.sp,
                    fontWeight = FontWeight.Medium,
                )
                Spacer(modifier = Modifier.height(4.dp))
                val effectiveUrl = settings.effectiveCompanionBridgeUrl.ifBlank { "Karakuri URL 未設定" }
                val authModeHint = if (authState.companionBridgeToken.isNullOrBlank()) {
                    "Karakuri ログイン情報を自動使用"
                } else {
                    "個別 Bridge トークンを使用"
                }
                Text(
                    text = "接続先: $effectiveUrl ($authModeHint)",
                    color = Color(0x99FFFFFF),
                    fontSize = 11.sp,
                )

                TextButton(
                    onClick = { showCustomBridgeFields = !showCustomBridgeFields },
                ) {
                    Text(
                        text = if (showCustomBridgeFields) {
                            "▲ 個別 URL / トークン設定を閉じる"
                        } else {
                            "▼ 別サーバー / 個別トークンを使う（通常は設定不要）"
                        },
                        fontSize = 12.sp,
                        color = AccentCyan,
                    )
                }

                if (showCustomBridgeFields) {
                    OutlinedTextField(
                        value = bridgeUrlDraft,
                        onValueChange = {
                            bridgeUrlDraft = it
                            viewModel.updateCompanionBridgeUrl(it)
                        },
                        label = { Text("カスタム Bridge URL（空欄 = Karakuri URL/mobile-bridge）") },
                        placeholder = { Text("https://karakuri.example.com/mobile-bridge") },
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth(),
                    )

                    Spacer(modifier = Modifier.height(8.dp))
                    OutlinedTextField(
                        value = bridgeTokenDraft,
                        onValueChange = {
                            bridgeTokenDraft = it
                            viewModel.updateCompanionBridgeToken(it)
                        },
                        label = { Text("個別認証トークン（空欄 = Karakuri ログインを使用）") },
                        visualTransformation = PasswordVisualTransformation(),
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth(),
                    )
                }

                Spacer(modifier = Modifier.height(10.dp))
                var subProfileMenuExpanded by remember { mutableStateOf(false) }
                val activeSubLabel = uiState.profiles
                    .firstOrNull { it.effectiveProfileParam == settings.companionSubscribedProfile }
                    ?.label
                    ?: settings.companionSubscribedProfile.ifBlank { "default (メインエージェント)" }
                Text("通知を受け取る Bot Chat プロファイル", color = Color(0x99FFFFFF), fontSize = 12.sp)
                Spacer(modifier = Modifier.height(4.dp))
                if (uiState.profiles.isNotEmpty()) {
                    Box(modifier = Modifier.fillMaxWidth()) {
                        OutlinedButton(
                            onClick = { subProfileMenuExpanded = true },
                            modifier = Modifier.fillMaxWidth(),
                        ) {
                            Text(
                                text = activeSubLabel,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                                modifier = Modifier.weight(1f),
                            )
                        }
                        DropdownMenu(
                            expanded = subProfileMenuExpanded,
                            onDismissRequest = { subProfileMenuExpanded = false },
                        ) {
                            for (profile in uiState.profiles) {
                                DropdownMenuItem(
                                    text = { Text(profile.label) },
                                    onClick = {
                                        subProfileMenuExpanded = false
                                        companionProfileDraft = profile.effectiveProfileParam
                                        viewModel.updateCompanionSubscribedProfile(profile.effectiveProfileParam)
                                    },
                                )
                            }
                        }
                    }
                    Spacer(modifier = Modifier.height(6.dp))
                }
                OutlinedTextField(
                    value = companionProfileDraft,
                    onValueChange = {
                        companionProfileDraft = it
                        viewModel.updateCompanionSubscribedProfile(it)
                    },
                    label = { Text("購読プロファイル名（空欄 = メイン）") },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth(),
                )

                Spacer(modifier = Modifier.height(10.dp))
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.SpaceBetween,
                ) {
                    Column(modifier = Modifier.weight(1f)) {
                        Text("受信時に Even G2 へ自動表示", color = Color.White, fontSize = 13.sp)
                        Text("確定メッセージ受信時に Even G2 へ表示します", color = Color(0x88FFFFFF), fontSize = 11.sp)
                    }
                    Switch(
                        checked = settings.companionAutoEvenG2,
                        onCheckedChange = { viewModel.updateCompanionAutoEvenG2(it) },
                    )
                }

                Spacer(modifier = Modifier.height(8.dp))
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.SpaceBetween,
                ) {
                    Column(modifier = Modifier.weight(1f)) {
                        Text("イヤホン接続時に自動読み上げ (TTS)", color = Color.White, fontSize = 13.sp)
                        Text("音楽再生中は音量を下げて読み上げ（未接続時はスピーカー出力しない）", color = Color(0x88FFFFFF), fontSize = 11.sp)
                    }
                    Switch(
                        checked = settings.companionAutoEarphoneTts,
                        onCheckedChange = { viewModel.updateCompanionAutoEarphoneTts(it) },
                    )
                }

                Spacer(modifier = Modifier.height(8.dp))
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.SpaceBetween,
                ) {
                    Column(modifier = Modifier.weight(1f)) {
                        Text("緊急通知のみスピーカー読み上げを許可", color = Color.White, fontSize = 13.sp)
                        Text("priority=urgent の場合のみイヤホン未接続でも読み上げます", color = Color(0x88FFFFFF), fontSize = 11.sp)
                    }
                    Switch(
                        checked = settings.companionSpeakerFallbackUrgent,
                        onCheckedChange = { viewModel.updateCompanionSpeakerFallbackUrgent(it) },
                    )
                }

                Spacer(modifier = Modifier.height(10.dp))
                val maxCharsLabel = if (settings.companionMaxSpokenChars == 0) {
                    "無制限（全文）"
                } else {
                    "${settings.companionMaxSpokenChars} 文字まで（全文は通知欄）"
                }
                Text("自動読み上げ文字数上限: $maxCharsLabel", color = Color.White, fontSize = 12.sp)
                Slider(
                    value = settings.companionMaxSpokenChars.toFloat(),
                    onValueChange = { viewModel.updateCompanionMaxSpokenChars((it / 25f).roundToInt() * 25) },
                    valueRange = 0f..400f,
                )

                Text(
                    "通知直後の返信受付 (Reply Window): ${settings.companionReplyWindowSeconds} 秒",
                    color = Color.White,
                    fontSize = 12.sp,
                )
                Slider(
                    value = settings.companionReplyWindowSeconds.toFloat(),
                    onValueChange = { viewModel.updateCompanionReplyWindowSeconds((it / 5f).roundToInt() * 5) },
                    valueRange = 0f..60f,
                )

                Spacer(modifier = Modifier.height(8.dp))
                HorizontalDivider(color = Color(0x1AFFFFFF))
                Spacer(modifier = Modifier.height(8.dp))

                Row(
                    modifier = Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.SpaceBetween,
                ) {
                    Column(modifier = Modifier.weight(1f)) {
                        Text("Android ツールを Karakuri に公開", color = Color.White, fontSize = 13.sp)
                        Text("Bot が、このスマホの画面と通知を読み、アプリを操作できるようにします", color = Color(0x88FFFFFF), fontSize = 11.sp)
                    }
                    Switch(
                        checked = settings.companionToolsEnabled,
                        onCheckedChange = { viewModel.updateCompanionToolsEnabled(it) },
                    )
                }

                if (settings.companionToolsEnabled) {
                    Spacer(modifier = Modifier.height(6.dp))
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.SpaceBetween,
                    ) {
                        Column(modifier = Modifier.weight(1f)) {
                            Text("操作系ツール (Tier 2) を許可", color = Color.White, fontSize = 13.sp)
                            Text("端末を操作するツールの実行を許可します", color = Color(0x88FFFFFF), fontSize = 11.sp)
                        }
                        Switch(
                            checked = settings.companionAllowTier2Tools,
                            onCheckedChange = { viewModel.updateCompanionAllowTier2Tools(it) },
                        )
                    }
                    AndroidToolsSection(
                        settings = settings,
                        refreshKey = permissionRefreshKey,
                        onOpenAppPicker = onOpenAndroidToolAppPicker,
                        onSwitch = viewModel::setAndroidToolSwitches,
                        onShowPointer = viewModel::updateAndroidShowPointer,
                        hasUnlockSecret = hasUnlockSecret,
                        onSaveUnlockSecret = viewModel::saveUnlockSecret,
                    )
                }

                Spacer(modifier = Modifier.height(10.dp))
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Button(
                        onClick = { viewModel.reconnectCompanionBridge() },
                        modifier = Modifier.weight(1f),
                        colors = ButtonDefaults.buttonColors(
                            containerColor = AccentCyan,
                            contentColor = BgDark,
                        ),
                    ) {
                        Text("Bridge 再接続", fontSize = 12.sp)
                    }
                    OutlinedButton(
                        onClick = { viewModel.replayLatestBotChatNow() },
                        modifier = Modifier.weight(1f),
                    ) {
                        Text("最新履歴を再生 (${recentBotHistory.size})", fontSize = 12.sp)
                    }
                }

                if (toolAuditLog.isNotEmpty()) {
                    Spacer(modifier = Modifier.height(8.dp))
                    Text("最近のツール実行ログ:", color = Color(0x99FFFFFF), fontSize = 11.sp)
                    for (entry in toolAuditLog.take(3)) {
                        Text(
                            text = "• ${entry.toolName} (${entry.callerProfile}): ${entry.summary}",
                            color = if (entry.ok) Color(0xCCFFFFFF) else AccentError,
                            fontSize = 11.sp,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                }
            }
        }

        // 8. Full Settings Backup / Import
        SettingsCard(title = "設定のバックアップ・復元") {
            Text(
                text = "サーバーURL・プロファイル／モデル・音声設定・Even G2（ペアリング・通知・表示位置・明るさ）・EarFun の全設定を JSON で保存／復元できます。",
                color = Color(0x99FFFFFF),
                fontSize = 12.sp,
            )

            Spacer(modifier = Modifier.height(10.dp))

            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween,
            ) {
                Column(modifier = Modifier.weight(1f)) {
                    Text("ログイン情報・認証トークンも含める", color = Color.White, fontSize = 13.sp)
                    Text(
                        text = if (includeAuthInBackup) {
                            "※ OAuth トークン・Cookie・Cloudflare Service Token が平文 JSON に含まれます。厳重に保管してください"
                        } else {
                            "通常は OFF 推奨（認証トークンを除いた全設定のみ書き出します）"
                        },
                        color = if (includeAuthInBackup) AccentWarn else Color(0x88FFFFFF),
                        fontSize = 11.sp,
                    )
                }
                Switch(
                    checked = includeAuthInBackup,
                    onCheckedChange = { includeAuthInBackup = it },
                )
            }

            Spacer(modifier = Modifier.height(12.dp))

            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Button(
                    onClick = {
                        val stamp = SimpleDateFormat("yyyyMMdd-HHmm", Locale.US).format(Date())
                        exportBackupLauncher.launch("karakuri-voice-settings-$stamp.json")
                    },
                    modifier = Modifier.weight(1f),
                    colors = ButtonDefaults.buttonColors(
                        containerColor = AccentCyan,
                        contentColor = BgDark,
                    ),
                ) {
                    Icon(Icons.Rounded.Upload, contentDescription = null, modifier = Modifier.size(16.dp))
                    Spacer(modifier = Modifier.width(6.dp))
                    Text("ファイルへ保存", fontSize = 12.sp)
                }

                OutlinedButton(
                    onClick = {
                        importBackupLauncher.launch(arrayOf("application/json", "text/plain", "*/*"))
                    },
                    modifier = Modifier.weight(1f),
                ) {
                    Icon(Icons.Rounded.Download, contentDescription = null, modifier = Modifier.size(16.dp))
                    Spacer(modifier = Modifier.width(6.dp))
                    Text("ファイルから復元", fontSize = 12.sp)
                }
            }

            Spacer(modifier = Modifier.height(8.dp))

            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                OutlinedButton(
                    onClick = {
                        viewModel.buildSettingsBackupJson(includeAuthCredentials = includeAuthInBackup) { jsonText ->
                            val cm = context.getSystemService(ClipboardManager::class.java)
                            cm?.setPrimaryClip(ClipData.newPlainText("Karakuri Voice Settings", jsonText))
                        }
                    },
                    modifier = Modifier.weight(1f),
                ) {
                    Icon(Icons.Rounded.ContentCopy, contentDescription = null, modifier = Modifier.size(15.dp))
                    Spacer(modifier = Modifier.width(6.dp))
                    Text("JSON をコピー", fontSize = 12.sp)
                }

                OutlinedButton(
                    onClick = { showPasteBackupDialog = true },
                    modifier = Modifier.weight(1f),
                ) {
                    Icon(Icons.Rounded.ContentPaste, contentDescription = null, modifier = Modifier.size(15.dp))
                    Spacer(modifier = Modifier.width(6.dp))
                    Text("貼り付けて復元", fontSize = 12.sp)
                }
            }
        }

        Spacer(modifier = Modifier.height(24.dp))
    }

    if (showApiTokenDialog) {
        ApiTokenLoginDialog(
            initialToken = authState.apiToken.orEmpty(),
            onDismiss = { showApiTokenDialog = false },
            onReadClipboard = {
                val cm = context.getSystemService(ClipboardManager::class.java)
                cm?.primaryClip?.getItemAt(0)?.coerceToText(context)?.toString()?.trim().orEmpty()
            },
            onSubmit = { token ->
                showApiTokenDialog = false
                viewModel.loginWithApiToken(serverUrlDraft, token)
            },
        )
    }

    if (showPasswordDialog) {
        PasswordLoginDialog(
            onDismiss = { showPasswordDialog = false },
            onSubmit = { user, pass ->
                showPasswordDialog = false
                viewModel.loginWithPassword(user, pass)
            },
        )
    }

    if (showPasteBackupDialog) {
        ImportBackupJsonDialog(
            onDismiss = { showPasteBackupDialog = false },
            onReadClipboard = {
                val cm = context.getSystemService(ClipboardManager::class.java)
                cm?.primaryClip?.getItemAt(0)?.coerceToText(context)?.toString().orEmpty()
            },
            onSubmitJson = { rawJson ->
                showPasteBackupDialog = false
                viewModel.parseSettingsBackupJson(rawJson) { decoded ->
                    pendingImportBackup = decoded
                }
            },
        )
    }

    pendingImportBackup?.let { decoded ->
        ConfirmImportBackupDialog(
            backup = decoded,
            onDismiss = { pendingImportBackup = null },
            onConfirm = { restoreAuth ->
                pendingImportBackup = null
                viewModel.applyImportedSettingsBackup(
                    backup = decoded,
                    restoreAuthIfPresent = restoreAuth,
                )
            },
        )
    }
}

private fun formatPresetSummary(
    preset: AgentPreset,
    profiles: List<HermesProfile>,
): String {
    if (!preset.enabled) return "無効"
    val profLabel = profiles.firstOrNull { it.effectiveProfileParam == preset.profileName }?.label
        ?: preset.profileName.ifBlank { "メイン" }
    val mode = if (preset.useBotChat) "Bot Chat" else "新規"
    val model = preset.modelId.ifBlank { "デフォルトモデル" }
    val reasoning = if (preset.reasoningEffort.isNotBlank()) " / ${preset.reasoningEffort}" else ""
    return "$profLabel ($mode / $model$reasoning)"
}

@Composable
private fun SettingsCard(
    title: String,
    trailing: (@Composable () -> Unit)? = null,
    content: @Composable ColumnScope.() -> Unit,
) {
    Card(
        modifier = Modifier.fillMaxWidth(),
        shape = RoundedCornerShape(18.dp),
        colors = CardDefaults.cardColors(containerColor = CardDark),
    ) {
        Column(modifier = Modifier.padding(16.dp)) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween,
            ) {
                Text(
                    text = title,
                    color = AccentCyan,
                    fontSize = 14.sp,
                    fontWeight = FontWeight.SemiBold,
                )
                trailing?.invoke()
            }
            Spacer(modifier = Modifier.height(10.dp))
            content()
        }
    }
}

@Composable
private fun PermissionRow(
    label: String,
    granted: Boolean,
    actionLabel: String,
    onAction: () -> Unit,
) {
    Row(
        modifier = Modifier.fillMaxWidth(),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.SpaceBetween,
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Box(
                modifier = Modifier
                    .size(8.dp)
                    .clip(CircleShape)
                    .background(if (granted) AccentGreen else AccentWarn),
            )
            Spacer(modifier = Modifier.width(8.dp))
            Text(label, color = Color.White, fontSize = 13.sp)
        }
        TextButton(onClick = onAction) {
            Text(actionLabel, color = AccentCyan, fontSize = 12.sp)
        }
    }
}

@Composable
private fun ApiTokenLoginDialog(
    initialToken: String,
    onDismiss: () -> Unit,
    onReadClipboard: () -> String,
    onSubmit: (token: String) -> Unit,
) {
    var token by remember(initialToken) { mutableStateOf(initialToken) }

    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("Karakuri API トークン認証") },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(
                    "Karakuri Web の「設定 → 一般 → 個人用 API トークン」で発行した krk_... トークンを入力してください。",
                    fontSize = 12.sp,
                )
                OutlinedButton(
                    onClick = { token = onReadClipboard() },
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Icon(Icons.Rounded.ContentPaste, contentDescription = null, modifier = Modifier.size(16.dp))
                    Spacer(modifier = Modifier.width(6.dp))
                    Text("クリップボードから貼り付け", fontSize = 12.sp)
                }
                OutlinedTextField(
                    value = token,
                    onValueChange = { token = it },
                    label = { Text("API トークン (krk_...)") },
                    placeholder = { Text("krk_...") },
                    singleLine = true,
                    visualTransformation = PasswordVisualTransformation(),
                    modifier = Modifier.fillMaxWidth(),
                )
            }
        },
        confirmButton = {
            Button(
                onClick = { onSubmit(token.trim()) },
                enabled = token.isNotBlank(),
            ) {
                Text("ログイン")
            }
        },
        dismissButton = {
            TextButton(onClick = onDismiss) {
                Text("キャンセル")
            }
        },
    )
}

@Composable
private fun PasswordLoginDialog(
    onDismiss: () -> Unit,
    onSubmit: (username: String, password: String) -> Unit,
) {
    var username by remember { mutableStateOf("") }
    var password by remember { mutableStateOf("") }

    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("パスワード認証") },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(
                    "サーバーのユーザー名・パスワードでログインします。",
                    fontSize = 12.sp,
                )
                OutlinedTextField(
                    value = username,
                    onValueChange = { username = it },
                    label = { Text("ユーザー名") },
                    singleLine = true,
                )
                OutlinedTextField(
                    value = password,
                    onValueChange = { password = it },
                    label = { Text("パスワード") },
                    singleLine = true,
                    visualTransformation = PasswordVisualTransformation(),
                )
            }
        },
        confirmButton = {
            Button(
                onClick = { onSubmit(username, password) },
                enabled = username.isNotBlank() && password.isNotBlank(),
            ) {
                Text("ログイン")
            }
        },
        dismissButton = {
            TextButton(onClick = onDismiss) {
                Text("キャンセル")
            }
        },
    )
}

@Composable
private fun ImportBackupJsonDialog(
    onDismiss: () -> Unit,
    onReadClipboard: () -> String,
    onSubmitJson: (String) -> Unit,
) {
    var draftJson by remember { mutableStateOf("") }

    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("バックアップ JSON から復元") },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(
                    "書き出したバックアップ JSON を貼り付けてください。",
                    fontSize = 12.sp,
                )
                OutlinedButton(
                    onClick = { draftJson = onReadClipboard() },
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Icon(Icons.Rounded.ContentPaste, contentDescription = null, modifier = Modifier.size(16.dp))
                    Spacer(modifier = Modifier.width(6.dp))
                    Text("クリップボードから貼り付け", fontSize = 12.sp)
                }
                OutlinedTextField(
                    value = draftJson,
                    onValueChange = { draftJson = it },
                    label = { Text("JSON データ") },
                    minLines = 5,
                    maxLines = 8,
                    modifier = Modifier.fillMaxWidth(),
                )
            }
        },
        confirmButton = {
            Button(
                onClick = { onSubmitJson(draftJson) },
                enabled = draftJson.isNotBlank(),
            ) {
                Text("内容を確認")
            }
        },
        dismissButton = {
            TextButton(onClick = onDismiss) {
                Text("キャンセル")
            }
        },
    )
}

@Composable
private fun ConfirmImportBackupDialog(
    backup: DecodedSettingsBackup,
    onDismiss: () -> Unit,
    onConfirm: (restoreAuth: Boolean) -> Unit,
) {
    var restoreAuth by remember(backup) { mutableStateOf(backup.includesAuthCredentials) }
    val s = backup.settings
    val hw = s.evenG2HardwareDisplayConfig
    val layout = s.evenG2DisplayLayout
    val exportedText = remember(backup.exportedAtEpochMs) {
        if (backup.exportedAtEpochMs > 0L) {
            SimpleDateFormat("yyyy/MM/dd HH:mm", Locale.getDefault()).format(Date(backup.exportedAtEpochMs))
        } else {
            "不明"
        }
    }
    val depthLabel = when (hw.displayDepthLevel) {
        0 -> "近"
        2 -> "遠"
        else -> "中"
    }
    val brightnessLabel = if (hw.autoBrightness) "自動" else "${hw.brightnessLevel}%"

    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("設定を上書き復元しますか？") },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                Text(
                    "現在のアプリ設定はバックアップの内容で上書きされます。",
                    fontSize = 12.sp,
                    color = Color(0xCCFFFFFF),
                )
                HorizontalDivider(color = Color(0x1AFFFFFF), modifier = Modifier.padding(vertical = 2.dp))
                Text("書き出し日時: $exportedText", fontSize = 12.sp)
                Text("サーバー: ${s.serverUrl.ifBlank { "未設定" }}", fontSize = 12.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                Text(
                    "Even G2: ${if (s.hasPairedEvenG2) "ペアリング済" else "未設定"} / 通知対象 ${s.evenG2NotificationPackages.size} 件",
                    fontSize = 12.sp,
                )
                Text(
                    "G2 表示: 明るさ $brightnessLabel・高さ ${hw.displayHeightLevel}・距離 $depthLabel・枠 ${layout.width}×${layout.height} (${layout.x},${layout.y})",
                    fontSize = 12.sp,
                )
                Text(
                    "EarFun: ${if (s.hasPairedEarFun) s.earFunDeviceName.ifBlank { s.earFunDeviceAddress } else "未設定"}",
                    fontSize = 12.sp,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                if (backup.includesAuthCredentials) {
                    Spacer(modifier = Modifier.height(4.dp))
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clickable { restoreAuth = !restoreAuth },
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Checkbox(
                            checked = restoreAuth,
                            onCheckedChange = { restoreAuth = it },
                        )
                        Spacer(modifier = Modifier.width(4.dp))
                        Text(
                            text = "バックアップ内のログイン情報・認証トークンも復元する",
                            fontSize = 12.sp,
                            color = AccentWarn,
                        )
                    }
                }
            }
        },
        confirmButton = {
            Button(onClick = { onConfirm(restoreAuth) }) {
                Text("復元する")
            }
        },
        dismissButton = {
            TextButton(onClick = onDismiss) {
                Text("キャンセル")
            }
        },
    )
}
