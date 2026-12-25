package app.hermes.voiceassistant

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.viewModels
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.graphics.Color
import app.hermes.voiceassistant.ui.settings.AndroidToolAppPickerScreen
import app.hermes.voiceassistant.ui.settings.EvenG2DisplaySettingsScreen
import app.hermes.voiceassistant.ui.settings.NotificationAppPickerScreen
import app.hermes.voiceassistant.ui.settings.SettingsScreen
import app.hermes.voiceassistant.ui.settings.SettingsViewModel

private enum class MainSettingsRoute {
    SETTINGS,
    NOTIFICATION_APP_PICKER,
    ANDROID_TOOL_APP_PICKER,
    EVEN_G2_DISPLAY_SETTINGS,
}

/**
 * Normal launcher entry point opens Settings (not a chat screen).
 */
class MainActivity : ComponentActivity() {

    private val viewModel: SettingsViewModel by viewModels()

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        setContent {
            MaterialTheme(
                colorScheme = darkColorScheme(
                    primary = Color(0xFF00D4FF),
                    secondary = Color(0xFFA855F7),
                    background = Color(0xFF0B0F1E),
                    surface = Color(0xFF14182C),
                ),
            ) {
                var activeRoute by rememberSaveable { mutableStateOf(MainSettingsRoute.SETTINGS) }
                when (activeRoute) {
                    MainSettingsRoute.NOTIFICATION_APP_PICKER -> {
                        NotificationAppPickerScreen(
                            viewModel = viewModel,
                            onBack = { activeRoute = MainSettingsRoute.SETTINGS },
                        )
                    }
                    MainSettingsRoute.ANDROID_TOOL_APP_PICKER -> {
                        AndroidToolAppPickerScreen(
                            viewModel = viewModel,
                            onBack = { activeRoute = MainSettingsRoute.SETTINGS },
                        )
                    }
                    MainSettingsRoute.EVEN_G2_DISPLAY_SETTINGS -> {
                        EvenG2DisplaySettingsScreen(
                            viewModel = viewModel,
                            onBack = { activeRoute = MainSettingsRoute.SETTINGS },
                        )
                    }
                    MainSettingsRoute.SETTINGS -> {
                        SettingsScreen(
                            viewModel = viewModel,
                            onOpenNotificationAppPicker = {
                                activeRoute = MainSettingsRoute.NOTIFICATION_APP_PICKER
                            },
                            onOpenAndroidToolAppPicker = {
                                activeRoute = MainSettingsRoute.ANDROID_TOOL_APP_PICKER
                            },
                            onOpenEvenG2DisplaySettings = {
                                activeRoute = MainSettingsRoute.EVEN_G2_DISPLAY_SETTINGS
                            },
                        )
                    }
                }
            }
        }
    }
}
