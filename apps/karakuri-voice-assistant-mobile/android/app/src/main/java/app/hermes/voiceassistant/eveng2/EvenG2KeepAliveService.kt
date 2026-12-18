package app.hermes.voiceassistant.eveng2

import android.app.AlarmManager
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.bluetooth.BluetoothA2dp
import android.bluetooth.BluetoothAdapter
import android.bluetooth.BluetoothDevice
import android.bluetooth.BluetoothHeadset
import android.bluetooth.BluetoothProfile
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.ServiceInfo
import android.net.ConnectivityManager
import android.net.Network
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import android.os.SystemClock
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat
import androidx.lifecycle.LifecycleService
import androidx.lifecycle.lifecycleScope
import app.hermes.voiceassistant.HermesVoiceApplication
import app.hermes.voiceassistant.MainActivity
import app.hermes.voiceassistant.R
import app.hermes.voiceassistant.assistant.AssistantActivity
import app.hermes.voiceassistant.assistant.AssistantSessionBridge
import app.hermes.voiceassistant.companion.CompanionConnectionState
import app.hermes.voiceassistant.data.AgentTriggerSlot
import app.hermes.voiceassistant.data.AppSettings
import app.hermes.voiceassistant.data.EarFunTapAction
import app.hermes.voiceassistant.earfun.EarFunConnectionState
import app.hermes.voiceassistant.earfun.EarFunTapSide
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Resilient Foreground Service (`connectedDevice`) that maintains persistent Bluetooth links
 * across long screen-off / Doze intervals:
 * 1. Even G2 BLE auto-reconnect + 45s RSSI liveness probe & BLE link keep-alive (SID 0x80)
 * 2. EarFun Clip 2 Classic SPP tap listener (`CMD 23 65`) + periodic 40s liveness probe (`10 10`)
 * 3. Bluetooth ACL / HFP / A2DP & screen-on receiver + Doze-safe exact AlarmManager wakeup tick
 */
class EvenG2KeepAliveService : LifecycleService() {

    private var g2MaintainJob: Job? = null
    private var g2DisconnectObserverJob: Job? = null
    private var earFunMaintainJob: Job? = null
    private var earFunDisconnectObserverJob: Job? = null
    private var companionMaintainJob: Job? = null
    private var tapObserverJob: Job? = null
    private var stateObserverJob: Job? = null
    private var receiverRegistered = false
    private var networkCallbackRegistered = false

    private val g2WakeSignal = Channel<Unit>(Channel.CONFLATED)
    private val earFunWakeSignal = Channel<Unit>(Channel.CONFLATED)
    private val companionWakeSignal = Channel<Unit>(Channel.CONFLATED)
    private val forceG2TickProbe = AtomicBoolean(false)
    private val forceEarFunTickProbe = AtomicBoolean(false)
    private val resetG2Backoff = AtomicBoolean(false)
    private val forceG2DirectConnect = AtomicBoolean(false)
    private val resetEarFunBackoff = AtomicBoolean(false)
    private val resetCompanionBackoff = AtomicBoolean(false)

    private val networkCallback = object : ConnectivityManager.NetworkCallback() {
        override fun onAvailable(network: Network) {
            resetCompanionBackoff.set(true)
            companionWakeSignal.trySend(Unit)
        }
    }

    @Volatile
    private var lastG2KeepAliveElapsedMs: Long = 0L

    @Volatile
    private var lastEarFunProbeElapsedMs: Long = 0L

    @Volatile
    private var nextAlarmElapsedMs: Long = 0L

    @Volatile
    private var lastNotificationText: String? = null

    private val systemEventReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) {
            val app = application as? HermesVoiceApplication ?: return
            when (intent.action) {
                BluetoothDevice.ACTION_ACL_DISCONNECTED -> {
                    val device = getParcelableDevice(intent)
                    val addr = device?.address.orEmpty()
                    if (addr.isNotBlank()) {
                        val transport = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                            intent.getIntExtra(BluetoothDevice.EXTRA_TRANSPORT, BluetoothDevice.TRANSPORT_AUTO)
                        } else {
                            BluetoothDevice.TRANSPORT_AUTO
                        }
                        val wl = acquireBriefWakeLock("hermes:bt_acl", 6_000L)
                        lifecycleScope.launch(Dispatchers.IO) {
                            try {
                                val g2Affected = if (transport != BluetoothDevice.TRANSPORT_BREDR) {
                                    app.evenG2BleManager.handleAclDisconnected(addr)
                                } else {
                                    false
                                }
                                val earFunAffected = if (transport != BluetoothDevice.TRANSPORT_LE) {
                                    app.earFunClip2SppManager.handleAclDisconnected(addr)
                                } else {
                                    false
                                }
                                if (g2Affected) g2WakeSignal.trySend(Unit)
                                if (earFunAffected) earFunWakeSignal.trySend(Unit)
                            } finally {
                                releaseWakeLockQuietly(wl)
                            }
                        }
                    }
                }
                BluetoothDevice.ACTION_ACL_CONNECTED -> {
                    g2WakeSignal.trySend(Unit)
                    earFunWakeSignal.trySend(Unit)
                }
                BluetoothHeadset.ACTION_CONNECTION_STATE_CHANGED,
                BluetoothA2dp.ACTION_CONNECTION_STATE_CHANGED,
                -> {
                    val state = intent.getIntExtra(BluetoothProfile.EXTRA_STATE, -1)
                    if (state == BluetoothProfile.STATE_CONNECTED) {
                        earFunWakeSignal.trySend(Unit)
                    }
                }
                BluetoothAdapter.ACTION_STATE_CHANGED -> {
                    val state = intent.getIntExtra(BluetoothAdapter.EXTRA_STATE, BluetoothAdapter.ERROR)
                    if (state == BluetoothAdapter.STATE_OFF || state == BluetoothAdapter.STATE_TURNING_OFF) {
                        app.evenG2BleManager.disconnect()
                        app.earFunClip2SppManager.disconnectAsync(restoreButtonConfig = false)
                    } else if (state == BluetoothAdapter.STATE_ON) {
                        g2WakeSignal.trySend(Unit)
                        earFunWakeSignal.trySend(Unit)
                    }
                }
                Intent.ACTION_SCREEN_ON -> {
                    forceG2TickProbe.set(true)
                    forceEarFunTickProbe.set(true)
                    if (!app.evenG2BleManager.isReady) {
                        forceG2DirectConnect.set(true)
                    }
                    g2WakeSignal.trySend(Unit)
                    earFunWakeSignal.trySend(Unit)
                    companionWakeSignal.trySend(Unit)
                }
            }
        }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        super.onStartCommand(intent, flags, startId)
        val app = application as HermesVoiceApplication

        if (intent?.action == ACTION_STOP) {
            cancelKeepAliveAlarm()
            app.evenG2BleManager.disconnect()
            app.earFunClip2SppManager.disconnectAsync(restoreButtonConfig = true)
            app.companionNodeClient.disconnect()
            stopSelfCleanly()
            return START_NOT_STICKY
        }

        val hasAnyBtPermission = app.evenG2BleManager.hasBlePermissions() ||
            app.earFunClip2SppManager.hasBluetoothConnectPermission()

        ensureNotificationChannel()
        val currentText = lastNotificationText ?: "Karakuri 常駐連携を準備中…"
        val notification = buildNotification(currentText)
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
                val fgsType = if (hasAnyBtPermission) {
                    ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE or
                        ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE
                } else {
                    ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE
                }
                startForeground(NOTIFICATION_ID, notification, fgsType)
            } else {
                startForeground(NOTIFICATION_ID, notification)
            }
        } catch (e: Exception) {
            Log.e(TAG, "Failed to start keep-alive foreground service", e)
            stopSelfCleanly()
            return START_NOT_STICKY
        }

        registerSystemReceiverIfNeeded()
        registerNetworkCallbackIfNeeded()
        startStateObserver(app)
        startG2DisconnectObserver(app)
        startEarFunDisconnectObserver(app)
        startG2MaintainLoop(app)
        startEarFunMaintainLoop(app)
        startCompanionMaintainLoop(app)
        startEarFunTapObserver(app)
        scheduleNextKeepAliveAlarm()

        when (intent?.action) {
            ACTION_KEEPALIVE_TICK -> {
                // Woken by AlarmManager during Doze: grab CPU lock and force immediate liveness probes
                acquireBriefWakeLock("hermes:bt_tick", 12_000L)
                forceG2TickProbe.set(true)
                forceEarFunTickProbe.set(true)
                g2WakeSignal.trySend(Unit)
                earFunWakeSignal.trySend(Unit)
                companionWakeSignal.trySend(Unit)
            }
            ACTION_RECONNECT_NOW -> {
                acquireBriefWakeLock("hermes:bt_reconnect", 10_000L)
                resetG2Backoff.set(true)
                forceG2DirectConnect.set(true)
                resetEarFunBackoff.set(true)
                resetCompanionBackoff.set(true)
                g2WakeSignal.trySend(Unit)
                earFunWakeSignal.trySend(Unit)
                companionWakeSignal.trySend(Unit)
            }
            else -> {
                // Normal start/sync call: wake loops immediately in case they are sleeping in backoff
                resetG2Backoff.set(true)
                resetEarFunBackoff.set(true)
                resetCompanionBackoff.set(true)
                g2WakeSignal.trySend(Unit)
                earFunWakeSignal.trySend(Unit)
                companionWakeSignal.trySend(Unit)
            }
        }

        return START_STICKY
    }

    private fun registerSystemReceiverIfNeeded() {
        if (receiverRegistered) return
        val filter = IntentFilter().apply {
            addAction(BluetoothDevice.ACTION_ACL_CONNECTED)
            addAction(BluetoothDevice.ACTION_ACL_DISCONNECTED)
            addAction(BluetoothHeadset.ACTION_CONNECTION_STATE_CHANGED)
            addAction(BluetoothA2dp.ACTION_CONNECTION_STATE_CHANGED)
            addAction(BluetoothAdapter.ACTION_STATE_CHANGED)
            addAction(Intent.ACTION_SCREEN_ON)
        }
        runCatching {
            ContextCompat.registerReceiver(
                this,
                systemEventReceiver,
                filter,
                ContextCompat.RECEIVER_EXPORTED,
            )
            receiverRegistered = true
        }.onFailure { err ->
            Log.w(TAG, "Failed to register Bluetooth ACL receiver (${err.javaClass.simpleName})")
        }
    }

    private fun unregisterSystemReceiverIfNeeded() {
        if (!receiverRegistered) return
        receiverRegistered = false
        runCatching { unregisterReceiver(systemEventReceiver) }
    }

    private fun registerNetworkCallbackIfNeeded() {
        if (networkCallbackRegistered) return
        val cm = getSystemService(ConnectivityManager::class.java) ?: return
        runCatching {
            cm.registerDefaultNetworkCallback(networkCallback)
            networkCallbackRegistered = true
        }.onFailure { err ->
            Log.w(TAG, "Failed to register network callback (${err.javaClass.simpleName})")
        }
    }

    private fun unregisterNetworkCallbackIfNeeded() {
        if (!networkCallbackRegistered) return
        networkCallbackRegistered = false
        val cm = getSystemService(ConnectivityManager::class.java) ?: return
        runCatching { cm.unregisterNetworkCallback(networkCallback) }
    }

    private data class ObservedKeepAliveState(
        val g2Connected: Boolean,
        val earFunConnected: Boolean,
        val summary: String?,
    )

    private fun startStateObserver(app: HermesVoiceApplication) {
        if (stateObserverJob?.isActive == true) return
        stateObserverJob = lifecycleScope.launch {
            var wasG2Connected = false
            var wasEarFunConnected = false
            combine(
                app.settingsRepository.settingsFlow,
                app.evenG2BleManager.connectionState,
                app.earFunClip2SppManager.connectionState,
                app.companionNodeClient.connectionState,
            ) { settings, g2State, earFunState, companionState ->
                ObservedKeepAliveState(
                    g2Connected = g2State is EvenG2ConnectionState.Connected,
                    earFunConnected = earFunState is EarFunConnectionState.Connected,
                    summary = buildStatusSummary(settings, g2State, earFunState, companionState),
                )
            }.collect { observed ->
                val isG2Connected = observed.g2Connected
                val isEarFunConnected = observed.earFunConnected
                val summary = observed.summary
                if (isG2Connected && !wasG2Connected) {
                    g2WakeSignal.trySend(Unit)
                }
                if (isG2Connected != wasG2Connected || isEarFunConnected != wasEarFunConnected) {
                    app.companionNodeClient.sendDeviceStateChangedAsync()
                }
                wasG2Connected = isG2Connected
                wasEarFunConnected = isEarFunConnected
                if (summary == null) {
                    stopSelfCleanly()
                    return@collect
                }
                lastNotificationText = summary
                val nm = getSystemService(NotificationManager::class.java)
                nm.notify(NOTIFICATION_ID, buildNotification(summary))
            }
        }
    }

    private fun startG2DisconnectObserver(app: HermesVoiceApplication) {
        if (g2DisconnectObserverJob?.isActive == true) return
        g2DisconnectObserverJob = lifecycleScope.launch {
            app.evenG2BleManager.disconnectEvents.collect {
                acquireBriefWakeLock("hermes:g2_disc", 6_000L)
                resetG2Backoff.set(true)
                g2WakeSignal.trySend(Unit)
            }
        }
    }

    private fun startEarFunDisconnectObserver(app: HermesVoiceApplication) {
        if (earFunDisconnectObserverJob?.isActive == true) return
        earFunDisconnectObserverJob = lifecycleScope.launch {
            app.earFunClip2SppManager.disconnectEvents.collect {
                acquireBriefWakeLock("hermes:earfun_disc", 6_000L)
                resetEarFunBackoff.set(true)
                earFunWakeSignal.trySend(Unit)
            }
        }
    }

    private fun startG2MaintainLoop(app: HermesVoiceApplication) {
        if (g2MaintainJob?.isActive == true) return
        g2MaintainJob = lifecycleScope.launch(Dispatchers.IO) {
            var backoffMs = 4_000L
            var lastPassiveScanNudgeMs = SystemClock.elapsedRealtime()
            while (isActive) {
                ensureKeepAliveAlarmArmed()
                if (resetG2Backoff.getAndSet(false)) {
                    backoffMs = 4_000L
                }
                val forceDirect = forceG2DirectConnect.getAndSet(false)
                val settings = app.settingsRepository.getSettings()
                val wantG2 = settings.evenG2Enabled &&
                    (settings.evenG2KeepAlive || settings.evenG2NotificationsEnabled) &&
                    settings.hasPairedEvenG2 &&
                    app.evenG2BleManager.hasBlePermissions()

                if (!wantG2) {
                    if (!settings.needsBluetoothKeepAliveService && !settings.needsCompanionKeepAlive) {
                        stopSelfCleanly()
                        return@launch
                    }
                    waitWithWakeSignal(g2WakeSignal, 5_000L)
                    continue
                }

                val allReadyOrPassive = app.evenG2BleManager.hasAllTemplesReadyOrPassive(
                    settings.evenG2LeftAddress,
                    settings.evenG2RightAddress,
                )
                val shouldAttemptConnect = !allReadyOrPassive ||
                    (forceDirect && !app.evenG2BleManager.isFullyHealthy(
                        settings.evenG2LeftAddress,
                        settings.evenG2RightAddress,
                    ))

                if (shouldAttemptConnect) {
                    forceG2TickProbe.set(false)
                    val wl = acquireBriefWakeLock("hermes:g2_connect", 45_000L)
                    val connected = try {
                        app.evenG2BleManager.connect(
                            leftAddress = settings.evenG2LeftAddress,
                            rightAddress = settings.evenG2RightAddress,
                            leftName = settings.evenG2LeftName,
                            rightName = settings.evenG2RightName,
                            forceDirect = forceDirect,
                        )
                    } finally {
                        releaseWakeLockQuietly(wl)
                    }
                    if (connected) {
                        backoffMs = 4_000L
                        lastG2KeepAliveElapsedMs = SystemClock.elapsedRealtime()
                        lastPassiveScanNudgeMs = lastG2KeepAliveElapsedMs
                    } else {
                        val armedPassive = app.evenG2BleManager.hasAllTemplesReadyOrPassive(
                            settings.evenG2LeftAddress,
                            settings.evenG2RightAddress,
                        )
                        if (armedPassive) {
                            // Passive autoConnect=true is armed in Android's BLE hardware accept-list;
                            // sleep quietly without churning GATT slots until glasses wake up or 60s scan nudge.
                            backoffMs = 4_000L
                            lastPassiveScanNudgeMs = SystemClock.elapsedRealtime()
                            waitWithWakeSignal(g2WakeSignal, 12_000L)
                        } else {
                            waitWithWakeSignal(g2WakeSignal, backoffMs)
                            backoffMs = (backoffMs * 2).coerceAtMost(30_000L)
                        }
                        continue
                    }
                }

                // Unbonded BLE peripherals (like Even G2) can occasionally stall in passive autoConnect
                // if Android flushes the address-type cache. Every 60s, run a brief hardware-filtered
                // scan WITHOUT tearing down the passive GATT unless a lens is actually spotted advertising.
                if (app.evenG2BleManager.hasAnyPassiveTemple()) {
                    val nowNudge = SystemClock.elapsedRealtime()
                    if (nowNudge - lastPassiveScanNudgeMs >= G2_PASSIVE_SCAN_NUDGE_INTERVAL_MS) {
                        lastPassiveScanNudgeMs = nowNudge
                        val wl = acquireBriefWakeLock("hermes:g2_passive_scan", 20_000L)
                        val promoted = try {
                            app.evenG2BleManager.probePassiveTemplesWithScan(
                                leftAddress = settings.evenG2LeftAddress,
                                rightAddress = settings.evenG2RightAddress,
                                leftName = settings.evenG2LeftName,
                                rightName = settings.evenG2RightName,
                            )
                        } finally {
                            releaseWakeLockQuietly(wl)
                        }
                        if (promoted) {
                            backoffMs = 4_000L
                            lastG2KeepAliveElapsedMs = SystemClock.elapsedRealtime()
                        }
                    }
                }

                if (!app.evenG2BleManager.isReady) {
                    // Waiting in persistent passive autoConnect mode; avoid churn during Doze
                    forceG2TickProbe.set(false)
                    waitWithWakeSignal(g2WakeSignal, 12_000L)
                    continue
                }

                val forcedByTick = forceG2TickProbe.getAndSet(false)
                val now = SystemClock.elapsedRealtime()
                val elapsed = now - lastG2KeepAliveElapsedMs
                val shouldKeepAlive = elapsed >= EvenG2Protocol.BLE_KEEPALIVE_INTERVAL_MS ||
                    (forcedByTick && elapsed >= G2_TICK_MIN_PROBE_AGE_MS)
                if (shouldKeepAlive) {
                    val wl = acquireBriefWakeLock("hermes:g2_keepalive", 12_000L)
                    val ok = try {
                        app.evenG2BleManager.sendBleKeepAliveRound()
                    } finally {
                        releaseWakeLockQuietly(wl)
                    }
                    if (ok) {
                        lastG2KeepAliveElapsedMs = SystemClock.elapsedRealtime()
                    } else {
                        // Immediately retry missing/dropped lens on next iteration
                        backoffMs = 4_000L
                        continue
                    }
                }

                val remaining = (EvenG2Protocol.BLE_KEEPALIVE_INTERVAL_MS -
                    (SystemClock.elapsedRealtime() - lastG2KeepAliveElapsedMs)).coerceIn(2_000L, 10_000L)
                waitWithWakeSignal(g2WakeSignal, remaining)
            }
        }
    }

    private fun startEarFunMaintainLoop(app: HermesVoiceApplication) {
        if (earFunMaintainJob?.isActive == true) return
        earFunMaintainJob = lifecycleScope.launch(Dispatchers.IO) {
            var backoffMs = 4_000L
            while (isActive) {
                ensureKeepAliveAlarmArmed()
                if (resetEarFunBackoff.getAndSet(false)) {
                    backoffMs = 4_000L
                }
                val settings = app.settingsRepository.getSettings()
                val wantEarFun = settings.earFunEnabled &&
                    settings.hasPairedEarFun &&
                    app.earFunClip2SppManager.hasBluetoothConnectPermission()

                if (!wantEarFun) {
                    if (app.earFunClip2SppManager.isConnected) {
                        app.earFunClip2SppManager.disconnect(restoreButtonConfig = true)
                    }
                    if (!settings.needsBluetoothKeepAliveService && !settings.needsCompanionKeepAlive) {
                        stopSelfCleanly()
                        return@launch
                    }
                    waitWithWakeSignal(earFunWakeSignal, 5_000L)
                    continue
                }

                val disableLeft = settings.isEarFunSideActive(EarFunTapSide.LEFT)
                val disableRight = settings.isEarFunSideActive(EarFunTapSide.RIGHT)

                if (!app.earFunClip2SppManager.isConnected) {
                    forceEarFunTickProbe.set(false)
                    val wl = acquireBriefWakeLock("hermes:earfun_connect", 25_000L)
                    val ok = try {
                        app.earFunClip2SppManager.connect(
                            address = settings.earFunDeviceAddress,
                            disableSingleTapMusic = settings.earFunDisableSingleTapMusic,
                            disableLeftTap = disableLeft,
                            disableRightTap = disableRight,
                        )
                    } finally {
                        releaseWakeLockQuietly(wl)
                    }
                    if (ok) {
                        backoffMs = 4_000L
                        lastEarFunProbeElapsedMs = SystemClock.elapsedRealtime()
                    } else {
                        waitWithWakeSignal(earFunWakeSignal, backoffMs)
                        backoffMs = (backoffMs * 2).coerceAtMost(30_000L)
                        continue
                    }
                } else {
                    app.earFunClip2SppManager.updateSingleTapMusicConfig(
                        disableSingleTapMusic = settings.earFunDisableSingleTapMusic,
                        disableLeftTap = disableLeft,
                        disableRightTap = disableRight,
                    )

                    val forcedByTick = forceEarFunTickProbe.getAndSet(false)
                    val now = SystemClock.elapsedRealtime()
                    val elapsed = now - lastEarFunProbeElapsedMs
                    val shouldProbe = elapsed >= EARFUN_PROBE_INTERVAL_MS ||
                        (forcedByTick && elapsed >= EARFUN_TICK_MIN_PROBE_AGE_MS)
                    if (shouldProbe) {
                        val wl = acquireBriefWakeLock("hermes:earfun_probe", 12_000L)
                        val alive = try {
                            app.earFunClip2SppManager.probeHealthAndRefreshTapNotify()
                        } finally {
                            releaseWakeLockQuietly(wl)
                        }
                        lastEarFunProbeElapsedMs = SystemClock.elapsedRealtime()
                        if (!alive) {
                            backoffMs = 4_000L
                            continue
                        }
                    }
                }

                waitWithWakeSignal(earFunWakeSignal, 10_000L)
            }
        }
    }

    private fun startCompanionMaintainLoop(app: HermesVoiceApplication) {
        if (companionMaintainJob?.isActive == true) return
        companionMaintainJob = lifecycleScope.launch(Dispatchers.IO) {
            var backoffMs = 4_000L
            while (isActive) {
                ensureKeepAliveAlarmArmed()
                if (resetCompanionBackoff.getAndSet(false)) {
                    backoffMs = 4_000L
                }
                val settings = app.settingsRepository.getSettings()
                val wantCompanion = settings.needsCompanionKeepAlive

                if (!wantCompanion) {
                    if (app.companionNodeClient.isConnected ||
                        app.companionNodeClient.connectionState.value != CompanionConnectionState.Disconnected
                    ) {
                        app.companionNodeClient.disconnect()
                    }
                    if (!settings.needsBluetoothKeepAliveService) {
                        stopSelfCleanly()
                        return@launch
                    }
                    waitWithWakeSignal(companionWakeSignal, 6_000L)
                    continue
                }

                if (!app.companionNodeClient.isConnected) {
                    val wl = acquireBriefWakeLock("hermes:bridge_connect", 15_000L)
                    val ok = try {
                        app.companionNodeClient.connectIfConfigured()
                    } finally {
                        releaseWakeLockQuietly(wl)
                    }
                    if (ok) {
                        backoffMs = 4_000L
                    } else {
                        waitWithWakeSignal(companionWakeSignal, backoffMs)
                        backoffMs = (backoffMs * 2).coerceAtMost(60_000L)
                        continue
                    }
                }

                waitWithWakeSignal(companionWakeSignal, 15_000L)
            }
        }
    }

    private fun startEarFunTapObserver(app: HermesVoiceApplication) {
        if (tapObserverJob?.isActive == true) return
        tapObserverJob = lifecycleScope.launch {
            app.earFunClip2SppManager.tapEvents.collect { side ->
                val settings = app.settingsRepository.getSettings()
                if (!settings.earFunEnabled) return@collect

                acquireBriefWakeLock("hermes:earfun_tap", 5_000L)

                // 1. If a proactive notification or Bot Chat replay is speaking, 1-tap stops it immediately
                if (app.hermesNotificationDispatcher.isPlayingProactive.value) {
                    Log.i(TAG, "EarFun tap during proactive playback -> stopActivePlayback")
                    app.hermesNotificationDispatcher.stopActivePlayback()
                    return@collect
                }

                // 2. If assistant voice session is active:
                // - Speaking/Thinking/Sending -> cancel & return to listening
                // - Listening/Paused/Error -> end assistant session
                val activeController = AssistantSessionBridge.controller
                if (AssistantSessionBridge.isRunning.value && activeController != null) {
                    activeController.handleEarFunSingleTap()
                    return@collect
                }

                // 3. Dedicated "Replay Latest Bot Chat" action (e.g. EarFun Left 1-tap)
                if (settings.earFunTapActionFor(side) == EarFunTapAction.REPLAY_LATEST_BOT_CHAT) {
                    Log.i(TAG, "EarFun ${side.name} -> replaying latest Bot Chat history")
                    val subProfile = settings.companionSubscribedProfile.takeIf { it.isNotBlank() }
                    app.hermesNotificationDispatcher.replayLatestHistory(
                        profileFilter = subProfile,
                        fetchFallback = { app.companionNodeClient.fetchLatestHistoryFromBridge(subProfile) },
                    )
                    return@collect
                }

                // 4. Reply Window: right after a proactive notification, 1-tap replies directly to that Bot Chat
                val replyCtx = app.hermesNotificationDispatcher.consumeReplyWindowIfActive()
                if (replyCtx != null) {
                    Log.i(TAG, "EarFun ${side.name} within reply window -> replying to profile='${replyCtx.profileLabel}'")
                    val replyIntent = Intent(this@EvenG2KeepAliveService, AssistantActivity::class.java).apply {
                        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
                        putExtra(AssistantActivity.EXTRA_TRIGGER_SLOT, AgentTriggerSlot.fromEarFunSide(side).name)
                        putExtra(AssistantActivity.EXTRA_PROFILE_OVERRIDE, replyCtx.profile)
                    }
                    runCatching {
                        startActivity(replyIntent)
                    }.onFailure { err ->
                        Log.w(TAG, "Failed to launch reply AssistantActivity (${err.javaClass.simpleName})")
                    }
                    return@collect
                }

                // 5. Idle: launch the full preset mapped to this ear's single-tap
                val tapPreset = settings.resolveEarFunTapPreset(side) ?: return@collect
                val slot = AgentTriggerSlot.fromEarFunSide(side)

                Log.i(
                    TAG,
                    "EarFun ${slot.name} -> launching profile='${tapPreset.profileName.ifBlank { "main" }}'",
                )

                val launchIntent = Intent(this@EvenG2KeepAliveService, AssistantActivity::class.java).apply {
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
                    putExtra(AssistantActivity.EXTRA_TRIGGER_SLOT, slot.name)
                }
                runCatching {
                    startActivity(launchIntent)
                }.onFailure { err ->
                    Log.w(TAG, "Failed to launch AssistantActivity from EarFun tap (${err.javaClass.simpleName})")
                }
            }
        }
    }

    private suspend fun waitWithWakeSignal(signal: Channel<Unit>, timeoutMs: Long) {
        withTimeoutOrNull(timeoutMs) {
            signal.receive()
        }
    }

    private fun ensureKeepAliveAlarmArmed() {
        val now = SystemClock.elapsedRealtime()
        if (nextAlarmElapsedMs == 0L || now > nextAlarmElapsedMs + 15_000L) {
            scheduleNextKeepAliveAlarm()
        }
    }

    private fun scheduleNextKeepAliveAlarm() {
        val am = getSystemService(AlarmManager::class.java) ?: return
        val triggerAt = SystemClock.elapsedRealtime() + KEEPALIVE_ALARM_INTERVAL_MS
        val pi = buildTickPendingIntent()
        val canExact = Build.VERSION.SDK_INT < Build.VERSION_CODES.S || am.canScheduleExactAlarms()
        runCatching {
            if (canExact) {
                am.setExactAndAllowWhileIdle(
                    AlarmManager.ELAPSED_REALTIME_WAKEUP,
                    triggerAt,
                    pi,
                )
            } else {
                am.setAndAllowWhileIdle(
                    AlarmManager.ELAPSED_REALTIME_WAKEUP,
                    triggerAt,
                    pi,
                )
            }
            nextAlarmElapsedMs = triggerAt
        }.onFailure { err ->
            Log.w(TAG, "Failed to schedule keep-alive alarm (${err.javaClass.simpleName})")
        }
    }

    private fun cancelKeepAliveAlarm() {
        nextAlarmElapsedMs = 0L
        val am = getSystemService(AlarmManager::class.java) ?: return
        runCatching { am.cancel(buildTickPendingIntent()) }
    }

    private fun buildTickPendingIntent(): PendingIntent {
        val tickIntent = Intent(this, EvenG2KeepAliveService::class.java).setAction(ACTION_KEEPALIVE_TICK)
        return PendingIntent.getForegroundService(
            this,
            12,
            tickIntent,
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
    }

    private fun acquireBriefWakeLock(tag: String, timeoutMs: Long): PowerManager.WakeLock? {
        val pm = getSystemService(PowerManager::class.java) ?: return null
        return runCatching {
            pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, tag).apply {
                setReferenceCounted(false)
                acquire(timeoutMs)
            }
        }.getOrNull()
    }

    private fun releaseWakeLockQuietly(wl: PowerManager.WakeLock?) {
        if (wl != null && wl.isHeld) {
            runCatching { wl.release() }
        }
    }

    private fun getParcelableDevice(intent: Intent): BluetoothDevice? {
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            intent.getParcelableExtra(BluetoothDevice.EXTRA_DEVICE, BluetoothDevice::class.java)
        } else {
            @Suppress("DEPRECATION")
            intent.getParcelableExtra(BluetoothDevice.EXTRA_DEVICE)
        }
    }

    private fun stopSelfCleanly() {
        cancelKeepAliveAlarm()
        unregisterSystemReceiverIfNeeded()
        unregisterNetworkCallbackIfNeeded()
        g2MaintainJob?.cancel()
        g2MaintainJob = null
        g2DisconnectObserverJob?.cancel()
        g2DisconnectObserverJob = null
        earFunMaintainJob?.cancel()
        earFunMaintainJob = null
        earFunDisconnectObserverJob?.cancel()
        earFunDisconnectObserverJob = null
        companionMaintainJob?.cancel()
        companionMaintainJob = null
        tapObserverJob?.cancel()
        tapObserverJob = null
        stateObserverJob?.cancel()
        stateObserverJob = null
        stopForeground(STOP_FOREGROUND_REMOVE)
        stopSelf()
    }

    override fun onDestroy() {
        cancelKeepAliveAlarm()
        unregisterSystemReceiverIfNeeded()
        unregisterNetworkCallbackIfNeeded()
        g2MaintainJob?.cancel()
        g2DisconnectObserverJob?.cancel()
        earFunMaintainJob?.cancel()
        earFunDisconnectObserverJob?.cancel()
        companionMaintainJob?.cancel()
        tapObserverJob?.cancel()
        stateObserverJob?.cancel()
        super.onDestroy()
    }

    override fun onBind(intent: Intent): IBinder? {
        super.onBind(intent)
        return null
    }

    private fun buildStatusSummary(
        settings: AppSettings,
        g2State: EvenG2ConnectionState,
        earFunState: EarFunConnectionState,
        companionState: CompanionConnectionState,
    ): String? {
        val parts = mutableListOf<String>()
        if (settings.evenG2Enabled && (settings.evenG2KeepAlive || settings.evenG2NotificationsEnabled) && settings.hasPairedEvenG2) {
            parts.add(
                when (g2State) {
                    is EvenG2ConnectionState.Connected -> {
                        val sides = buildList {
                            if (g2State.leftConnected) add("L")
                            if (g2State.rightConnected) add("R")
                        }.joinToString("+")
                        "G2: 接続済($sides)"
                    }
                    EvenG2ConnectionState.Connecting -> "G2: 接続中…"
                    EvenG2ConnectionState.Authenticating -> "G2: 認証中…"
                    is EvenG2ConnectionState.Error,
                    EvenG2ConnectionState.Disconnected -> "G2: 待機中"
                },
            )
        }
        if (settings.earFunEnabled && settings.hasPairedEarFun) {
            parts.add(
                when (earFunState) {
                    is EarFunConnectionState.Connected -> "Clip 2: タップ監視中"
                    EarFunConnectionState.Connecting -> "Clip 2: 接続中…"
                    is EarFunConnectionState.Error,
                    EarFunConnectionState.Disconnected -> "Clip 2: 待機中"
                },
            )
        }
        if (settings.needsCompanionKeepAlive) {
            parts.add(
                when (companionState) {
                    is CompanionConnectionState.Connected -> "Bridge: 接続済(${companionState.registeredToolCount}ツール)"
                    CompanionConnectionState.Connecting -> "Bridge: 接続中…"
                    is CompanionConnectionState.Error -> "Bridge: 再接続待ち"
                    CompanionConnectionState.Disconnected -> "Bridge: 待機中"
                },
            )
        }
        return if (parts.isEmpty()) null else parts.joinToString(" / ")
    }

    private fun ensureNotificationChannel() {
        val nm = getSystemService(NotificationManager::class.java)
        val channel = NotificationChannel(
            CHANNEL_ID,
            "Bluetooth 常駐接続",
            NotificationManager.IMPORTANCE_LOW,
        ).apply {
            description = "Even G2 や EarFun Clip 2 との常駐接続を維持します"
            setShowBadge(false)
            setSound(null, null)
            enableVibration(false)
        }
        nm.createNotificationChannel(channel)
    }

    private fun buildNotification(statusText: String): Notification {
        val openSettingsIntent = PendingIntent.getActivity(
            this,
            10,
            Intent(this, MainActivity::class.java),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
        val stopIntent = PendingIntent.getService(
            this,
            11,
            Intent(this, EvenG2KeepAliveService::class.java).setAction(ACTION_STOP),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
        return NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_mic_notification)
            .setContentTitle("Karakuri Bluetooth 連携")
            .setContentText(statusText)
            .setOngoing(true)
            .setSilent(true)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .setContentIntent(openSettingsIntent)
            .addAction(0, "切断", stopIntent)
            .build()
    }

    companion object {
        private const val TAG = "EvenG2KeepAliveService"
        private const val CHANNEL_ID = "hermes_even_g2_keepalive_v2"
        private const val NOTIFICATION_ID = 2002
        private const val ACTION_STOP = "app.hermes.voiceassistant.ACTION_STOP_G2_KEEPALIVE"
        private const val ACTION_KEEPALIVE_TICK = "app.hermes.voiceassistant.ACTION_BT_KEEPALIVE_TICK"
        private const val ACTION_RECONNECT_NOW = "app.hermes.voiceassistant.ACTION_BT_RECONNECT_NOW"
        private const val KEEPALIVE_ALARM_INTERVAL_MS = 12_000L
        private const val G2_TICK_MIN_PROBE_AGE_MS = 5_000L
        private const val G2_PASSIVE_SCAN_NUDGE_INTERVAL_MS = 60_000L
        private const val EARFUN_PROBE_INTERVAL_MS = 40_000L
        private const val EARFUN_TICK_MIN_PROBE_AGE_MS = 25_000L

        fun start(context: Context) {
            runCatching {
                context.startForegroundService(Intent(context, EvenG2KeepAliveService::class.java))
            }.onFailure { err ->
                Log.w(TAG, "Unable to start EvenG2KeepAliveService", err)
            }
        }

        fun requestReconnect(context: Context) {
            runCatching {
                context.startForegroundService(
                    Intent(context, EvenG2KeepAliveService::class.java).setAction(ACTION_RECONNECT_NOW),
                )
            }.onFailure { err ->
                Log.w(TAG, "Unable to trigger EvenG2KeepAliveService reconnect", err)
            }
        }

        fun stop(context: Context) {
            runCatching {
                context.stopService(Intent(context, EvenG2KeepAliveService::class.java))
            }
        }

        fun syncWithSettings(context: Context, settings: AppSettings, hasAnyBtPermission: Boolean) {
            if ((settings.needsBluetoothKeepAliveService && hasAnyBtPermission) || settings.needsCompanionKeepAlive) {
                start(context)
            } else {
                stop(context)
            }
        }
    }
}
