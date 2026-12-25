package app.hermes.voiceassistant.assistant

import android.Manifest
import android.app.KeyguardManager
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Bundle
import android.provider.Settings
import android.view.WindowManager
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.core.content.ContextCompat
import androidx.lifecycle.lifecycleScope
import app.hermes.voiceassistant.HermesVoiceApplication
import app.hermes.voiceassistant.data.AgentTriggerSlot
import app.hermes.voiceassistant.ui.assistant.AssistantPillBar
import app.hermes.voiceassistant.voice.KarakuriApprovalDecision
import app.hermes.voiceassistant.voice.VoiceModeState
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch

/**
 * Handles android.intent.action.ASSIST (System Digital Assistant) and
 * android.intent.action.VOICE_COMMAND (Bluetooth headset / voice trigger), including over lockscreen.
 *
 * - Unlocked: verifies overlay & mic permissions, starts AssistantService (WindowManager overlay), finishes.
 * - Locked: renders AssistantPillBar directly inside this showWhenLocked translucent Activity while
 *   AssistantService runs the foreground voice loop (bypassing Android 12+ Keyguard overlay hiding).
 */
class AssistantActivity : ComponentActivity() {

    private val micPermissionLauncher = registerForActivityResult(
        ActivityResultContracts.RequestPermission(),
    ) { granted ->
        if (granted) {
            proceedAfterPermissions()
        } else {
            Toast.makeText(this, "音声アシスタントにはマイク権限が必要です", Toast.LENGTH_SHORT).show()
            finish()
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setShowWhenLocked(true)
        setTurnScreenOn(true)
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)

        // Bot がスマホを操作するときは前を空ける。通話は続き、操作の後は AssistantService が画面を重ねて出す
        lifecycleScope.launch {
            AssistantSessionBridge.uiHidden.first { it }
            finish()
        }

        checkPermissionsAndLaunch()
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        checkPermissionsAndLaunch()
    }

    private fun checkPermissionsAndLaunch() {
        val keyguard = getSystemService(KeyguardManager::class.java)
        val isLocked = keyguard?.isKeyguardLocked == true

        val hasMic = ContextCompat.checkSelfPermission(
            this,
            Manifest.permission.RECORD_AUDIO,
        ) == PackageManager.PERMISSION_GRANTED

        if (!hasMic) {
            if (isLocked) {
                Toast.makeText(this, "ロック解除後にマイク権限を許可してください", Toast.LENGTH_SHORT).show()
                finish()
            } else {
                micPermissionLauncher.launch(Manifest.permission.RECORD_AUDIO)
            }
            return
        }

        if (!isLocked && !Settings.canDrawOverlays(this)) {
            Toast.makeText(this, "他のアプリの上に重ねて表示する権限を許可してください", Toast.LENGTH_LONG).show()
            val intent = Intent(
                Settings.ACTION_MANAGE_OVERLAY_PERMISSION,
                Uri.parse("package:$packageName"),
            )
            startActivity(intent)
            finish()
            return
        }

        proceedAfterPermissions()
    }

    private fun proceedAfterPermissions() {
        val keyguard = getSystemService(KeyguardManager::class.java)
        val isLocked = keyguard?.isKeyguardLocked == true

        val fromVoiceCommand = intent?.action == Intent.ACTION_VOICE_COMMAND
        val triggerSlot = AgentTriggerSlot.fromNameOrNull(intent?.getStringExtra(EXTRA_TRIGGER_SLOT))
            ?: AgentTriggerSlot.VOICE_COMMAND
        val externalProfileOverride = extractExternalProfileOverride(intent)

        val serviceIntent = Intent(this, AssistantService::class.java).apply {
            putExtra(AssistantService.EXTRA_RENDER_IN_ACTIVITY, isLocked)
            putExtra(AssistantService.EXTRA_TRIGGER_SLOT, triggerSlot.name)
            putExtra(AssistantService.EXTRA_FROM_VOICE_COMMAND, fromVoiceCommand)
            if (externalProfileOverride != null) {
                putExtra(AssistantService.EXTRA_PROFILE_OVERRIDE, externalProfileOverride)
            }
        }
        startForegroundService(serviceIntent)

        if (!isLocked) {
            finish()
            return
        }

        // Render AssistantPillBar above the lockscreen while AssistantService executes the voice loop
        setContent {
            val isRunning by AssistantSessionBridge.isRunning.collectAsState()
            val controller = AssistantSessionBridge.controller
            val voiceState by (controller?.state?.collectAsState() ?: androidx.compose.runtime.remember {
                androidx.compose.runtime.mutableStateOf(VoiceModeState(isActive = true))
            })

            LaunchedEffect(isRunning, controller) {
                if (!isRunning && controller == null) {
                    // Brief startup window before onStartCommand runs
                    kotlinx.coroutines.delay(500L)
                    if (!AssistantSessionBridge.isRunning.value) {
                        finish()
                    }
                }
            }

            LaunchedEffect(isRunning) {
                if (!isRunning && AssistantSessionBridge.controller != null) {
                    finish()
                }
            }

            Box(
                modifier = Modifier
                    .fillMaxSize()
                    .navigationBarsPadding(),
                contentAlignment = Alignment.BottomCenter,
            ) {
                AssistantPillBar(
                    state = voiceState,
                    isAtTop = false,
                    showPositionToggle = false,
                    onTogglePause = { AssistantSessionBridge.controller?.togglePause() },
                    onInterrupt = { AssistantSessionBridge.controller?.interrupt() },
                    onTogglePosition = {},
                    onClose = {
                        AssistantSessionBridge.controller?.stopAndShutdown()
                        finish()
                    },
                    onApprovalDecision = { id, decision -> decideApproval(id, decision) },
                )
            }
        }
    }

    /**
     * ロック画面の上で承認するときは、通知の「承認」と同じくロック解除を求めてから答える。
     * 拒否は危険がないのでそのまま送る（声での承認はサーバー側の判定に任せる）。
     */
    private fun decideApproval(approvalId: String, decision: KarakuriApprovalDecision) {
        val keyguard = getSystemService(KeyguardManager::class.java)
        if (decision == KarakuriApprovalDecision.DENY || keyguard == null || !keyguard.isKeyguardLocked) {
            AssistantSessionBridge.controller?.decideApproval(approvalId, decision)
            return
        }
        keyguard.requestDismissKeyguard(
            this,
            object : KeyguardManager.KeyguardDismissCallback() {
                override fun onDismissSucceeded() {
                    AssistantSessionBridge.controller?.decideApproval(approvalId, decision)
                }
            },
        )
    }

    private fun extractExternalProfileOverride(src: Intent?): String? {
        if (src == null) return null
        if (src.hasExtra(EXTRA_PROFILE_OVERRIDE)) {
            return src.getStringExtra(EXTRA_PROFILE_OVERRIDE) ?: ""
        }
        if (src.hasExtra(EXTRA_EXTERNAL_PROFILE)) {
            val raw = src.getStringExtra(EXTRA_EXTERNAL_PROFILE).orEmpty().trim()
            return if (raw == "default") "" else raw
        }
        return null
    }

    companion object {
        const val EXTRA_TRIGGER_SLOT = "extra_trigger_slot"
        const val EXTRA_PROFILE_OVERRIDE = "extra_profile_override"
        const val EXTRA_EXTERNAL_PROFILE = "profile"
    }
}
