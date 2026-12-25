package app.hermes.voiceassistant.ui.assistant

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.EnterTransition
import androidx.compose.animation.ExitTransition
import androidx.compose.animation.animateContentSize
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Close
import androidx.compose.material.icons.rounded.KeyboardArrowDown
import androidx.compose.material.icons.rounded.KeyboardArrowUp
import androidx.compose.material.icons.rounded.Mic
import androidx.compose.material.icons.rounded.MicOff
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import app.hermes.voiceassistant.voice.ChatTurn
import app.hermes.voiceassistant.voice.KarakuriApprovalDecision
import app.hermes.voiceassistant.voice.KarakuriVoiceApproval
import app.hermes.voiceassistant.voice.VoiceModeState
import app.hermes.voiceassistant.voice.VoicePhase
import kotlin.math.PI
import kotlin.math.sin

private val PillBgTop = Color(0xE6141428)
private val PillBgBottom = Color(0xF2141428)
private val TextPrimary = Color(0xFFF0F0FF)
private val TextSecondary = Color(0xB3F0F0FF)
private val UserBubbleColor = Color(0xFF2563EB)
private val AssistantBubbleColor = Color(0xFF1E1E3A)
private val G2BadgeColor = Color(0xFF06B6D4)
private val ApprovalCardColor = Color(0xFF2A2040)
private val ApprovalAccent = Color(0xFFFBBF24)
private val ApproveColor = Color(0xFF16A34A)
private val DenyColor = Color(0xFFDC2626)

fun phaseColor(phase: VoicePhase): Color = when (phase) {
    VoicePhase.IDLE -> Color(0xFF4A5568)
    VoicePhase.LISTENING -> Color(0xFF00D4FF)
    VoicePhase.PAUSED -> Color(0xFFFBBF24)
    VoicePhase.SENDING -> Color(0xFFFF8C42)
    VoicePhase.THINKING -> Color(0xFFA855F7)
    VoicePhase.SPEAKING -> Color(0xFF22C55E)
    VoicePhase.ERROR -> Color(0xFFEF4444)
}

fun phaseLabel(phase: VoicePhase, statusText: String?): String = when (phase) {
    VoicePhase.IDLE -> ""
    VoicePhase.LISTENING -> "聞いています…"
    VoicePhase.PAUSED -> "一時停止中"
    VoicePhase.SENDING -> "送信中…"
    VoicePhase.THINKING -> statusText ?: "考え中…"
    VoicePhase.SPEAKING -> statusText ?: "読み上げ中…"
    VoicePhase.ERROR -> "エラー"
}

/**
 * [fillsWindow] は、バーと同じ大きさの窓に出すとき true。外側に透明な余白を作らず、
 * 窓の大きさが 1 コマごとに変わらないよう、伸び縮みの動きも付けない。
 */
@Composable
fun AssistantPillBar(
    state: VoiceModeState,
    isAtTop: Boolean,
    showPositionToggle: Boolean = true,
    onTogglePause: () -> Unit,
    onInterrupt: () -> Unit,
    onTogglePosition: () -> Unit,
    onClose: () -> Unit,
    onApprovalDecision: (approvalId: String, decision: KarakuriApprovalDecision) -> Unit = { _, _ -> },
    fillsWindow: Boolean = false,
    modifier: Modifier = Modifier,
) {
    var historyExpanded by remember { mutableStateOf(false) }
    val accent = phaseColor(state.phase)

    Column(
        modifier = modifier
            .fillMaxWidth()
            .padding(if (fillsWindow) 0.dp else 10.dp),
    ) {
        Box(
            modifier = Modifier
                .fillMaxWidth()
                .clip(RoundedCornerShape(24.dp))
                .background(Brush.verticalGradient(listOf(PillBgTop, PillBgBottom)))
                .then(if (fillsWindow) Modifier else Modifier.animateContentSize())
                .padding(horizontal = 16.dp, vertical = 14.dp),
        ) {
            Column(modifier = Modifier.fillMaxWidth()) {
                // Header strip: phase dot + profile + Even G2 status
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
                                .background(accent),
                        )
                        Spacer(modifier = Modifier.width(8.dp))
                        Text(
                            text = buildString {
                                append("Karakuri")
                                if (state.profileLabel.isNotBlank()) {
                                    append(" · ${state.profileLabel}")
                                }
                            },
                            color = TextSecondary,
                            fontSize = 12.sp,
                            fontWeight = FontWeight.Medium,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                    if (state.evenG2Connected) {
                        Box(
                            modifier = Modifier
                                .clip(RoundedCornerShape(8.dp))
                                .background(G2BadgeColor.copy(alpha = 0.2f))
                                .padding(horizontal = 8.dp, vertical = 2.dp),
                        ) {
                            Text(
                                text = "G2 接続中",
                                color = G2BadgeColor,
                                fontSize = 11.sp,
                                fontWeight = FontWeight.SemiBold,
                            )
                        }
                    }
                }

                // Response / Chat history area (tap to expand/collapse)
                val latestAssistant = state.responseText.ifBlank {
                    state.chatHistory.lastOrNull { it.role == "assistant" }?.text.orEmpty()
                }
                val approval = state.activeApproval
                // 承認待ちの間は重ね表示の高さに収まるよう、返答欄を畳んで承認カードを出す
                val hasBody = approval == null && (
                    latestAssistant.isNotBlank() ||
                        state.chatHistory.isNotEmpty() ||
                        !state.errorMessage.isNullOrBlank()
                    )

                AnimatedVisibility(
                    visible = hasBody,
                    enter = if (fillsWindow) EnterTransition.None else fadeIn() + expandVertically(),
                    exit = if (fillsWindow) ExitTransition.None else fadeOut() + shrinkVertically(),
                ) {
                    Column(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(top = 8.dp)
                            .clickable {
                                if (state.chatHistory.isNotEmpty()) {
                                    historyExpanded = !historyExpanded
                                }
                            },
                    ) {
                        if (historyExpanded && state.chatHistory.isNotEmpty()) {
                            val scrollState = rememberScrollState()
                            LaunchedEffect(state.chatHistory.size) {
                                scrollState.animateScrollTo(scrollState.maxValue)
                            }
                            Column(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .heightIn(max = 210.dp)
                                    .verticalScroll(scrollState),
                                verticalArrangement = Arrangement.spacedBy(6.dp),
                            ) {
                                for (turn in state.chatHistory) {
                                    ChatBubble(turn = turn)
                                }
                            }
                        } else if (latestAssistant.isNotBlank()) {
                            Text(
                                text = latestAssistant,
                                color = TextPrimary,
                                fontSize = 14.sp,
                                lineHeight = 20.sp,
                                maxLines = 5,
                                overflow = TextOverflow.Ellipsis,
                            )
                        }

                        if (!state.errorMessage.isNullOrBlank()) {
                            Spacer(modifier = Modifier.height(4.dp))
                            Text(
                                text = state.errorMessage,
                                color = phaseColor(VoicePhase.ERROR),
                                fontSize = 13.sp,
                                lineHeight = 18.sp,
                            )
                        }
                    }
                }

                if (approval != null) {
                    Spacer(modifier = Modifier.height(8.dp))
                    ApprovalCard(
                        approval = approval,
                        remaining = state.pendingApprovals.size - 1,
                        onDecision = { decision -> onApprovalDecision(approval.id, decision) },
                    )
                }

                // Recognized speech / active status line
                val statusLine = when {
                    state.recognizedText.isNotBlank() &&
                        (state.phase == VoicePhase.LISTENING ||
                            state.phase == VoicePhase.SENDING ||
                            state.phase == VoicePhase.THINKING) -> state.recognizedText
                    else -> phaseLabel(state.phase, state.statusText)
                }
                if (statusLine.isNotBlank()) {
                    Spacer(modifier = Modifier.height(6.dp))
                    Text(
                        text = statusLine,
                        color = TextSecondary,
                        fontSize = 12.sp,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }

                Spacer(modifier = Modifier.height(10.dp))

                // Bottom control bar (tapping interrupts THINKING/SPEAKING)
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clickable(enabled = state.phase.isInterruptable) { onInterrupt() },
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    val canPause = state.phase == VoicePhase.LISTENING || state.phase == VoicePhase.PAUSED
                    IconButton(
                        onClick = onTogglePause,
                        enabled = canPause,
                        modifier = Modifier.size(36.dp),
                    ) {
                        Icon(
                            imageVector = if (state.phase == VoicePhase.PAUSED) Icons.Rounded.MicOff else Icons.Rounded.Mic,
                            contentDescription = if (state.phase == VoicePhase.PAUSED) "再開" else "一時停止",
                            tint = if (canPause) accent else accent.copy(alpha = 0.45f),
                            modifier = Modifier.size(22.dp),
                        )
                    }

                    WaveformBar(
                        phase = state.phase,
                        amplitudeNormalized = state.amplitudeNormalized,
                        color = accent,
                        modifier = Modifier
                            .weight(1f)
                            .height(28.dp)
                            .padding(horizontal = 4.dp),
                    )

                    if (showPositionToggle) {
                        IconButton(
                            onClick = onTogglePosition,
                            modifier = Modifier.size(36.dp),
                        ) {
                            Icon(
                                imageVector = if (isAtTop) Icons.Rounded.KeyboardArrowDown else Icons.Rounded.KeyboardArrowUp,
                                contentDescription = "表示位置を切替",
                                tint = TextSecondary,
                                modifier = Modifier.size(22.dp),
                            )
                        }
                    }

                    IconButton(
                        onClick = onClose,
                        modifier = Modifier.size(36.dp),
                    ) {
                        Icon(
                            imageVector = Icons.Rounded.Close,
                            contentDescription = "終了",
                            tint = TextSecondary,
                            modifier = Modifier.size(20.dp),
                        )
                    }
                }
            }
        }
    }
}

/**
 * 音声通話中の道具の承認依頼。声でも答えられるが、画面では「承認」「拒否」の 2 択だけを出す
 * （「常に許可」のような選択肢は通話中は扱わない）。
 */
@Composable
private fun ApprovalCard(
    approval: KarakuriVoiceApproval,
    remaining: Int,
    onDecision: (KarakuriApprovalDecision) -> Unit,
) {
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(16.dp))
            .background(ApprovalCardColor)
            .padding(horizontal = 12.dp, vertical = 10.dp),
    ) {
        Text(
            text = buildString {
                append("承認待ち")
                if (approval.agentName.isNotBlank()) append(" · ${approval.agentName}")
                if (remaining > 0) append("（ほか $remaining 件）")
            },
            color = ApprovalAccent,
            fontSize = 12.sp,
            fontWeight = FontWeight.SemiBold,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
        Spacer(modifier = Modifier.height(4.dp))
        Text(
            text = approval.title,
            color = TextPrimary,
            fontSize = 15.sp,
            fontWeight = FontWeight.SemiBold,
            lineHeight = 20.sp,
            maxLines = 2,
            overflow = TextOverflow.Ellipsis,
        )
        if (!approval.detail.isNullOrBlank()) {
            Spacer(modifier = Modifier.height(2.dp))
            Text(
                text = approval.detail,
                color = TextSecondary,
                fontSize = 13.sp,
                lineHeight = 18.sp,
                maxLines = 3,
                overflow = TextOverflow.Ellipsis,
            )
        }
        Spacer(modifier = Modifier.height(4.dp))
        Text(
            text = "声で「承認」「拒否」と答えることもできます",
            color = TextSecondary,
            fontSize = 11.sp,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
        Spacer(modifier = Modifier.height(8.dp))
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Button(
                onClick = { onDecision(KarakuriApprovalDecision.DENY) },
                colors = ButtonDefaults.buttonColors(containerColor = DenyColor, contentColor = Color.White),
                modifier = Modifier
                    .weight(1f)
                    .height(40.dp),
            ) {
                Text(text = "拒否", fontWeight = FontWeight.SemiBold)
            }
            Button(
                onClick = { onDecision(KarakuriApprovalDecision.APPROVE) },
                colors = ButtonDefaults.buttonColors(containerColor = ApproveColor, contentColor = Color.White),
                modifier = Modifier
                    .weight(1f)
                    .height(40.dp),
            ) {
                Text(text = "承認", fontWeight = FontWeight.SemiBold)
            }
        }
    }
}

@Composable
private fun ChatBubble(turn: ChatTurn) {
    val isUser = turn.role == "user"
    Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = if (isUser) Arrangement.End else Arrangement.Start,
    ) {
        Box(
            modifier = Modifier
                .widthIn(max = 260.dp)
                .clip(RoundedCornerShape(12.dp))
                .background(if (isUser) UserBubbleColor else AssistantBubbleColor)
                .padding(horizontal = 10.dp, vertical = 6.dp),
        ) {
            Text(
                text = turn.text,
                color = if (isUser) Color.White else TextPrimary,
                style = MaterialTheme.typography.bodySmall,
                fontSize = 13.sp,
                lineHeight = 18.sp,
            )
        }
    }
}

@Composable
private fun WaveformBar(
    phase: VoicePhase,
    amplitudeNormalized: Float,
    color: Color,
    modifier: Modifier = Modifier,
) {
    val transition = rememberInfiniteTransition(label = "waveform")
    val animPhase by transition.animateFloat(
        initialValue = 0f,
        targetValue = (2.0 * PI).toFloat(),
        animationSpec = infiniteRepeatable(
            animation = tween(durationMillis = 1500, easing = LinearEasing),
            repeatMode = RepeatMode.Restart,
        ),
        label = "wave_phase",
    )

    Canvas(modifier = modifier) {
        val barCount = 32
        val totalWidth = size.width
        val maxHeight = size.height
        val slotWidth = totalWidth / barCount
        val barWidth = (slotWidth * 0.55f).coerceAtLeast(2f)

        for (i in 0 until barCount) {
            val pos = i.toFloat() / barCount
            val envelope = sin(pos * PI).toFloat().coerceAtLeast(0.15f)
            val fraction = when (phase) {
                VoicePhase.LISTENING -> {
                    val base = 0.14f + amplitudeNormalized * 0.78f
                    val ripple = 0.12f * sin(animPhase * 2f + i * 0.45f)
                    ((base + ripple) * envelope).coerceIn(0.10f, 1f)
                }
                VoicePhase.PAUSED -> 0.12f
                VoicePhase.SENDING, VoicePhase.THINKING -> {
                    val wave = 0.25f + 0.22f * sin(animPhase + i * 0.35f)
                    (wave * envelope).coerceIn(0.10f, 0.75f)
                }
                VoicePhase.SPEAKING -> {
                    val wave = 0.42f + 0.42f * sin(animPhase * 1.8f + i * 0.5f)
                    (wave * envelope).coerceIn(0.12f, 0.95f)
                }
                VoicePhase.IDLE, VoicePhase.ERROR -> 0.10f
            }
            val barH = maxHeight * fraction
            val left = i * slotWidth + (slotWidth - barWidth) / 2f
            val top = (maxHeight - barH) / 2f
            drawRoundRect(
                color = color.copy(alpha = 0.85f),
                topLeft = Offset(left, top),
                size = Size(barWidth, barH),
                cornerRadius = CornerRadius(barWidth / 2f, barWidth / 2f),
            )
        }
    }
}
