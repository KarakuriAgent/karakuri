package app.hermes.voiceassistant.ui.settings

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowBack
import androidx.compose.material.icons.rounded.Close
import androidx.compose.material.icons.rounded.Search
import androidx.compose.material3.Checkbox
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import app.hermes.voiceassistant.accessibility.AndroidScreenPort
import app.hermes.voiceassistant.accessibility.AppAccess

private val PickerBgDark = Color(0xFF0B0F1E)
private val PickerCardDark = Color(0xFF14182C)
private val PickerAccentCyan = Color(0xFF00D4FF)

@Composable
fun NotificationAppPickerScreen(
    viewModel: SettingsViewModel,
    onBack: () -> Unit,
) {
    val settings by viewModel.settings.collectAsState()
    AppPickerScreen(
        viewModel = viewModel,
        title = "通知対象アプリを選択",
        note = "Even G2 へ表示",
        selectedPackages = settings.evenG2NotificationPackages,
        onToggle = viewModel::toggleEvenG2NotificationPackage,
        onClear = viewModel::clearEvenG2NotificationPackages,
        onBack = onBack,
    )
}

/** Bot が読み、操作してよいアプリ。制限のスイッチで扱うものは、選んでも効かないので出さない */
@Composable
fun AndroidToolAppPickerScreen(
    viewModel: SettingsViewModel,
    onBack: () -> Unit,
) {
    val settings by viewModel.settings.collectAsState()
    val context = LocalContext.current
    val hidden = remember {
        AppAccess.SYSTEM_PACKAGES + AndroidScreenPort.systemPackages(context) + AppAccess.KARAKURI_MOBILE_PACKAGE
    }
    AppPickerScreen(
        viewModel = viewModel,
        title = "Bot が使うアプリを選択",
        note = "読んだ画面は Bot のモデルに送られます",
        selectedPackages = settings.androidToolPackages,
        hiddenPackages = hidden,
        onToggle = viewModel::toggleAndroidToolPackage,
        onClear = viewModel::clearAndroidToolPackages,
        onBack = onBack,
    )
}

@Composable
private fun AppPickerScreen(
    viewModel: SettingsViewModel,
    title: String,
    note: String,
    selectedPackages: Set<String>,
    onToggle: (String, Boolean) -> Unit,
    onClear: () -> Unit,
    onBack: () -> Unit,
    hiddenPackages: Set<String> = emptySet(),
) {
    BackHandler(onBack = onBack)

    val installedApps by viewModel.installedApps.collectAsState()
    val isLoading by viewModel.isLoadingInstalledApps.collectAsState()

    var searchQuery by remember { mutableStateOf("") }
    var selectedOnly by remember { mutableStateOf(false) }
    var includeSystemApps by remember { mutableStateOf(false) }

    LaunchedEffect(Unit) {
        viewModel.loadInstalledApps()
    }

    val filteredApps = remember(installedApps, selectedPackages, searchQuery, selectedOnly, includeSystemApps) {
        val q = searchQuery.trim().lowercase()
        installedApps
            .filter { app ->
                if (app.packageName in hiddenPackages) return@filter false
                val isSelected = selectedPackages.contains(app.packageName)
                if (selectedOnly && !isSelected) return@filter false
                if (!includeSystemApps && !app.hasLauncherIntent && !isSelected) return@filter false
                if (q.isNotEmpty()) {
                    app.label.lowercase().contains(q) || app.packageName.lowercase().contains(q)
                } else {
                    true
                }
            }
            .sortedWith(
                compareByDescending<InstalledAppItem> { selectedPackages.contains(it.packageName) }
                    .thenBy { it.label.lowercase() },
            )
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(PickerBgDark)
            .statusBarsPadding()
            .navigationBarsPadding(),
    ) {
        // Header bar
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 8.dp, vertical = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            IconButton(onClick = onBack) {
                Icon(
                    imageVector = Icons.AutoMirrored.Rounded.ArrowBack,
                    contentDescription = "戻る",
                    tint = Color.White,
                )
            }
            Column(modifier = Modifier.weight(1f)) {
                Text(
                    text = title,
                    color = Color.White,
                    fontSize = 18.sp,
                    fontWeight = FontWeight.Bold,
                )
                Text(
                    text = "${selectedPackages.size} 件選択中（$note）",
                    color = Color(0x99FFFFFF),
                    fontSize = 12.sp,
                )
            }
            if (selectedPackages.isNotEmpty()) {
                TextButton(onClick = onClear) {
                    Text("全解除", color = PickerAccentCyan, fontSize = 12.sp)
                }
            }
        }

        // Search box
        OutlinedTextField(
            value = searchQuery,
            onValueChange = { searchQuery = it },
            placeholder = { Text("アプリ名・パッケージ名で検索") },
            leadingIcon = {
                Icon(Icons.Rounded.Search, contentDescription = null, tint = Color(0x99FFFFFF))
            },
            trailingIcon = {
                if (searchQuery.isNotEmpty()) {
                    IconButton(onClick = { searchQuery = "" }) {
                        Icon(Icons.Rounded.Close, contentDescription = "クリア", tint = Color(0x99FFFFFF))
                    }
                }
            },
            singleLine = true,
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 16.dp),
        )

        Spacer(modifier = Modifier.height(8.dp))

        // Filter chips
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 16.dp),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            FilterChip(
                selected = selectedOnly,
                onClick = { selectedOnly = !selectedOnly },
                label = { Text("選択中のみ (${selectedPackages.size})", fontSize = 12.sp) },
            )
            FilterChip(
                selected = includeSystemApps,
                onClick = { includeSystemApps = !includeSystemApps },
                label = { Text("システムアプリも表示", fontSize = 12.sp) },
            )
        }

        Spacer(modifier = Modifier.height(8.dp))
        HorizontalDivider(color = Color(0x1AFFFFFF))

        if (isLoading && installedApps.isEmpty()) {
            Box(
                modifier = Modifier.fillMaxSize(),
                contentAlignment = Alignment.Center,
            ) {
                Column(horizontalAlignment = Alignment.CenterHorizontally) {
                    CircularProgressIndicator(color = PickerAccentCyan, modifier = Modifier.size(28.dp))
                    Spacer(modifier = Modifier.height(10.dp))
                    Text("インストール済みアプリを読み込み中…", color = Color(0x99FFFFFF), fontSize = 13.sp)
                }
            }
        } else if (filteredApps.isEmpty()) {
            Box(
                modifier = Modifier
                    .fillMaxSize()
                    .padding(24.dp),
                contentAlignment = Alignment.Center,
            ) {
                Text(
                    text = if (selectedOnly && selectedPackages.isEmpty()) {
                        "選択されているアプリはありません"
                    } else {
                        "条件に一致するアプリが見つかりませんでした"
                    },
                    color = Color(0x99FFFFFF),
                    fontSize = 13.sp,
                )
            }
        } else {
            LazyColumn(
                modifier = Modifier
                    .fillMaxSize()
                    .padding(horizontal = 12.dp, vertical = 6.dp),
                verticalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                items(
                    items = filteredApps,
                    key = { it.packageName },
                ) { app ->
                    val checked = selectedPackages.contains(app.packageName)
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(12.dp))
                            .background(if (checked) Color(0xFF1A2542) else PickerCardDark)
                            .clickable {
                                onToggle(app.packageName, !checked)
                            }
                            .padding(horizontal = 12.dp, vertical = 10.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Column(modifier = Modifier.weight(1f)) {
                            Text(
                                text = app.label,
                                color = Color.White,
                                fontSize = 14.sp,
                                fontWeight = if (checked) FontWeight.SemiBold else FontWeight.Normal,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                            Text(
                                text = app.packageName,
                                color = Color(0x88FFFFFF),
                                fontSize = 11.sp,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                        }
                        Spacer(modifier = Modifier.width(8.dp))
                        Checkbox(
                            checked = checked,
                            onCheckedChange = { next ->
                                onToggle(app.packageName, next)
                            },
                        )
                    }
                }
            }
        }
    }
}
