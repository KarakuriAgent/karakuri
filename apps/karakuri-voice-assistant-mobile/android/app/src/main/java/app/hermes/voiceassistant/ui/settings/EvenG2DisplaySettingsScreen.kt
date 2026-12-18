package app.hermes.voiceassistant.ui.settings

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.gestures.detectDragGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowBack
import androidx.compose.material.icons.rounded.Brightness6
import androidx.compose.material.icons.rounded.CenterFocusStrong
import androidx.compose.material.icons.rounded.RestartAlt
import androidx.compose.material.icons.rounded.Tune
import androidx.compose.material.icons.rounded.Visibility
import androidx.compose.material.icons.rounded.VisibilityOff
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Slider
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import app.hermes.voiceassistant.eveng2.EvenG2ConnectionState
import app.hermes.voiceassistant.eveng2.EvenG2DisplayLayout
import app.hermes.voiceassistant.eveng2.EvenG2HardwareDisplayConfig
import app.hermes.voiceassistant.eveng2.EvenG2TextFormatter
import kotlin.math.roundToInt

private val DisplayBgDark = Color(0xFF0B0F1E)
private val DisplayCardDark = Color(0xFF14182C)
private val DisplayAccentCyan = Color(0xFF00D4FF)
private val DisplayG2Green = Color(0xFF39FF88)
private val DisplayWarn = Color(0xFFFBBF24)

private data class LayoutPreset(
    val label: String,
    val layout: EvenG2DisplayLayout,
)

private val LAYOUT_PRESETS = listOf(
    LayoutPreset("全画面", EvenG2DisplayLayout(0, 0, 576, 288, 0)),
    LayoutPreset("中央コンパクト", EvenG2DisplayLayout(72, 44, 432, 200, 8)),
    LayoutPreset("上部バー", EvenG2DisplayLayout(24, 8, 528, 128, 6)),
    LayoutPreset("下部字幕", EvenG2DisplayLayout(24, 152, 528, 128, 6)),
    LayoutPreset("左寄せ", EvenG2DisplayLayout(16, 24, 384, 240, 6)),
    LayoutPreset("右寄せ", EvenG2DisplayLayout(176, 24, 384, 240, 6)),
)

@OptIn(ExperimentalLayoutApi::class)
@Composable
fun EvenG2DisplaySettingsScreen(
    viewModel: SettingsViewModel,
    onBack: () -> Unit,
) {
    val handleBack = {
        viewModel.setEvenG2PreviewActive(false)
        onBack()
    }
    BackHandler(onBack = handleBack)

    DisposableEffect(Unit) {
        onDispose {
            viewModel.setEvenG2PreviewActive(false)
        }
    }

    val settings by viewModel.settings.collectAsState()
    val evenG2State by viewModel.evenG2State.collectAsState()
    val isPreviewActive by viewModel.isG2PreviewActive.collectAsState()

    val isConnected = evenG2State is EvenG2ConnectionState.Connected
    val layout = settings.evenG2DisplayLayout
    val hw = settings.evenG2HardwareDisplayConfig
    val maxCols = remember(layout) { EvenG2TextFormatter.maxVisualColumnsFor(layout) }
    val maxLines = remember(layout) { EvenG2TextFormatter.maxVisibleLinesFor(layout) }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(DisplayBgDark)
            .statusBarsPadding()
            .navigationBarsPadding(),
    ) {
        // Top Header Bar
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 8.dp, vertical = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            IconButton(onClick = handleBack) {
                Icon(
                    imageVector = Icons.AutoMirrored.Rounded.ArrowBack,
                    contentDescription = "戻る",
                    tint = Color.White,
                )
            }
            Column(modifier = Modifier.weight(1f)) {
                Text(
                    text = "Even G2 表示・明るさ調整",
                    color = Color.White,
                    fontSize = 18.sp,
                    fontWeight = FontWeight.Bold,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    Box(
                        modifier = Modifier
                            .size(7.dp)
                            .clip(CircleShape)
                            .background(if (isConnected) DisplayG2Green else DisplayWarn),
                    )
                    Text(
                        text = if (isConnected) "G2 接続中（変更をリアルタイム反映）" else "G2 未接続（保存のみ・接続後に反映）",
                        color = Color(0xAAFFFFFF),
                        fontSize = 11.sp,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
            }
            IconButton(onClick = { viewModel.resetEvenG2DisplaySettings() }) {
                Icon(
                    imageVector = Icons.Rounded.RestartAlt,
                    contentDescription = "初期値へリセット",
                    tint = DisplayAccentCyan,
                )
            }
        }

        Column(
            modifier = Modifier
                .fillMaxSize()
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 16.dp, vertical = 6.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp),
        ) {
            // 1. Interactive 2D Viewport Preview + Live Glasses Preview Toggle
            DisplaySectionCard(
                title = "視野プレビュー (576×288) — 枠をドラッグで移動",
                icon = Icons.Rounded.CenterFocusStrong,
            ) {
                InteractiveG2ViewportPreview(
                    layout = layout,
                    hw = hw,
                    onLayoutDragged = { updated -> viewModel.updateEvenG2DisplayLayout(updated) },
                )

                Spacer(modifier = Modifier.height(10.dp))

                // Compact metrics strip
                FlowRow(
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                    verticalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    MetricBadge("X:${layout.x}px  Y:${layout.y}px")
                    MetricBadge("枠 ${layout.width}×${layout.height}px")
                    MetricBadge("余白 ${layout.padding}px")
                    MetricBadge("目安 約${maxCols / 2}文字×${maxLines}行")
                    MetricBadge("高さ ${hw.displayHeightLevel}/12")
                    MetricBadge(
                        "距離 " + when (hw.displayDepthLevel) {
                            0 -> "近"
                            2 -> "遠"
                            else -> "中"
                        },
                    )
                    MetricBadge(if (hw.autoBrightness) "明るさ 自動" else "明るさ ${hw.brightnessLevel}%")
                }

                Spacer(modifier = Modifier.height(10.dp))

                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Button(
                        onClick = { viewModel.setEvenG2PreviewActive(!isPreviewActive) },
                        enabled = isConnected,
                        modifier = Modifier.weight(1f),
                        colors = ButtonDefaults.buttonColors(
                            containerColor = if (isPreviewActive) DisplayG2Green else DisplayAccentCyan,
                            contentColor = DisplayBgDark,
                        ),
                    ) {
                        Icon(
                            imageVector = if (isPreviewActive) Icons.Rounded.VisibilityOff else Icons.Rounded.Visibility,
                            contentDescription = null,
                            modifier = Modifier.size(18.dp),
                        )
                        Spacer(modifier = Modifier.width(6.dp))
                        Text(
                            text = if (isPreviewActive) "G2 実機プレビューを終了" else "G2 実機にプレビュー表示",
                            fontSize = 13.sp,
                            fontWeight = FontWeight.SemiBold,
                        )
                    }
                    if (!isConnected && settings.hasPairedEvenG2) {
                        OutlinedButton(onClick = { viewModel.connectSavedEvenG2() }) {
                            Text("G2 接続", fontSize = 12.sp)
                        }
                    }
                }
                Text(
                    text = "※ 実機プレビューを ON にすると G2 に調整ガイド枠が表示され、スライダー・ドラッグ操作が即座に実機へ反映されます。",
                    color = Color(0x88FFFFFF),
                    fontSize = 11.sp,
                    modifier = Modifier.padding(top = 6.dp),
                )
            }

            // 2. Brightness Control Card (Hardware SID 0x09)
            DisplaySectionCard(
                title = "明るさ調整 (G2 ハードウェア制御)",
                icon = Icons.Rounded.Brightness6,
            ) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.SpaceBetween,
                ) {
                    Column(modifier = Modifier.weight(1f)) {
                        Text("自動明るさ調整 (環境光センサー)", color = Color.White, fontSize = 14.sp)
                        Text(
                            if (hw.autoBrightness) {
                                "周囲の明るさに応じて G2 が自動で輝度を調整します"
                            } else {
                                "手動モード: 下のスライダー値 (${hw.brightnessLevel}%) で固定します"
                            },
                            color = Color(0x99FFFFFF),
                            fontSize = 11.sp,
                        )
                    }
                    Switch(
                        checked = hw.autoBrightness,
                        onCheckedChange = { auto ->
                            viewModel.updateEvenG2Brightness(autoBrightness = auto, level = hw.brightnessLevel)
                        },
                    )
                }

                Spacer(modifier = Modifier.height(10.dp))

                // Quick brightness presets
                FlowRow(
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                    verticalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    val presets = listOf("暗所 15%" to 15, "室内 45%" to 45, "屋外 80%" to 80, "最大 100%" to 100)
                    for ((label, presetVal) in presets) {
                        FilterChip(
                            selected = !hw.autoBrightness && hw.brightnessLevel == presetVal,
                            onClick = {
                                viewModel.updateEvenG2Brightness(autoBrightness = false, level = presetVal)
                            },
                            label = { Text(label, fontSize = 12.sp) },
                        )
                    }
                }

                Spacer(modifier = Modifier.height(8.dp))

                FineStepperSlider(
                    label = if (hw.autoBrightness) {
                        "手動明るさ (1% 刻み) — 調整すると手動へ切替"
                    } else {
                        "手動明るさ (1% 刻み)"
                    },
                    valueText = "${hw.brightnessLevel}%",
                    value = hw.brightnessLevel,
                    min = EvenG2HardwareDisplayConfig.MIN_BRIGHTNESS_LEVEL,
                    max = EvenG2HardwareDisplayConfig.MAX_BRIGHTNESS_LEVEL,
                    fineStep = 1,
                    coarseStep = 5,
                    onValueChange = { level ->
                        viewModel.updateEvenG2Brightness(autoBrightness = false, level = level)
                    },
                )
            }

            // 3. Hardware Optical Position Card (Even Official Compatible + Full Range)
            DisplaySectionCard(
                title = "ハードウェア表示位置 (光学・全可動域)",
                icon = Icons.Rounded.Tune,
            ) {
                FineStepperSlider(
                    label = "表示高さ (Y 座標レベル / G2 全 13 段階)",
                    valueText = "${hw.displayHeightLevel} / 12",
                    value = hw.displayHeightLevel,
                    min = EvenG2HardwareDisplayConfig.MIN_DISPLAY_HEIGHT_LEVEL,
                    max = EvenG2HardwareDisplayConfig.MAX_DISPLAY_HEIGHT_LEVEL,
                    fineStep = 1,
                    coarseStep = null,
                    onValueChange = { level -> viewModel.updateEvenG2DisplayHeight(level) },
                )
                Text(
                    text = "公式アプリの標準範囲より広い G2 ハードウェア全範囲 (0〜12) で上下位置を調整できます。",
                    color = Color(0x88FFFFFF),
                    fontSize = 11.sp,
                )

                Spacer(modifier = Modifier.height(12.dp))
                HorizontalDivider(color = Color(0x1AFFFFFF))
                Spacer(modifier = Modifier.height(10.dp))

                Text("表示距離 / 奥行き (結像距離プリセット)", color = Color.White, fontSize = 13.sp)
                Spacer(modifier = Modifier.height(6.dp))
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    val depths = listOf(
                        Triple(0, "近距離", "約 1〜2m"),
                        Triple(1, "中距離", "約 2〜3m"),
                        Triple(2, "遠距離", "約 3〜4m"),
                    )
                    for ((level, title, sub) in depths) {
                        val selected = hw.displayDepthLevel == level
                        FilterChip(
                            selected = selected,
                            onClick = { viewModel.updateEvenG2DisplayDepth(level) },
                            modifier = Modifier.weight(1f),
                            label = {
                                Column(
                                    modifier = Modifier.fillMaxWidth().padding(vertical = 2.dp),
                                    horizontalAlignment = Alignment.CenterHorizontally,
                                ) {
                                    Text(title, fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
                                    Text(sub, fontSize = 10.sp, color = Color(0xAAFFFFFF))
                                }
                            },
                        )
                    }
                }

                Spacer(modifier = Modifier.height(12.dp))
                HorizontalDivider(color = Color(0x1AFFFFFF))
                Spacer(modifier = Modifier.height(10.dp))

                Row(
                    modifier = Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.SpaceBetween,
                ) {
                    Column(modifier = Modifier.weight(1f)) {
                        Text("ヘッドアップ表示 (見上げ起動)", color = Color.White, fontSize = 13.sp)
                        Text(
                            "顔を上げたときの表示トリガーと起動角度 (0°〜60°)",
                            color = Color(0x99FFFFFF),
                            fontSize = 11.sp,
                        )
                    }
                    Switch(
                        checked = hw.headUpEnabled,
                        onCheckedChange = { enabled ->
                            viewModel.updateEvenG2HeadUp(enabled = enabled, angle = hw.headUpAngle)
                        },
                    )
                }

                if (hw.headUpEnabled) {
                    Spacer(modifier = Modifier.height(8.dp))
                    FineStepperSlider(
                        label = "ヘッドアップ起動角度 (1° 刻み)",
                        valueText = "${hw.headUpAngle}°",
                        value = hw.headUpAngle,
                        min = EvenG2HardwareDisplayConfig.MIN_HEAD_UP_ANGLE,
                        max = EvenG2HardwareDisplayConfig.MAX_HEAD_UP_ANGLE,
                        fineStep = 1,
                        coarseStep = 5,
                        onValueChange = { angle ->
                            viewModel.updateEvenG2HeadUp(enabled = true, angle = angle)
                        },
                    )
                }

                Spacer(modifier = Modifier.height(12.dp))
                HorizontalDivider(color = Color(0x1AFFFFFF))
                Spacer(modifier = Modifier.height(10.dp))

                Row(
                    modifier = Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.SpaceBetween,
                ) {
                    Column(modifier = Modifier.weight(1f)) {
                        Text("G2 接続時にハードウェア設定を自動適用", color = Color.White, fontSize = 13.sp)
                        Text(
                            "再接続のたびに上の明るさ・高さ・距離・ヘッドアップを自動復元します",
                            color = Color(0x99FFFFFF),
                            fontSize = 11.sp,
                        )
                    }
                    Switch(
                        checked = hw.syncOnConnect,
                        onCheckedChange = { viewModel.updateEvenG2SyncHardwareDisplayOnConnect(it) },
                    )
                }

                Spacer(modifier = Modifier.height(8.dp))
                OutlinedButton(
                    onClick = { viewModel.pushAllEvenG2HardwareDisplaySettings() },
                    enabled = isConnected,
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Text("現在のハードウェア設定を今すぐ G2 へ送信", fontSize = 12.sp)
                }
            }

            // 4. Pixel-Level EvenHub Canvas Layout Fine-Tuning (Beyond Even Official App!)
            DisplaySectionCard(
                title = "詳細レイアウト微調整 (1px 単位 — EvenHub)",
                icon = Icons.Rounded.CenterFocusStrong,
            ) {
                Text(
                    text = "ハードウェア高さの「段階と段階の間」や横位置・表示幅・余白を 1px 単位で追い込めます（音声アシスタントと通知の両方に適用）。",
                    color = Color(0x99FFFFFF),
                    fontSize = 11.sp,
                )

                Spacer(modifier = Modifier.height(10.dp))

                Text("配置プリセット", color = Color(0xCCFFFFFF), fontSize = 12.sp)
                Spacer(modifier = Modifier.height(6.dp))
                FlowRow(
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                    verticalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    for (preset in LAYOUT_PRESETS) {
                        FilterChip(
                            selected = layout == preset.layout,
                            onClick = { viewModel.updateEvenG2DisplayLayout(preset.layout) },
                            label = { Text(preset.label, fontSize = 12.sp) },
                        )
                    }
                }

                Spacer(modifier = Modifier.height(8.dp))

                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    OutlinedButton(
                        onClick = {
                            val centeredX = (EvenG2DisplayLayout.CANVAS_WIDTH - layout.width) / 2
                            viewModel.updateEvenG2DisplayLayout(layout.copy(x = centeredX))
                        },
                        modifier = Modifier.weight(1f),
                        contentPadding = PaddingValues(horizontal = 8.dp, vertical = 6.dp),
                    ) {
                        Text("左右中央揃え", fontSize = 12.sp)
                    }
                    OutlinedButton(
                        onClick = {
                            val centeredY = (EvenG2DisplayLayout.CANVAS_HEIGHT - layout.height) / 2
                            viewModel.updateEvenG2DisplayLayout(layout.copy(y = centeredY))
                        },
                        modifier = Modifier.weight(1f),
                        contentPadding = PaddingValues(horizontal = 8.dp, vertical = 6.dp),
                    ) {
                        Text("上下中央揃え", fontSize = 12.sp)
                    }
                }

                Spacer(modifier = Modifier.height(12.dp))

                val maxX = (EvenG2DisplayLayout.CANVAS_WIDTH - layout.width).coerceAtLeast(0)
                FineStepperSlider(
                    label = "横位置 X オフセット",
                    valueText = "${layout.x} px",
                    value = layout.x,
                    min = 0,
                    max = maxX,
                    fineStep = 1,
                    coarseStep = 8,
                    onValueChange = { newX ->
                        viewModel.updateEvenG2DisplayLayout(layout.copy(x = newX))
                    },
                )

                Spacer(modifier = Modifier.height(10.dp))

                val maxY = (EvenG2DisplayLayout.CANVAS_HEIGHT - layout.height).coerceAtLeast(0)
                FineStepperSlider(
                    label = "縦位置 Y オフセット",
                    valueText = "${layout.y} px",
                    value = layout.y,
                    min = 0,
                    max = maxY,
                    fineStep = 1,
                    coarseStep = 4,
                    onValueChange = { newY ->
                        viewModel.updateEvenG2DisplayLayout(layout.copy(y = newY))
                    },
                )

                Spacer(modifier = Modifier.height(10.dp))

                FineStepperSlider(
                    label = "表示幅 (Width)",
                    valueText = "${layout.width} px",
                    value = layout.width,
                    min = EvenG2DisplayLayout.MIN_WIDTH,
                    max = EvenG2DisplayLayout.CANVAS_WIDTH,
                    fineStep = 2,
                    coarseStep = 16,
                    onValueChange = { newW ->
                        val keepCenter = layout.x + layout.width / 2
                        val newX = (keepCenter - newW / 2).coerceIn(0, EvenG2DisplayLayout.CANVAS_WIDTH - newW)
                        viewModel.updateEvenG2DisplayLayout(layout.copy(x = newX, width = newW))
                    },
                )

                Spacer(modifier = Modifier.height(10.dp))

                FineStepperSlider(
                    label = "表示高さ (Height)",
                    valueText = "${layout.height} px",
                    value = layout.height,
                    min = EvenG2DisplayLayout.MIN_HEIGHT,
                    max = EvenG2DisplayLayout.CANVAS_HEIGHT,
                    fineStep = 2,
                    coarseStep = 12,
                    onValueChange = { newH ->
                        val keepCenter = layout.y + layout.height / 2
                        val newY = (keepCenter - newH / 2).coerceIn(0, EvenG2DisplayLayout.CANVAS_HEIGHT - newH)
                        viewModel.updateEvenG2DisplayLayout(layout.copy(y = newY, height = newH))
                    },
                )

                Spacer(modifier = Modifier.height(10.dp))

                FineStepperSlider(
                    label = "内側余白 (Padding)",
                    valueText = "${layout.padding} px",
                    value = layout.padding,
                    min = 0,
                    max = EvenG2DisplayLayout.MAX_PADDING,
                    fineStep = 1,
                    coarseStep = 4,
                    onValueChange = { newPad ->
                        viewModel.updateEvenG2DisplayLayout(layout.copy(padding = newPad))
                    },
                )
            }

            Spacer(modifier = Modifier.height(18.dp))
        }
    }
}

@Composable
private fun InteractiveG2ViewportPreview(
    layout: EvenG2DisplayLayout,
    hw: EvenG2HardwareDisplayConfig,
    onLayoutDragged: (EvenG2DisplayLayout) -> Unit,
) {
    val latestLayout by rememberUpdatedState(layout)
    val latestCallback by rememberUpdatedState(onLayoutDragged)
    var dragAccumX by remember { mutableFloatStateOf(0f) }
    var dragAccumY by remember { mutableFloatStateOf(0f) }

    val brightnessAlpha = remember(hw.autoBrightness, hw.brightnessLevel) {
        if (hw.autoBrightness) {
            0.85f
        } else {
            (0.28f + (hw.brightnessLevel / 100f) * 0.72f).coerceIn(0.28f, 1.0f)
        }
    }

    val sampleText = remember(layout) {
        EvenG2TextFormatter.formatHudText(
            body = "表示位置と文字サイズを確認できます。ドラッグやスライダーで 1px 単位に調整可能です。",
            header = "Karakuri",
            followTail = false,
            layout = layout,
        )
    }

    // Visual shift hint for hardware Y level (0..12) on the side rail
    Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        BoxWithConstraints(
            modifier = Modifier
                .weight(1f)
                .aspectRatio(2f)
                .clip(RoundedCornerShape(12.dp))
                .background(Color(0xFF050B09))
                .border(1.dp, DisplayG2Green.copy(alpha = 0.35f), RoundedCornerShape(12.dp))
                .pointerInput(Unit) {
                    detectDragGestures(
                        onDragStart = {
                            dragAccumX = latestLayout.x.toFloat()
                            dragAccumY = latestLayout.y.toFloat()
                        },
                        onDrag = { change, dragAmount ->
                            change.consume()
                            val pxWidth = size.width.toFloat().coerceAtLeast(1f)
                            val pxHeight = size.height.toFloat().coerceAtLeast(1f)
                            val dxCanvas = dragAmount.x * (EvenG2DisplayLayout.CANVAS_WIDTH / pxWidth)
                            val dyCanvas = dragAmount.y * (EvenG2DisplayLayout.CANVAS_HEIGHT / pxHeight)
                            val cur = latestLayout
                            dragAccumX = (dragAccumX + dxCanvas)
                                .coerceIn(0f, (EvenG2DisplayLayout.CANVAS_WIDTH - cur.width).toFloat())
                            dragAccumY = (dragAccumY + dyCanvas)
                                .coerceIn(0f, (EvenG2DisplayLayout.CANVAS_HEIGHT - cur.height).toFloat())
                            val nextX = dragAccumX.roundToInt()
                            val nextY = dragAccumY.roundToInt()
                            if (nextX != cur.x || nextY != cur.y) {
                                latestCallback(cur.copy(x = nextX, y = nextY))
                            }
                        },
                    )
                },
        ) {
            val boxW = maxWidth
            val boxH = maxHeight
            val density = LocalDensity.current

            // Background grid + crosshair
            Canvas(modifier = Modifier.fillMaxSize()) {
                val dash = PathEffect.dashPathEffect(floatArrayOf(6f, 6f), 0f)
                val gridColor = DisplayG2Green.copy(alpha = 0.12f)
                // Quarter grid lines
                for (i in 1..3) {
                    val gx = size.width * i / 4f
                    drawLine(gridColor, Offset(gx, 0f), Offset(gx, size.height), strokeWidth = 1f, pathEffect = dash)
                    val gy = size.height * i / 4f
                    drawLine(gridColor, Offset(0f, gy), Offset(size.width, gy), strokeWidth = 1f, pathEffect = dash)
                }
                // Center crosshair
                val centerColor = DisplayG2Green.copy(alpha = 0.25f)
                drawLine(centerColor, Offset(size.width / 2f, 0f), Offset(size.width / 2f, size.height), strokeWidth = 1.2f)
                drawLine(centerColor, Offset(0f, size.height / 2f), Offset(size.width, size.height / 2f), strokeWidth = 1.2f)
            }

            // Positioned EvenHub text container box
            val boxXPx = with(density) { (boxW.toPx() * layout.x / EvenG2DisplayLayout.CANVAS_WIDTH).roundToInt() }
            val boxYPx = with(density) { (boxH.toPx() * layout.y / EvenG2DisplayLayout.CANVAS_HEIGHT).roundToInt() }
            val boxWidthDp = boxW * (layout.width.toFloat() / EvenG2DisplayLayout.CANVAS_WIDTH)
            val boxHeightDp = boxH * (layout.height.toFloat() / EvenG2DisplayLayout.CANVAS_HEIGHT)
            val padDp = boxW * (layout.padding.toFloat() / EvenG2DisplayLayout.CANVAS_WIDTH)

            Box(
                modifier = Modifier
                    .offset { IntOffset(boxXPx, boxYPx) }
                    .size(width = boxWidthDp, height = boxHeightDp)
                    .background(DisplayG2Green.copy(alpha = 0.08f * brightnessAlpha))
                    .border(
                        width = 1.2.dp,
                        color = DisplayG2Green.copy(alpha = 0.85f * brightnessAlpha),
                        shape = RoundedCornerShape(3.dp),
                    )
                    .padding(padDp.coerceAtLeast(3.dp)),
            ) {
                Text(
                    text = sampleText,
                    color = DisplayG2Green.copy(alpha = brightnessAlpha),
                    fontSize = 8.5.sp,
                    lineHeight = 11.sp,
                    fontFamily = FontFamily.Monospace,
                    overflow = TextOverflow.Clip,
                )
            }
        }

        // Right-side vertical indicator bar showing Hardware Y height level (0..12)
        Column(
            modifier = Modifier
                .width(24.dp)
                .height(140.dp)
                .clip(RoundedCornerShape(8.dp))
                .background(Color(0xFF0A111D))
                .border(1.dp, Color(0x22FFFFFF), RoundedCornerShape(8.dp))
                .padding(vertical = 6.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.SpaceBetween,
        ) {
            Text("上", color = Color(0x88FFFFFF), fontSize = 9.sp)
            Box(
                modifier = Modifier
                    .weight(1f)
                    .padding(vertical = 4.dp)
                    .width(4.dp)
                    .clip(RoundedCornerShape(2.dp))
                    .background(Color(0x26FFFFFF)),
            ) {
                val frac = 1f - (hw.displayHeightLevel.toFloat() / EvenG2HardwareDisplayConfig.MAX_DISPLAY_HEIGHT_LEVEL)
                BoxWithConstraints(modifier = Modifier.fillMaxSize()) {
                    val yOffset = (maxHeight - 10.dp) * frac.coerceIn(0f, 1f)
                    Box(
                        modifier = Modifier
                            .offset(y = yOffset)
                            .size(width = 4.dp, height = 10.dp)
                            .clip(RoundedCornerShape(2.dp))
                            .background(DisplayG2Green),
                    )
                }
            }
            Text("下", color = Color(0x88FFFFFF), fontSize = 9.sp)
        }
    }
}

@Composable
private fun FineStepperSlider(
    label: String,
    valueText: String,
    value: Int,
    min: Int,
    max: Int,
    fineStep: Int,
    coarseStep: Int?,
    onValueChange: (Int) -> Unit,
) {
    val safeMax = max.coerceAtLeast(min)
    val clamped = value.coerceIn(min, safeMax)
    val enabled = safeMax > min

    Column(modifier = Modifier.fillMaxWidth()) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(
                text = label,
                color = Color.White,
                fontSize = 13.sp,
                modifier = Modifier.weight(1f),
            )
            Text(
                text = valueText,
                color = DisplayAccentCyan,
                fontSize = 13.sp,
                fontWeight = FontWeight.SemiBold,
            )
        }

        Slider(
            value = clamped.toFloat(),
            onValueChange = { raw ->
                val snapped = if (fineStep > 1) {
                    val offset = ((raw - min) / fineStep).roundToInt() * fineStep
                    (min + offset).coerceIn(min, safeMax)
                } else {
                    raw.roundToInt().coerceIn(min, safeMax)
                }
                if (snapped != clamped) {
                    onValueChange(snapped)
                }
            },
            valueRange = min.toFloat()..(if (enabled) safeMax.toFloat() else (min + 1).toFloat()),
            enabled = enabled,
        )

        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            if (coarseStep != null) {
                StepChipButton(
                    text = "-$coarseStep",
                    enabled = enabled && clamped > min,
                    modifier = Modifier.weight(1f),
                    onClick = { onValueChange((clamped - coarseStep).coerceIn(min, safeMax)) },
                )
            }
            StepChipButton(
                text = "-$fineStep",
                enabled = enabled && clamped > min,
                modifier = Modifier.weight(1f),
                onClick = { onValueChange((clamped - fineStep).coerceIn(min, safeMax)) },
            )
            StepChipButton(
                text = "+$fineStep",
                enabled = enabled && clamped < safeMax,
                modifier = Modifier.weight(1f),
                onClick = { onValueChange((clamped + fineStep).coerceIn(min, safeMax)) },
            )
            if (coarseStep != null) {
                StepChipButton(
                    text = "+$coarseStep",
                    enabled = enabled && clamped < safeMax,
                    modifier = Modifier.weight(1f),
                    onClick = { onValueChange((clamped + coarseStep).coerceIn(min, safeMax)) },
                )
            }
        }
    }
}

@Composable
private fun StepChipButton(
    text: String,
    enabled: Boolean,
    modifier: Modifier = Modifier,
    onClick: () -> Unit,
) {
    OutlinedButton(
        onClick = onClick,
        enabled = enabled,
        modifier = modifier.height(34.dp),
        contentPadding = PaddingValues(horizontal = 4.dp, vertical = 0.dp),
        shape = RoundedCornerShape(10.dp),
    ) {
        Text(text = text, fontSize = 12.sp, fontWeight = FontWeight.Medium)
    }
}

@Composable
private fun MetricBadge(text: String) {
    Box(
        modifier = Modifier
            .clip(RoundedCornerShape(8.dp))
            .background(Color(0xFF1D243E))
            .padding(horizontal = 8.dp, vertical = 4.dp),
    ) {
        Text(
            text = text,
            color = Color(0xDDFFFFFF),
            fontSize = 11.sp,
            fontFamily = FontFamily.Monospace,
        )
    }
}

@Composable
private fun DisplaySectionCard(
    title: String,
    icon: androidx.compose.ui.graphics.vector.ImageVector,
    content: @Composable ColumnScope.() -> Unit,
) {
    Card(
        modifier = Modifier.fillMaxWidth(),
        shape = RoundedCornerShape(18.dp),
        colors = CardDefaults.cardColors(containerColor = DisplayCardDark),
    ) {
        Column(modifier = Modifier.padding(16.dp)) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Icon(
                    imageVector = icon,
                    contentDescription = null,
                    tint = DisplayAccentCyan,
                    modifier = Modifier.size(18.dp),
                )
                Text(
                    text = title,
                    color = DisplayAccentCyan,
                    fontSize = 14.sp,
                    fontWeight = FontWeight.SemiBold,
                )
            }
            Spacer(modifier = Modifier.height(10.dp))
            content()
        }
    }
}
