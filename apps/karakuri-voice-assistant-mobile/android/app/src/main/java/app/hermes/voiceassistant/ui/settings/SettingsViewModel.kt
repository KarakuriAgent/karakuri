package app.hermes.voiceassistant.ui.settings

import android.app.Application
import android.content.Intent
import android.content.pm.ApplicationInfo
import android.net.Uri
import android.webkit.CookieManager
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import app.hermes.voiceassistant.HermesVoiceApplication
import app.hermes.voiceassistant.accessibility.AndroidToolSwitch
import app.hermes.voiceassistant.companion.CompanionConnectionState
import app.hermes.voiceassistant.companion.CompanionNotification
import app.hermes.voiceassistant.data.AgentTriggerSlot
import app.hermes.voiceassistant.data.AppSettings
import app.hermes.voiceassistant.data.DecodedSettingsBackup
import app.hermes.voiceassistant.data.EarFunTapAction
import app.hermes.voiceassistant.data.MicInputSource
import app.hermes.voiceassistant.data.SettingsBackupCodec
import app.hermes.voiceassistant.data.StoredAuthState
import app.hermes.voiceassistant.earfun.BondedBluetoothDevice
import app.hermes.voiceassistant.earfun.EarFunConnectionState
import app.hermes.voiceassistant.earfun.EarFunTapSide
import app.hermes.voiceassistant.eveng2.EvenG2ConnectionState
import app.hermes.voiceassistant.eveng2.EvenG2DisplayLayout
import app.hermes.voiceassistant.eveng2.EvenG2HardwareDisplayConfig
import app.hermes.voiceassistant.eveng2.EvenG2KeepAliveService
import app.hermes.voiceassistant.eveng2.ScannedEvenG2Pair
import app.hermes.voiceassistant.hermes.CloudflareAuthRequiredException
import app.hermes.voiceassistant.hermes.HermesAuthException
import app.hermes.voiceassistant.hermes.HermesMobileOAuth
import app.hermes.voiceassistant.hermes.HermesProfile
import app.hermes.voiceassistant.hermes.HermesProviderOption
import app.hermes.voiceassistant.tools.ToolExecutionLogEntry
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

data class InstalledAppItem(
    val packageName: String,
    val label: String,
    val isSystemApp: Boolean,
    val hasLauncherIntent: Boolean,
)

data class SettingsUiState(
    val profiles: List<HermesProfile> = emptyList(),
    val providersByProfile: Map<String, List<HermesProviderOption>> = emptyMap(),
    val isLoadingMetadata: Boolean = false,
    val isLoggingInBrowser: Boolean = false,
    val isLoggingInPassword: Boolean = false,
    val infoMessage: String? = null,
    val errorMessage: String? = null,
) {
    fun providersForProfile(profileName: String): List<HermesProviderOption> =
        providersByProfile[profileName] ?: providersByProfile[""] ?: emptyList()
}

class SettingsViewModel(application: Application) : AndroidViewModel(application) {

    private val app = application as HermesVoiceApplication
    private val settingsRepo = app.settingsRepository
    private val authStore = app.authStore
    private val httpClient = app.hermesHttpClient
    private val evenG2Manager = app.evenG2BleManager
    private val earFunManager = app.earFunClip2SppManager
    private val companionClient = app.companionNodeClient
    private val notificationDispatcher = app.hermesNotificationDispatcher
    private val toolExecutor = app.androidToolExecutor
    private val mobileOAuth = HermesMobileOAuth(httpClient)

    private val isForeground = MutableStateFlow(true)
    private var browserLoginJob: Job? = null
    private var g2BrightnessPushJob: Job? = null
    private var g2HeightPushJob: Job? = null
    private var g2DepthPushJob: Job? = null
    private var g2HeadUpPushJob: Job? = null
    private var g2PreviewPushJob: Job? = null

    private val _isG2PreviewActive = MutableStateFlow(false)
    val isG2PreviewActive: StateFlow<Boolean> = _isG2PreviewActive.asStateFlow()

    val settings: StateFlow<AppSettings> = settingsRepo.settingsFlow.stateIn(
        scope = viewModelScope,
        started = SharingStarted.WhileSubscribed(5_000),
        initialValue = AppSettings(),
    )

    val authState: StateFlow<StoredAuthState> = authStore.stateFlow
    val evenG2State: StateFlow<EvenG2ConnectionState> = evenG2Manager.connectionState
    val isScanningG2: StateFlow<Boolean> = evenG2Manager.isScanning
    val scannedG2Pairs: StateFlow<List<ScannedEvenG2Pair>> = evenG2Manager.scannedPairs
    val earFunState: StateFlow<EarFunConnectionState> = earFunManager.connectionState
    val earFunDebugSummary: StateFlow<String> = earFunManager.debugSummary
    val companionState: StateFlow<CompanionConnectionState> = companionClient.connectionState
    val recentBotHistory: StateFlow<List<CompanionNotification>> = notificationDispatcher.recentHistory
    val toolAuditLog: StateFlow<List<ToolExecutionLogEntry>> = toolExecutor.auditLog
    private val _bondedEarFunCandidates = MutableStateFlow<List<BondedBluetoothDevice>>(emptyList())
    val bondedEarFunCandidates: StateFlow<List<BondedBluetoothDevice>> = _bondedEarFunCandidates.asStateFlow()

    private val _installedApps = MutableStateFlow<List<InstalledAppItem>>(emptyList())
    val installedApps: StateFlow<List<InstalledAppItem>> = _installedApps.asStateFlow()

    private val _isLoadingInstalledApps = MutableStateFlow(false)
    val isLoadingInstalledApps: StateFlow<Boolean> = _isLoadingInstalledApps.asStateFlow()

    private val _uiState = MutableStateFlow(SettingsUiState())
    val uiState: StateFlow<SettingsUiState> = _uiState.asStateFlow()

    init {
        viewModelScope.launch {
            val current = settingsRepo.getSettings()
            if (authStore.currentState.hasHermesCredentials && current.normalizedServerUrl.isNotBlank()) {
                refreshServerMetadata()
            }
            syncKeepAliveService(current)
        }
    }

    private fun hasAnyBtPermission(): Boolean =
        evenG2Manager.hasBlePermissions() || earFunManager.hasBluetoothConnectPermission()

    private fun syncKeepAliveService(s: AppSettings) {
        EvenG2KeepAliveService.syncWithSettings(app, s, hasAnyBtPermission())
    }

    fun setAppForeground(inForeground: Boolean) {
        isForeground.value = inForeground
    }

    fun updateServerUrl(url: String) {
        viewModelScope.launch {
            settingsRepo.updateServerUrl(url)
        }
    }

    fun updateCloudflareServiceToken(clientId: String, clientSecret: String) {
        authStore.update {
            it.copy(
                cfAccessClientId = clientId.trim().ifBlank { null },
                cfAccessClientSecret = clientSecret.trim().ifBlank { null },
            )
        }
    }

    fun updatePresetEnabled(slot: AgentTriggerSlot, enabled: Boolean) {
        viewModelScope.launch {
            settingsRepo.updatePresetEnabled(slot, enabled)
            val s = settingsRepo.getSettings()
            earFunManager.updateSingleTapMusicConfig(
                disableSingleTapMusic = s.earFunDisableSingleTapMusic,
                disableLeftTap = s.isEarFunSideActive(EarFunTapSide.LEFT),
                disableRightTap = s.isEarFunSideActive(EarFunTapSide.RIGHT),
            )
            if (enabled) {
                refreshModelsOnly(s.presetFor(slot).profileName)
            }
        }
    }

    fun updatePresetProfile(slot: AgentTriggerSlot, profileName: String) {
        viewModelScope.launch {
            settingsRepo.updatePresetProfile(slot, profileName)
            val s = settingsRepo.getSettings()
            val effectiveProfile = s.presetFor(slot).profileName
            refreshModelsOnly(effectiveProfile)
            if (slot != AgentTriggerSlot.VOICE_COMMAND) {
                earFunManager.updateSingleTapMusicConfig(
                    disableSingleTapMusic = s.earFunDisableSingleTapMusic,
                    disableLeftTap = s.isEarFunSideActive(EarFunTapSide.LEFT),
                    disableRightTap = s.isEarFunSideActive(EarFunTapSide.RIGHT),
                )
            }
        }
    }

    fun updatePresetUseBotChat(slot: AgentTriggerSlot, useBotChat: Boolean) {
        viewModelScope.launch {
            settingsRepo.updatePresetUseBotChat(slot, useBotChat)
        }
    }

    fun updatePresetModel(slot: AgentTriggerSlot, modelId: String, providerSlug: String) {
        viewModelScope.launch {
            settingsRepo.updatePresetModel(slot, modelId, providerSlug)
        }
    }

    fun updatePresetReasoningEffort(slot: AgentTriggerSlot, effort: String) {
        viewModelScope.launch {
            settingsRepo.updatePresetReasoningEffort(slot, effort)
        }
    }

    fun onPresetTabSelected(slot: AgentTriggerSlot) {
        viewModelScope.launch {
            val profile = settingsRepo.getSettings().presetFor(slot).profileName
            if (!_uiState.value.providersByProfile.containsKey(profile)) {
                refreshModelsOnly(profile)
            }
        }
    }

    fun updateMicInputSource(source: MicInputSource) {
        viewModelScope.launch {
            settingsRepo.updateMicInputSource(source)
        }
    }

    fun updateSilenceTimeout(seconds: Int) {
        viewModelScope.launch {
            settingsRepo.updateSilenceTimeoutSeconds(seconds)
        }
    }

    fun updateTtsSpeechRate(rate: Float) {
        viewModelScope.launch {
            settingsRepo.updateTtsSpeechRate(rate)
        }
    }

    fun updateEvenG2Enabled(enabled: Boolean) {
        viewModelScope.launch {
            settingsRepo.updateEvenG2Enabled(enabled)
            val s = settingsRepo.getSettings()
            if (!enabled) {
                evenG2Manager.disconnect()
            }
            syncKeepAliveService(s)
        }
    }

    fun updateEvenG2KeepAlive(enabled: Boolean) {
        viewModelScope.launch {
            settingsRepo.updateEvenG2KeepAlive(enabled)
            syncKeepAliveService(settingsRepo.getSettings())
        }
    }

    fun startEvenG2Scan() {
        evenG2Manager.startScan()
    }

    fun stopEvenG2Scan() {
        evenG2Manager.stopScan()
    }

    fun selectEvenG2Pair(pair: ScannedEvenG2Pair) {
        evenG2Manager.stopScan()
        viewModelScope.launch {
            settingsRepo.updateEvenG2Devices(
                leftAddress = pair.leftAddress,
                leftName = pair.leftName,
                rightAddress = pair.rightAddress,
                rightName = pair.rightName,
            )
            val s = settingsRepo.getSettings()
            if (s.evenG2Enabled && (s.evenG2KeepAlive || s.evenG2NotificationsEnabled) && hasAnyBtPermission()) {
                EvenG2KeepAliveService.requestReconnect(app)
            } else {
                evenG2Manager.connect(
                    leftAddress = pair.leftAddress,
                    rightAddress = pair.rightAddress,
                    leftName = pair.leftName,
                    rightName = pair.rightName,
                    forceDirect = true,
                )
            }
        }
    }

    fun connectSavedEvenG2() {
        viewModelScope.launch {
            val s = settingsRepo.getSettings()
            if (s.evenG2Enabled && (s.evenG2KeepAlive || s.evenG2NotificationsEnabled) && hasAnyBtPermission()) {
                EvenG2KeepAliveService.requestReconnect(app)
            } else {
                evenG2Manager.connect(
                    leftAddress = s.evenG2LeftAddress,
                    rightAddress = s.evenG2RightAddress,
                    leftName = s.evenG2LeftName,
                    rightName = s.evenG2RightName,
                    forceDirect = true,
                )
            }
        }
    }

    fun disconnectEvenG2() {
        evenG2Manager.disconnect()
        viewModelScope.launch {
            val s = settingsRepo.getSettings()
            if ((!s.earFunEnabled || !s.hasPairedEarFun) && !s.needsCompanionKeepAlive) {
                EvenG2KeepAliveService.stop(app)
            }
        }
    }

    fun clearSavedEvenG2() {
        _isG2PreviewActive.value = false
        evenG2Manager.disconnect()
        viewModelScope.launch {
            settingsRepo.clearEvenG2Devices()
            syncKeepAliveService(settingsRepo.getSettings())
        }
    }

    fun updateEvenG2Brightness(autoBrightness: Boolean, level: Int) {
        val clamped = level.coerceIn(
            EvenG2HardwareDisplayConfig.MIN_BRIGHTNESS_LEVEL,
            EvenG2HardwareDisplayConfig.MAX_BRIGHTNESS_LEVEL,
        )
        viewModelScope.launch {
            settingsRepo.updateEvenG2Brightness(autoBrightness = autoBrightness, level = clamped)
        }
        g2BrightnessPushJob?.cancel()
        g2BrightnessPushJob = viewModelScope.launch(Dispatchers.IO) {
            delay(80L)
            if (evenG2Manager.isReady) {
                evenG2Manager.setHardwareBrightness(level = clamped, autoAdjust = autoBrightness)
                if (_isG2PreviewActive.value) {
                    val s = settingsRepo.getSettings()
                    evenG2Manager.showDisplayPreview(s.evenG2DisplayLayout, s.evenG2HardwareDisplayConfig)
                }
            }
        }
    }

    fun updateEvenG2DisplayHeight(level: Int) {
        val clamped = level.coerceIn(
            EvenG2HardwareDisplayConfig.MIN_DISPLAY_HEIGHT_LEVEL,
            EvenG2HardwareDisplayConfig.MAX_DISPLAY_HEIGHT_LEVEL,
        )
        viewModelScope.launch {
            settingsRepo.updateEvenG2DisplayHeightLevel(clamped)
        }
        g2HeightPushJob?.cancel()
        g2HeightPushJob = viewModelScope.launch(Dispatchers.IO) {
            delay(80L)
            if (evenG2Manager.isReady) {
                evenG2Manager.setHardwareDisplayHeight(clamped)
                if (_isG2PreviewActive.value) {
                    val s = settingsRepo.getSettings()
                    evenG2Manager.showDisplayPreview(s.evenG2DisplayLayout, s.evenG2HardwareDisplayConfig)
                }
            }
        }
    }

    fun updateEvenG2DisplayDepth(level: Int) {
        val clamped = level.coerceIn(
            EvenG2HardwareDisplayConfig.MIN_DISPLAY_DEPTH_LEVEL,
            EvenG2HardwareDisplayConfig.MAX_DISPLAY_DEPTH_LEVEL,
        )
        viewModelScope.launch {
            settingsRepo.updateEvenG2DisplayDepthLevel(clamped)
        }
        g2DepthPushJob?.cancel()
        g2DepthPushJob = viewModelScope.launch(Dispatchers.IO) {
            delay(80L)
            if (evenG2Manager.isReady) {
                evenG2Manager.setHardwareDisplayDepth(clamped)
                if (_isG2PreviewActive.value) {
                    val s = settingsRepo.getSettings()
                    evenG2Manager.showDisplayPreview(s.evenG2DisplayLayout, s.evenG2HardwareDisplayConfig)
                }
            }
        }
    }

    fun updateEvenG2HeadUp(enabled: Boolean, angle: Int) {
        val clamped = angle.coerceIn(
            EvenG2HardwareDisplayConfig.MIN_HEAD_UP_ANGLE,
            EvenG2HardwareDisplayConfig.MAX_HEAD_UP_ANGLE,
        )
        viewModelScope.launch {
            settingsRepo.updateEvenG2HeadUp(enabled = enabled, angle = clamped)
        }
        g2HeadUpPushJob?.cancel()
        g2HeadUpPushJob = viewModelScope.launch(Dispatchers.IO) {
            delay(110L)
            if (evenG2Manager.isReady) {
                evenG2Manager.setHardwareHeadUp(enabled = enabled, angle = clamped)
            }
        }
    }

    fun updateEvenG2SyncHardwareDisplayOnConnect(enabled: Boolean) {
        viewModelScope.launch {
            settingsRepo.updateEvenG2SyncHardwareDisplayOnConnect(enabled)
        }
    }

    fun updateEvenG2DisplayLayout(layout: EvenG2DisplayLayout) {
        val norm = layout.normalized()
        viewModelScope.launch {
            settingsRepo.updateEvenG2DisplayLayout(norm)
        }
        if (_isG2PreviewActive.value) {
            g2PreviewPushJob?.cancel()
            g2PreviewPushJob = viewModelScope.launch(Dispatchers.IO) {
                delay(110L)
                if (_isG2PreviewActive.value && evenG2Manager.isReady) {
                    val hw = settingsRepo.getSettings().evenG2HardwareDisplayConfig
                    evenG2Manager.showDisplayPreview(norm, hw)
                }
            }
        }
    }

    fun setEvenG2PreviewActive(active: Boolean) {
        g2PreviewPushJob?.cancel()
        if (!active) {
            _isG2PreviewActive.value = false
            evenG2Manager.stopDisplayPreviewAsync()
            return
        }
        if (!evenG2Manager.isReady) {
            _isG2PreviewActive.value = false
            return
        }
        _isG2PreviewActive.value = true
        g2PreviewPushJob = viewModelScope.launch(Dispatchers.IO) {
            val s = settingsRepo.getSettings()
            val ok = evenG2Manager.showDisplayPreview(s.evenG2DisplayLayout, s.evenG2HardwareDisplayConfig)
            if (!ok) {
                _isG2PreviewActive.value = false
            }
        }
    }

    fun pushAllEvenG2HardwareDisplaySettings() {
        viewModelScope.launch(Dispatchers.IO) {
            if (!evenG2Manager.isReady) return@launch
            val s = settingsRepo.getSettings()
            evenG2Manager.applyHardwareDisplayConfig(s.evenG2HardwareDisplayConfig)
            if (_isG2PreviewActive.value) {
                evenG2Manager.showDisplayPreview(s.evenG2DisplayLayout, s.evenG2HardwareDisplayConfig)
            }
        }
    }

    fun resetEvenG2DisplaySettings() {
        viewModelScope.launch {
            settingsRepo.resetEvenG2DisplaySettings()
            if (evenG2Manager.isReady) {
                withContext(Dispatchers.IO) {
                    val s = settingsRepo.getSettings()
                    evenG2Manager.applyHardwareDisplayConfig(s.evenG2HardwareDisplayConfig)
                    if (_isG2PreviewActive.value) {
                        evenG2Manager.showDisplayPreview(s.evenG2DisplayLayout, s.evenG2HardwareDisplayConfig)
                    }
                }
            }
        }
    }

    fun updateEvenG2NotificationsEnabled(enabled: Boolean) {
        viewModelScope.launch {
            settingsRepo.updateEvenG2NotificationsEnabled(enabled)
            syncKeepAliveService(settingsRepo.getSettings())
        }
    }

    fun updateEvenG2NotificationDuration(seconds: Int) {
        viewModelScope.launch {
            settingsRepo.updateEvenG2NotificationDurationSeconds(seconds)
        }
    }

    fun toggleEvenG2NotificationPackage(packageName: String, enabled: Boolean) {
        viewModelScope.launch {
            settingsRepo.setEvenG2NotificationPackageEnabled(packageName, enabled)
        }
    }

    fun clearEvenG2NotificationPackages() {
        viewModelScope.launch {
            settingsRepo.clearEvenG2NotificationPackages()
        }
    }

    fun toggleAndroidToolPackage(packageName: String, enabled: Boolean) {
        viewModelScope.launch { settingsRepo.setAndroidToolPackageEnabled(packageName, enabled) }
    }

    fun clearAndroidToolPackages() {
        viewModelScope.launch { settingsRepo.clearAndroidToolPackages() }
    }

    fun updateAndroidShowPointer(enabled: Boolean) {
        viewModelScope.launch { settingsRepo.updateAndroidShowPointer(enabled) }
    }

    private val _hasUnlockSecret = MutableStateFlow(app.unlockSecretStore.hasSecret)
    val hasUnlockSecret: StateFlow<Boolean> = _hasUnlockSecret.asStateFlow()

    /** 空なら消す */
    fun saveUnlockSecret(secret: String) {
        viewModelScope.launch {
            withContext(Dispatchers.IO) { app.unlockSecretStore.save(secret) }
            _hasUnlockSecret.value = app.unlockSecretStore.hasSecret
        }
    }

    fun setAndroidToolSwitches(switches: Set<AndroidToolSwitch>, enabled: Boolean) {
        viewModelScope.launch { settingsRepo.setAndroidToolSwitches(switches, enabled) }
    }

    fun loadInstalledApps() {
        if (_isLoadingInstalledApps.value) return
        viewModelScope.launch {
            _isLoadingInstalledApps.value = true
            val loaded = withContext(Dispatchers.IO) {
                runCatching {
                    val pm = app.packageManager
                    val launcherIntent = Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER)
                    val launcherPackages = pm.queryIntentActivities(launcherIntent, 0)
                        .mapNotNull { it.activityInfo?.packageName }
                        .toSet()
                    val selfPkg = app.packageName
                    pm.getInstalledApplications(0)
                        .asSequence()
                        .filter { it.packageName != selfPkg }
                        .map { info ->
                            val label = runCatching { pm.getApplicationLabel(info).toString().trim() }
                                .getOrDefault("")
                                .ifBlank { info.packageName }
                            val isSys = (info.flags and ApplicationInfo.FLAG_SYSTEM) != 0
                            InstalledAppItem(
                                packageName = info.packageName,
                                label = label,
                                isSystemApp = isSys,
                                hasLauncherIntent = launcherPackages.contains(info.packageName),
                            )
                        }
                        .sortedBy { it.label.lowercase() }
                        .toList()
                }.getOrDefault(emptyList())
            }
            _installedApps.value = loaded
            _isLoadingInstalledApps.value = false
        }
    }

    fun updateEarFunEnabled(enabled: Boolean) {
        viewModelScope.launch {
            settingsRepo.updateEarFunEnabled(enabled)
            val s = settingsRepo.getSettings()
            if (!enabled) {
                earFunManager.disconnect(restoreButtonConfig = true)
            } else {
                refreshBondedEarFunDevices()
            }
            syncKeepAliveService(s)
        }
    }

    fun refreshBondedEarFunDevices() {
        _bondedEarFunCandidates.value = earFunManager.getBondedClassicDevices()
    }

    fun selectEarFunDevice(device: BondedBluetoothDevice) {
        viewModelScope.launch {
            settingsRepo.updateEarFunDevice(device.address, device.name)
            _bondedEarFunCandidates.value = emptyList()
            val s = settingsRepo.getSettings()
            syncKeepAliveService(s)
        }
    }

    fun connectSavedEarFun() {
        viewModelScope.launch {
            val s = settingsRepo.getSettings()
            if (s.earFunEnabled && s.hasPairedEarFun) {
                syncKeepAliveService(s)
                earFunManager.connect(
                    address = s.earFunDeviceAddress,
                    disableSingleTapMusic = s.earFunDisableSingleTapMusic,
                    disableLeftTap = s.isEarFunSideActive(EarFunTapSide.LEFT),
                    disableRightTap = s.isEarFunSideActive(EarFunTapSide.RIGHT),
                )
            }
        }
    }

    fun disconnectEarFun() {
        earFunManager.disconnectAsync(restoreButtonConfig = true)
        viewModelScope.launch {
            val s = settingsRepo.getSettings()
            if ((!s.evenG2Enabled || !s.evenG2KeepAlive || !s.hasPairedEvenG2) && !s.needsCompanionKeepAlive) {
                EvenG2KeepAliveService.stop(app)
            }
        }
    }

    fun clearSavedEarFun() {
        earFunManager.disconnectAsync(restoreButtonConfig = true)
        viewModelScope.launch {
            settingsRepo.clearEarFunDevice()
            syncKeepAliveService(settingsRepo.getSettings())
        }
    }

    fun updateEarFunDisableSingleTapMusic(disable: Boolean) {
        viewModelScope.launch {
            settingsRepo.updateEarFunDisableSingleTapMusic(disable)
            val s = settingsRepo.getSettings()
            earFunManager.updateSingleTapMusicConfig(
                disableSingleTapMusic = disable,
                disableLeftTap = s.isEarFunSideActive(EarFunTapSide.LEFT),
                disableRightTap = s.isEarFunSideActive(EarFunTapSide.RIGHT),
            )
        }
    }

    /**
     * Exact hermes-console external browser PKCE OAuth login (http://127.0.0.1:<port>/callback).
     */
    fun loginWithExternalBrowser(
        serverUrlDraft: String,
        openExternalBrowser: (authorizeUrl: String) -> Boolean,
    ) {
        val baseUrl = AppSettings.normalizeBaseUrl(serverUrlDraft)
        if (baseUrl.isBlank()) {
            _uiState.update { it.copy(errorMessage = "サーバー URL を入力してください") }
            return
        }

        browserLoginJob?.cancel()
        mobileOAuth.cancel()
        browserLoginJob = viewModelScope.launch {
            settingsRepo.updateServerUrl(baseUrl)
            _uiState.update {
                it.copy(
                    isLoggingInBrowser = true,
                    errorMessage = null,
                    infoMessage = "外部ブラウザでログインしてください…",
                )
            }
            try {
                mobileOAuth.runExternalBrowserLogin(
                    baseUrl = baseUrl,
                    isAppInForeground = isForeground,
                    openExternalBrowser = openExternalBrowser,
                )
                _uiState.update {
                    it.copy(
                        isLoggingInBrowser = false,
                        infoMessage = "Karakuri にログインしました",
                    )
                }
                refreshServerMetadata()
            } catch (e: CloudflareAuthRequiredException) {
                _uiState.update {
                    it.copy(
                        isLoggingInBrowser = false,
                        errorMessage = "Cloudflare Access がトークン交換を遮断しました。「WebViewでログイン」または「Cloudflare Service Token」を設定してください",
                    )
                }
            } catch (e: Exception) {
                _uiState.update {
                    it.copy(
                        isLoggingInBrowser = false,
                        errorMessage = e.message ?: "ブラウザログインが中断または失敗しました",
                    )
                }
            }
        }
    }

    fun cancelBrowserLogin() {
        mobileOAuth.cancel()
        browserLoginJob?.cancel()
        browserLoginJob = null
        _uiState.update { it.copy(isLoggingInBrowser = false, infoMessage = null) }
    }

    fun loginWithApiToken(rawUrl: String, rawToken: String) {
        viewModelScope.launch {
            val baseUrl = AppSettings.normalizeBaseUrl(rawUrl)
            if (baseUrl.isBlank()) {
                _uiState.update { it.copy(errorMessage = "サーバー URL を入力してください") }
                return@launch
            }
            settingsRepo.updateServerUrl(baseUrl)
            _uiState.update { it.copy(isLoggingInPassword = true, errorMessage = null, infoMessage = null) }
            try {
                val me = httpClient.loginWithApiToken(baseUrl, rawToken)
                _uiState.update {
                    it.copy(
                        isLoggingInPassword = false,
                        infoMessage = "Karakuri に API トークンでログインしました${me.userId.takeIf { u -> u.isNotBlank() }?.let { u -> " ($u)" } ?: ""}",
                    )
                }
                refreshServerMetadata()
            } catch (e: CloudflareAuthRequiredException) {
                _uiState.update {
                    it.copy(
                        isLoggingInPassword = false,
                        errorMessage = "Cloudflare Access が通信を遮断しました。「WebViewログイン」または Service Token を併用してください",
                    )
                }
            } catch (e: Exception) {
                _uiState.update {
                    it.copy(
                        isLoggingInPassword = false,
                        errorMessage = e.message ?: "API トークン認証に失敗しました",
                    )
                }
            }
        }
    }

    fun loginWithPassword(username: String, password: String) {
        viewModelScope.launch {
            val baseUrl = settingsRepo.getSettings().normalizedServerUrl
            if (baseUrl.isBlank()) {
                _uiState.update { it.copy(errorMessage = "サーバー URL を入力してください") }
                return@launch
            }
            _uiState.update { it.copy(isLoggingInPassword = true, errorMessage = null, infoMessage = null) }
            try {
                httpClient.loginWithPassword(baseUrl, username.trim(), password)
                _uiState.update {
                    it.copy(
                        isLoggingInPassword = false,
                        infoMessage = "Karakuri にログインしました",
                    )
                }
                refreshServerMetadata()
            } catch (e: CloudflareAuthRequiredException) {
                _uiState.update {
                    it.copy(
                        isLoggingInPassword = false,
                        errorMessage = "先に「WebViewでログイン」または「Cloudflare Service Token」で Cloudflare 認証を通過してください",
                    )
                }
            } catch (e: Exception) {
                _uiState.update {
                    it.copy(
                        isLoggingInPassword = false,
                        errorMessage = e.message ?: "ログインに失敗しました",
                    )
                }
            }
        }
    }

    fun logout() {
        cancelBrowserLogin()
        val state = authStore.currentState
        val tokenIdToRevoke = state.oauthSession?.tokenId
        val baseUrlToRevoke = state.oauthSession?.baseUrl?.ifBlank { state.baseUrl }.orEmpty()
        viewModelScope.launch {
            if (!tokenIdToRevoke.isNullOrBlank() && baseUrlToRevoke.isNotBlank()) {
                httpClient.revokeTokenBestEffort(baseUrlToRevoke, tokenIdToRevoke)
            }
            authStore.clear()
            runCatching {
                CookieManager.getInstance().removeAllCookies(null)
                CookieManager.getInstance().flush()
            }
            _uiState.value = SettingsUiState(infoMessage = "ログアウトしました")
        }
    }

    fun onWebViewLoginReturned() {
        refreshServerMetadata()
    }

    fun refreshServerMetadata() {
        viewModelScope.launch {
            val s = settingsRepo.getSettings()
            val baseUrl = s.normalizedServerUrl
            if (baseUrl.isBlank()) return@launch

            _uiState.update { it.copy(isLoadingMetadata = true, errorMessage = null, infoMessage = null) }
            try {
                val status = httpClient.getStatus(baseUrl)
                if (!status.authRequired && authStore.currentState.sessionToken.isNullOrBlank()) {
                    runCatching { httpClient.scrapeSessionToken(baseUrl) }
                }
                val profiles = httpClient.listProfiles(baseUrl)
                val distinctProfiles = linkedSetOf(
                    s.profileName,
                    s.presetFor(AgentTriggerSlot.EARFUN_LEFT_TAP).profileName,
                    s.presetFor(AgentTriggerSlot.EARFUN_RIGHT_TAP).profileName,
                )
                val providersMap = LinkedHashMap<String, List<HermesProviderOption>>()
                for (prof in distinctProfiles) {
                    val opts = runCatching {
                        httpClient.getModelOptions(baseUrl, prof)
                    }.getOrDefault(emptyList())
                    providersMap[prof] = opts
                }

                _uiState.update {
                    it.copy(
                        profiles = profiles,
                        providersByProfile = it.providersByProfile + providersMap,
                        isLoadingMetadata = false,
                        infoMessage = "Bot / プロファイル (${profiles.size}件) を同期しました",
                    )
                }
            } catch (e: CloudflareAuthRequiredException) {
                _uiState.update {
                    it.copy(
                        isLoadingMetadata = false,
                        errorMessage = "Cloudflare Access の認証が必要です。「WebViewログイン」または Service Token を設定してください",
                    )
                }
            } catch (e: HermesAuthException) {
                _uiState.update {
                    it.copy(
                        isLoadingMetadata = false,
                        errorMessage = e.message ?: "Karakuri の認証が必要です。API トークン（krk_...）または WebView ログインを設定してください",
                    )
                }
            } catch (e: Exception) {
                _uiState.update {
                    it.copy(
                        isLoadingMetadata = false,
                        errorMessage = e.message ?: "サーバー情報の取得に失敗しました",
                    )
                }
            }
        }
    }

    private fun refreshModelsOnly(profileName: String) {
        viewModelScope.launch {
            val baseUrl = settingsRepo.getSettings().normalizedServerUrl
            if (baseUrl.isBlank()) return@launch
            runCatching {
                httpClient.getModelOptions(baseUrl, profileName)
            }.onSuccess { providers ->
                _uiState.update {
                    it.copy(providersByProfile = it.providersByProfile + (profileName to providers))
                }
            }
        }
    }

    fun exportSettingsBackupToUri(uri: Uri, includeAuthCredentials: Boolean) {
        viewModelScope.launch {
            _uiState.update { it.copy(errorMessage = null, infoMessage = null) }
            val result = withContext(Dispatchers.IO) {
                runCatching {
                    val currentSettings = settingsRepo.getSettings()
                    val authPayload = if (includeAuthCredentials) authStore.currentState else null
                    val jsonText = SettingsBackupCodec.encode(
                        settings = currentSettings,
                        authState = authPayload,
                    )
                    val out = app.contentResolver.openOutputStream(uri, "wt")
                        ?: app.contentResolver.openOutputStream(uri)
                        ?: error("保存先ファイルを開けませんでした")
                    out.use { stream ->
                        stream.write(jsonText.toByteArray(Charsets.UTF_8))
                        stream.flush()
                    }
                }
            }
            result.onSuccess {
                val suffix = if (includeAuthCredentials) "（ログイン情報を含む）" else ""
                _uiState.update {
                    it.copy(
                        infoMessage = "全設定をバックアップファイルへ書き出しました$suffix",
                        errorMessage = null,
                    )
                }
            }.onFailure { err ->
                _uiState.update {
                    it.copy(
                        errorMessage = "バックアップの書き出しに失敗しました: ${err.message ?: err.javaClass.simpleName}",
                        infoMessage = null,
                    )
                }
            }
        }
    }

    fun buildSettingsBackupJson(
        includeAuthCredentials: Boolean,
        onReady: (String) -> Unit,
    ) {
        viewModelScope.launch {
            val jsonText = withContext(Dispatchers.IO) {
                val currentSettings = settingsRepo.getSettings()
                val authPayload = if (includeAuthCredentials) authStore.currentState else null
                SettingsBackupCodec.encode(
                    settings = currentSettings,
                    authState = authPayload,
                )
            }
            onReady(jsonText)
            val suffix = if (includeAuthCredentials) "（ログイン情報を含む）" else ""
            _uiState.update {
                it.copy(
                    infoMessage = "全設定のバックアップ JSON をクリップボードへコピーしました$suffix",
                    errorMessage = null,
                )
            }
        }
    }

    fun parseSettingsBackupFromUri(
        uri: Uri,
        onParsed: (DecodedSettingsBackup) -> Unit,
    ) {
        viewModelScope.launch {
            _uiState.update { it.copy(errorMessage = null, infoMessage = null) }
            val result = withContext(Dispatchers.IO) {
                runCatching {
                    val raw = app.contentResolver.openInputStream(uri)?.use { stream ->
                        stream.bufferedReader(Charsets.UTF_8).readText()
                    } ?: error("バックアップファイルを開けませんでした")
                    SettingsBackupCodec.decode(raw).getOrThrow()
                }
            }
            result.onSuccess { decoded ->
                onParsed(decoded)
            }.onFailure { err ->
                _uiState.update {
                    it.copy(
                        errorMessage = "バックアップの読み込みに失敗しました: ${err.message ?: err.javaClass.simpleName}",
                        infoMessage = null,
                    )
                }
            }
        }
    }

    fun parseSettingsBackupJson(
        rawJson: String,
        onParsed: (DecodedSettingsBackup) -> Unit,
    ) {
        _uiState.update { it.copy(errorMessage = null, infoMessage = null) }
        SettingsBackupCodec.decode(rawJson)
            .onSuccess { decoded -> onParsed(decoded) }
            .onFailure { err ->
                _uiState.update {
                    it.copy(
                        errorMessage = "バックアップ JSON の解析に失敗しました: ${err.message ?: err.javaClass.simpleName}",
                        infoMessage = null,
                    )
                }
            }
    }

    fun applyImportedSettingsBackup(
        backup: DecodedSettingsBackup,
        restoreAuthIfPresent: Boolean = true,
    ) {
        viewModelScope.launch {
            _uiState.update { it.copy(errorMessage = null, infoMessage = null) }
            val result = runCatching {
                settingsRepo.replaceAllSettings(backup.settings)
                val importedAuth = if (restoreAuthIfPresent) backup.authState else null
                val restoredAuth = importedAuth != null
                if (importedAuth != null) {
                    authStore.update { importedAuth }
                }
                val s = settingsRepo.getSettings()
                evenG2Manager.updateDisplayConfig(
                    layout = s.evenG2DisplayLayout,
                    hardwareConfig = s.evenG2HardwareDisplayConfig,
                )
                if (!s.evenG2Enabled) {
                    _isG2PreviewActive.value = false
                    evenG2Manager.disconnect()
                } else if (evenG2Manager.isReady && s.evenG2SyncHardwareDisplayOnConnect) {
                    withContext(Dispatchers.IO) {
                        evenG2Manager.applyHardwareDisplayConfig(s.evenG2HardwareDisplayConfig)
                    }
                }
                if (!s.earFunEnabled) {
                    earFunManager.disconnect(restoreButtonConfig = true)
                } else {
                    earFunManager.updateSingleTapMusicConfig(
                        disableSingleTapMusic = s.earFunDisableSingleTapMusic,
                        disableLeftTap = s.isEarFunSideActive(EarFunTapSide.LEFT),
                        disableRightTap = s.isEarFunSideActive(EarFunTapSide.RIGHT),
                    )
                }
                if (!s.needsCompanionKeepAlive) {
                    companionClient.disconnect()
                }
                syncKeepAliveService(s)
                restoredAuth
            }
            result.onSuccess { restoredAuth ->
                val msg = if (restoredAuth) {
                    "全設定とログイン情報をバックアップから復元しました"
                } else {
                    "全設定をバックアップから復元しました"
                }
                _uiState.update { it.copy(infoMessage = msg, errorMessage = null) }
            }.onFailure { err ->
                _uiState.update {
                    it.copy(
                        errorMessage = "設定の復元に失敗しました: ${err.message ?: err.javaClass.simpleName}",
                        infoMessage = null,
                    )
                }
            }
        }
    }

    fun updateEarFunTapAction(side: EarFunTapSide, action: EarFunTapAction) {
        viewModelScope.launch {
            settingsRepo.updateEarFunTapAction(side, action)
            val s = settingsRepo.getSettings()
            earFunManager.updateSingleTapMusicConfig(
                disableSingleTapMusic = s.earFunDisableSingleTapMusic,
                disableLeftTap = s.isEarFunSideActive(EarFunTapSide.LEFT),
                disableRightTap = s.isEarFunSideActive(EarFunTapSide.RIGHT),
            )
        }
    }

    fun updateCompanionEnabled(enabled: Boolean) {
        viewModelScope.launch {
            settingsRepo.updateCompanionEnabled(enabled)
            val s = settingsRepo.getSettings()
            if (!enabled) {
                companionClient.disconnect()
            }
            syncKeepAliveService(s)
        }
    }

    fun updateCompanionBridgeUrl(url: String) {
        viewModelScope.launch {
            settingsRepo.updateCompanionBridgeUrl(url)
            val s = settingsRepo.getSettings()
            syncKeepAliveService(s)
        }
    }

    fun updateCompanionBridgeToken(token: String) {
        authStore.update {
            it.copy(companionBridgeToken = token.trim().ifBlank { null })
        }
    }

    fun updateCompanionSubscribedProfile(profile: String) {
        viewModelScope.launch {
            settingsRepo.updateCompanionSubscribedProfile(profile)
            if (companionClient.isConnected) {
                withContext(Dispatchers.IO) { companionClient.registerNodeNow() }
            }
        }
    }

    fun updateCompanionAutoEvenG2(enabled: Boolean) {
        viewModelScope.launch { settingsRepo.updateCompanionAutoEvenG2(enabled) }
    }

    fun updateCompanionAutoEarphoneTts(enabled: Boolean) {
        viewModelScope.launch { settingsRepo.updateCompanionAutoEarphoneTts(enabled) }
    }

    fun updateCompanionSpeakerFallbackUrgent(enabled: Boolean) {
        viewModelScope.launch { settingsRepo.updateCompanionSpeakerFallbackUrgent(enabled) }
    }

    fun updateCompanionMaxSpokenChars(maxChars: Int) {
        viewModelScope.launch { settingsRepo.updateCompanionMaxSpokenChars(maxChars) }
    }

    fun updateCompanionReplyWindowSeconds(seconds: Int) {
        viewModelScope.launch { settingsRepo.updateCompanionReplyWindowSeconds(seconds) }
    }

    fun updateCompanionToolsEnabled(enabled: Boolean) {
        viewModelScope.launch {
            settingsRepo.updateCompanionToolsEnabled(enabled)
            if (companionClient.isConnected) {
                withContext(Dispatchers.IO) { companionClient.registerNodeNow() }
            }
        }
    }

    fun updateCompanionAllowTier2Tools(enabled: Boolean) {
        viewModelScope.launch {
            settingsRepo.updateCompanionAllowTier2Tools(enabled)
            if (companionClient.isConnected) {
                withContext(Dispatchers.IO) { companionClient.registerNodeNow() }
            }
        }
    }

    fun reconnectCompanionBridge() {
        viewModelScope.launch {
            val s = settingsRepo.getSettings()
            if (!s.needsCompanionKeepAlive) {
                _uiState.update { it.copy(errorMessage = "Karakuri サーバー URL を設定し、連携を ON にしてください") }
                return@launch
            }
            companionClient.disconnect()
            EvenG2KeepAliveService.requestReconnect(app)
        }
    }

    fun replayLatestBotChatNow() {
        viewModelScope.launch {
            val s = settingsRepo.getSettings()
            val subProfile = s.companionSubscribedProfile.takeIf { it.isNotBlank() }
            notificationDispatcher.replayLatestHistory(
                profileFilter = subProfile,
                fetchFallback = { companionClient.fetchLatestHistoryFromBridge(subProfile) },
            )
        }
    }

    fun clearBanner() {
        _uiState.update { it.copy(errorMessage = null, infoMessage = null) }
    }

    override fun onCleared() {
        mobileOAuth.cancel()
        super.onCleared()
    }
}
