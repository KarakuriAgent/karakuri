package app.hermes.voiceassistant.eveng2

import android.Manifest
import android.annotation.SuppressLint
import android.bluetooth.BluetoothAdapter
import android.bluetooth.BluetoothDevice
import android.bluetooth.BluetoothGatt
import android.bluetooth.BluetoothGattCallback
import android.bluetooth.BluetoothGattCharacteristic
import android.bluetooth.BluetoothGattDescriptor
import android.bluetooth.BluetoothManager
import android.bluetooth.BluetoothProfile
import android.bluetooth.le.ScanCallback
import android.bluetooth.le.ScanFilter
import android.bluetooth.le.ScanResult
import android.bluetooth.le.ScanSettings
import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import android.os.ParcelUuid
import android.os.PowerManager
import android.os.SystemClock
import android.util.Log
import androidx.core.content.ContextCompat
import java.util.Locale
import java.util.concurrent.atomic.AtomicLong
import java.util.concurrent.atomic.AtomicReference
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.channels.BufferOverflow
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withTimeoutOrNull

data class ScannedEvenG2Pair(
    val channelId: String,
    val leftName: String = "",
    val leftAddress: String = "",
    val rightName: String = "",
    val rightAddress: String = "",
    val fromSystemList: Boolean = false,
) {
    val displayTitle: String
        get() = buildString {
            append("Even G2 #$channelId")
            if (fromSystemList) append(" (ペアリング済)")
        }

    val summary: String
        get() = buildList {
            if (leftAddress.isNotBlank()) add("L: $leftName")
            if (rightAddress.isNotBlank()) add("R: $rightName")
        }.joinToString(" / ")
}

sealed interface EvenG2ConnectionState {
    data object Disconnected : EvenG2ConnectionState
    data object Connecting : EvenG2ConnectionState
    data object Authenticating : EvenG2ConnectionState
    data class Connected(val leftConnected: Boolean, val rightConnected: Boolean) : EvenG2ConnectionState
    data class Error(val message: String) : EvenG2ConnectionState
}

/**
 * Direct BLE manager for Even Realities G2 smart glasses using live-confirmed EvenHub (SID 0xE0):
 * - Auth both lenses (L + R), then send EvenHub commands to the Right lens (fallback Left).
 * - Creates a full-screen EvenHub text container on assistant start and updates it in ~50ms via
 *   cmd 5 (TextUpgrade) synchronized with each TTS sentence.
 * - Runs a 3.5s EvenHub heartbeat only while the assistant session is active; stopping the
 *   heartbeat + clearing text dismisses the EvenHub UI cleanly back to idle when the session ends.
 */
class EvenG2BleManager(private val context: Context) {

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val sendMutex = Mutex()
    private val lifecycleMutex = Mutex()
    private val connectionGeneration = AtomicLong(0L)

    private val _connectionState = MutableStateFlow<EvenG2ConnectionState>(EvenG2ConnectionState.Disconnected)
    val connectionState: StateFlow<EvenG2ConnectionState> = _connectionState.asStateFlow()

    private val _disconnectEvents = MutableSharedFlow<Unit>(extraBufferCapacity = 4)
    val disconnectEvents: SharedFlow<Unit> = _disconnectEvents.asSharedFlow()

    private val _audioPackets = MutableSharedFlow<ByteArray>(
        extraBufferCapacity = 128,
        onBufferOverflow = BufferOverflow.DROP_OLDEST,
    )
    val audioPackets: SharedFlow<ByteArray> = _audioPackets.asSharedFlow()

    private val _isScanning = MutableStateFlow(false)
    val isScanning: StateFlow<Boolean> = _isScanning.asStateFlow()

    private val _scannedPairs = MutableStateFlow<List<ScannedEvenG2Pair>>(emptyList())
    val scannedPairs: StateFlow<List<ScannedEvenG2Pair>> = _scannedPairs.asStateFlow()

    private var scanCallback: ScanCallback? = null
    private var scanTimeoutJob: Job? = null
    private val discoveredMap = LinkedHashMap<String, ScannedEvenG2Pair>()

    private var leftTemple: TempleConnection? = null
    private var rightTemple: TempleConnection? = null

    @Volatile
    private var expectedLeftAddress: String = ""

    @Volatile
    private var expectedRightAddress: String = ""

    @Volatile
    private var expectedLeftName: String = ""

    @Volatile
    private var expectedRightName: String = ""

    private var seqCounter = 0x10
    private var magicCounter = 0x20

    private enum class DisplayOwner {
        NONE,
        VOICE_ASSISTANT,
        NOTIFICATION,
        PREVIEW,
    }

    @Volatile
    private var evenHubSessionActive = false

    @Volatile
    private var evenHubStoppedAtMs = 0L

    @Volatile
    private var displayOwner: DisplayOwner = DisplayOwner.NONE

    @Volatile
    private var micEnabledOnGlasses: Boolean = false

    @Volatile
    private var displayLayout: EvenG2DisplayLayout = EvenG2DisplayLayout.DEFAULT

    @Volatile
    private var hardwareDisplayConfig: EvenG2HardwareDisplayConfig = EvenG2HardwareDisplayConfig.DEFAULT

    @Volatile
    private var activePageLayout: EvenG2DisplayLayout? = null

    @Volatile
    private var activePageHasBorder: Boolean = false

    fun updateDisplayConfig(
        layout: EvenG2DisplayLayout,
        hardwareConfig: EvenG2HardwareDisplayConfig,
    ) {
        displayLayout = layout.normalized()
        hardwareDisplayConfig = hardwareConfig.normalized()
    }

    private data class HudUpdate(
        val text: String,
        val header: String?,
        val followTail: Boolean,
    )

    private data class PendingNotification(
        val appLabel: String,
        val body: String,
        val durationSeconds: Int,
    )

    private var heartbeatJob: Job? = null
    private var notificationDismissJob: Job? = null
    private var notificationWakeLock: PowerManager.WakeLock? = null
    private val pendingNotificationsLock = Any()
    private val pendingNotifications = ArrayDeque<PendingNotification>()
    private val liveUpdateChannel = Channel<HudUpdate>(Channel.CONFLATED)
    private var liveUpdateWorker: Job? = null

    val isReady: Boolean
        get() {
            if (_connectionState.value !is EvenG2ConnectionState.Connected) return false
            val rightOk = rightTemple?.isReady == true
            val leftOk = leftTemple?.isReady == true
            return if (expectedRightAddress.isNotBlank()) rightOk else (rightOk || leftOk)
        }

    /**
     * True when Even G2 is ready for EvenHub commands AND at least one connected temple
     * (normally the Left lens) has subscribed to the `0x6402` LC3 microphone notify stream.
     */
    val hasAudioStreamCapability: Boolean
        get() = isReady && (leftTemple?.hasAudioNotify == true || rightTemple?.hasAudioNotify == true)

    /**
     * Verifies local GATT callback readiness for all configured temples.
     */
    fun isFullyHealthy(leftAddress: String, rightAddress: String): Boolean {
        if (!isReady) return false
        if (!hasBlePermissions()) return false

        if (rightAddress.isNotBlank()) {
            val r = rightTemple ?: return false
            if (!r.isReady) return false
        }
        if (leftAddress.isNotBlank()) {
            val l = leftTemple ?: return false
            if (!l.isReady) return false
        }
        return true
    }

    /**
     * Returns true when every configured lens is either ready OR already registered in
     * Android's persistent passive `autoConnect = true` hardware whitelist.
     */
    fun hasAllTemplesReadyOrPassive(leftAddress: String, rightAddress: String): Boolean {
        if (!hasBlePermissions()) return false
        if (rightAddress.isNotBlank()) {
            val r = rightTemple ?: return false
            if (!r.isReady && !r.isPassiveWaiting) return false
        }
        if (leftAddress.isNotBlank()) {
            val l = leftTemple ?: return false
            if (!l.isReady && !l.isPassiveWaiting) return false
        }
        return true
    }

    fun hasAnyPassiveTemple(): Boolean {
        return rightTemple?.isPassiveWaiting == true || leftTemple?.isPassiveWaiting == true
    }

    /**
     * Non-disruptive scan probe for unbonded passive-waiting temples (Even G2 does not use OS
     * BLE bonding, so Android's `autoConnect = true` can stall if the controller address cache
     * expires). Runs a brief hardware-filtered scan WITHOUT closing any passive GATT; only
     * upgrades to a direct 1M-PHY connect if the glasses are actually seen advertising.
     */
    @SuppressLint("MissingPermission")
    suspend fun probePassiveTemplesWithScan(
        leftAddress: String,
        rightAddress: String,
        leftName: String = "",
        rightName: String = "",
    ): Boolean {
        if (!hasBlePermissions()) return false
        val adapter = bluetoothAdapter ?: return false
        if (!adapter.isEnabled) return false

        val rightPassive = rightAddress.isNotBlank() && rightTemple?.isPassiveWaiting == true && rightTemple?.isReady != true
        val leftPassive = leftAddress.isNotBlank() && leftTemple?.isPassiveWaiting == true && leftTemple?.isReady != true
        if (!rightPassive && !leftPassive) return false

        val seenRight = if (rightPassive) {
            scanForFreshDevice(adapter, rightAddress, rightName.ifBlank { expectedRightName }, timeoutMs = 3_500L) != null
        } else {
            false
        }
        val seenLeft = if (!seenRight && leftPassive) {
            scanForFreshDevice(adapter, leftAddress, leftName.ifBlank { expectedLeftName }, timeoutMs = 3_500L) != null
        } else {
            false
        }
        if (!seenRight && !seenLeft) return false

        Log.i(TAG, "G2 passive scan probe spotted advertising lens (R=$seenRight, L=$seenLeft); promoting to direct connect")
        return connect(
            leftAddress = leftAddress,
            rightAddress = rightAddress,
            leftName = leftName,
            rightName = rightName,
            forceDirect = true,
        )
    }

    fun onAclDisconnected(address: String) {
        if (address.isBlank()) return
        val matchesLeft = expectedLeftAddress.equals(address, ignoreCase = true)
        val matchesRight = expectedRightAddress.equals(address, ignoreCase = true)
        if (!matchesLeft && !matchesRight) return
        scope.launch {
            handleAclDisconnected(address)
        }
    }

    /**
     * Synchronized ACL disconnect handler: tears down ONLY the affected lens under [lifecycleMutex]
     * so a transient drop on one lens never destroys the other healthy lens.
     */
    suspend fun handleAclDisconnected(address: String): Boolean {
        if (address.isBlank()) return false
        val matchesLeft = expectedLeftAddress.equals(address, ignoreCase = true)
        val matchesRight = expectedRightAddress.equals(address, ignoreCase = true)
        if (!matchesLeft && !matchesRight) return false
        Log.i(TAG, "ACL disconnected for Even G2 (${if (matchesRight) "R" else "L"})")
        var toreDown = false
        lifecycleMutex.withLock {
            if (matchesLeft && leftTemple != null && leftTemple?.isPassiveWaiting != true) {
                leftTemple?.closeImmediately()
                leftTemple = null
                toreDown = true
            }
            if (matchesRight && rightTemple != null && rightTemple?.isPassiveWaiting != true) {
                releaseNotificationWakeLock()
                stopEvenHubHeartbeat()
                evenHubSessionActive = false
                evenHubStoppedAtMs = 0L
                displayOwner = DisplayOwner.NONE
                rightTemple?.closeImmediately()
                rightTemple = null
                toreDown = true
            }
            if (toreDown) {
                refreshConnectionStateLocked()
            }
        }
        return toreDown
    }

    private val bluetoothManager: BluetoothManager?
        get() = context.getSystemService(Context.BLUETOOTH_SERVICE) as? BluetoothManager

    private val bluetoothAdapter: BluetoothAdapter?
        get() = bluetoothManager?.adapter

    fun hasBlePermissions(): Boolean {
        val connectOk = ContextCompat.checkSelfPermission(
            context,
            Manifest.permission.BLUETOOTH_CONNECT,
        ) == PackageManager.PERMISSION_GRANTED
        val scanOk = ContextCompat.checkSelfPermission(
            context,
            Manifest.permission.BLUETOOTH_SCAN,
        ) == PackageManager.PERMISSION_GRANTED
        return connectOk && scanOk
    }

    @SuppressLint("MissingPermission")
    fun startScan(durationMs: Long = 15_000L) {
        if (!hasBlePermissions()) {
            _connectionState.value = EvenG2ConnectionState.Error("Bluetooth権限がありません")
            return
        }
        val adapter = bluetoothAdapter
        if (adapter == null || !adapter.isEnabled) {
            _connectionState.value = EvenG2ConnectionState.Error("Bluetoothが無効です")
            return
        }
        stopScan()
        discoveredMap.clear()
        _scannedPairs.value = emptyList()

        populateSystemKnownG2Devices(adapter)

        val scanner = adapter.bluetoothLeScanner ?: return
        val callback = object : ScanCallback() {
            override fun onScanResult(callbackType: Int, result: ScanResult) {
                val device = result.device ?: return
                val name = result.scanRecord?.deviceName ?: device.name ?: return
                recordDiscoveredDevice(name, device.address, fromSystem = false)
            }

            override fun onBatchScanResults(results: MutableList<ScanResult>) {
                for (result in results) {
                    val device = result.device ?: continue
                    val name = result.scanRecord?.deviceName ?: device.name ?: continue
                    recordDiscoveredDevice(name, device.address, fromSystem = false)
                }
            }

            override fun onScanFailed(errorCode: Int) {
                Log.w(TAG, "BLE scan failed: code=$errorCode")
                _isScanning.value = false
            }
        }
        scanCallback = callback
        _isScanning.value = true

        val settings = ScanSettings.Builder()
            .setScanMode(ScanSettings.SCAN_MODE_LOW_LATENCY)
            .build()
        runCatching {
            scanner.startScan(null, settings, callback)
        }.onFailure { err ->
            Log.w(TAG, "startScan error", err)
            _isScanning.value = false
        }

        scanTimeoutJob = scope.launch {
            delay(durationMs)
            stopScan()
        }
    }

    @SuppressLint("MissingPermission")
    private fun populateSystemKnownG2Devices(adapter: BluetoothAdapter) {
        val candidates = LinkedHashMap<String, String>()
        runCatching {
            adapter.bondedDevices?.forEach { dev ->
                val name = dev.name
                if (!name.isNullOrBlank()) candidates[dev.address] = name
            }
        }
        runCatching {
            bluetoothManager?.getConnectedDevices(BluetoothProfile.GATT)?.forEach { dev ->
                val name = dev.name
                if (!name.isNullOrBlank()) candidates[dev.address] = name
            }
        }
        for ((address, name) in candidates) {
            recordDiscoveredDevice(name, address, fromSystem = true)
        }
    }

    @Synchronized
    private fun recordDiscoveredDevice(name: String, address: String, fromSystem: Boolean) {
        val (channel, side) = parseG2DeviceName(name) ?: return
        val existing = discoveredMap[channel] ?: ScannedEvenG2Pair(channelId = channel, fromSystemList = fromSystem)
        val updated = if (side == 'L') {
            existing.copy(
                leftName = name,
                leftAddress = address,
                fromSystemList = existing.fromSystemList && fromSystem,
            )
        } else {
            existing.copy(
                rightName = name,
                rightAddress = address,
                fromSystemList = existing.fromSystemList && fromSystem,
            )
        }
        discoveredMap[channel] = updated
        _scannedPairs.value = discoveredMap.values.toList()
    }

    @SuppressLint("MissingPermission")
    fun stopScan() {
        scanTimeoutJob?.cancel()
        scanTimeoutJob = null
        val cb = scanCallback
        scanCallback = null
        if (cb != null && hasBlePermissions()) {
            runCatching { bluetoothAdapter?.bluetoothLeScanner?.stopScan(cb) }
        }
        _isScanning.value = false
    }

    @SuppressLint("MissingPermission")
    suspend fun connect(
        leftAddress: String,
        rightAddress: String,
        leftName: String = "",
        rightName: String = "",
        forceDirect: Boolean = false,
    ): Boolean = lifecycleMutex.withLock {
        if (!hasBlePermissions()) {
            _connectionState.value = EvenG2ConnectionState.Error("Bluetooth権限がありません")
            return@withLock false
        }
        val adapter = bluetoothAdapter
        if (adapter == null || !adapter.isEnabled) {
            _connectionState.value = EvenG2ConnectionState.Error("Bluetoothがオフです")
            return@withLock false
        }
        val cleanLeft = leftAddress.trim()
        val cleanRight = rightAddress.trim()
        if (cleanLeft.isBlank() && cleanRight.isBlank()) {
            _connectionState.value = EvenG2ConnectionState.Disconnected
            return@withLock false
        }

        val addressesChanged =
            !expectedLeftAddress.equals(cleanLeft, ignoreCase = true) ||
                !expectedRightAddress.equals(cleanRight, ignoreCase = true)
        if (addressesChanged) {
            disconnectLocked()
        }
        expectedLeftAddress = cleanLeft
        expectedRightAddress = cleanRight
        if (leftName.isNotBlank()) expectedLeftName = leftName.trim()
        if (rightName.isNotBlank()) expectedRightName = rightName.trim()

        val rightHealthy = cleanRight.isNotBlank() && rightTemple?.isReady == true
        val leftHealthy = cleanLeft.isNotBlank() && leftTemple?.isReady == true
        val rightAlreadyPassive = !forceDirect && cleanRight.isNotBlank() && rightTemple?.isPassiveWaiting == true
        val leftAlreadyPassive = !forceDirect && cleanLeft.isNotBlank() && leftTemple?.isPassiveWaiting == true

        val needRight = cleanRight.isNotBlank() && !rightHealthy && !rightAlreadyPassive
        val needLeft = cleanLeft.isNotBlank() && !leftHealthy && !leftAlreadyPassive

        if (!needRight && !needLeft) {
            refreshConnectionStateLocked()
            return@withLock (if (cleanRight.isNotBlank()) rightHealthy else (rightHealthy || leftHealthy))
        }

        val myGen = connectionGeneration.incrementAndGet()
        stopScan()

        // Tear down ONLY the side(s) we are actively reconnecting without disrupting a healthy lens
        if (needRight) {
            releaseNotificationWakeLock()
            stopEvenHubHeartbeat()
            evenHubSessionActive = false
            evenHubStoppedAtMs = 0L
            displayOwner = DisplayOwner.NONE
            rightTemple?.closeGracefully()
            rightTemple = null
        }
        if (needLeft) {
            leftTemple?.closeGracefully()
            leftTemple = null
        }

        if (!rightHealthy && !leftHealthy) {
            _connectionState.value = EvenG2ConnectionState.Connecting
        }

        // Connect sequentially (Right first, then Left) on PHY_LE_1M to avoid HCI status=133 collisions
        var rightResult: ConnectAttemptResult? = null
        if (needRight) {
            val rightConn = runCatching {
                TempleConnection(
                    context = context,
                    device = adapter.getRemoteDevice(cleanRight),
                    savedName = expectedRightName,
                    sideLabel = "R",
                )
            }.getOrNull()
            rightTemple = rightConn
            rightResult = rightConn?.connectDirectOrArmPassive(adapter)
            if (rightResult?.success != true && rightConn?.isPassiveWaiting != true) {
                rightConn?.closeGracefully()
                if (rightTemple === rightConn) rightTemple = null
            }
        }

        if (connectionGeneration.get() != myGen) {
            disconnectLocked()
            return@withLock false
        }

        if (needRight && needLeft) {
            delay(250L)
        }

        var leftResult: ConnectAttemptResult? = null
        if (needLeft) {
            val leftConn = runCatching {
                TempleConnection(
                    context = context,
                    device = adapter.getRemoteDevice(cleanLeft),
                    savedName = expectedLeftName,
                    sideLabel = "L",
                )
            }.getOrNull()
            leftTemple = leftConn
            leftResult = leftConn?.connectDirectOrArmPassive(adapter)
            if (leftResult?.success != true && leftConn?.isPassiveWaiting != true) {
                leftConn?.closeGracefully()
                if (leftTemple === leftConn) leftTemple = null
            }
        }

        if (connectionGeneration.get() != myGen) {
            disconnectLocked()
            return@withLock false
        }

        val newRightOk = needRight && rightResult?.success == true
        val newLeftOk = needLeft && leftResult?.success == true
        val anyRightUp = rightHealthy || newRightOk
        val anyLeftUp = leftHealthy || newLeftOk

        if (!anyRightUp && !anyLeftUp) {
            val anyPassive = rightTemple?.isPassiveWaiting == true || leftTemple?.isPassiveWaiting == true
            val detail = buildList {
                leftResult?.reason?.let { add("L:$it") }
                rightResult?.reason?.let { add("R:$it") }
            }.joinToString(" / ")
            if (!anyPassive) {
                disconnectLocked()
                val msg = if (detail.isNotBlank()) "Even G2 接続失敗 ($detail)" else "Even G2 に接続できませんでした"
                _connectionState.value = EvenG2ConnectionState.Error(msg)
            } else {
                // Keep persistent passive autoConnect=true GATT armed in BLE hardware whitelist
                _connectionState.value = EvenG2ConnectionState.Disconnected
            }
            return@withLock false
        }

        // Authenticate ONLY the newly connected temple(s) so an already-authenticated lens is undisturbed
        if (newRightOk || newLeftOk) {
            if (!rightHealthy && !leftHealthy) {
                _connectionState.value = EvenG2ConnectionState.Authenticating
            }
            val authOk = authenticateTemples(
                authLeft = newLeftOk,
                authRight = newRightOk,
            )
            if (connectionGeneration.get() != myGen) {
                disconnectLocked()
                return@withLock false
            }
            if (!authOk) {
                if (newRightOk) {
                    rightTemple?.closeGracefully()
                    rightTemple = null
                }
                if (newLeftOk) {
                    leftTemple?.closeGracefully()
                    leftTemple = null
                }
                val stillUp = (rightTemple?.isReady == true) || (leftTemple?.isReady == true)
                if (!stillUp) {
                    disconnectLocked()
                    _connectionState.value = EvenG2ConnectionState.Error("Even G2 認証に失敗しました")
                    return@withLock false
                }
            } else {
                if (newRightOk) rightTemple?.markLinkActivity()
                if (newLeftOk) leftTemple?.markLinkActivity()
            }
        }

        refreshConnectionStateLocked()
        if (liveUpdateWorker?.isActive != true) {
            startLiveUpdateWorker()
        }
        val finalRightUp = rightTemple?.isReady == true
        val finalLeftUp = leftTemple?.isReady == true
        val commandLensJustAuthenticated = (newRightOk && finalRightUp) ||
            (cleanRight.isBlank() && newLeftOk && finalLeftUp)
        if (commandLensJustAuthenticated) {
            syncHardwareDisplayConfigIfEnabledAsync()
        }
        if (cleanRight.isNotBlank()) finalRightUp else (finalRightUp || finalLeftUp)
    }

    private suspend fun authenticateSingleTemple(temple: TempleConnection, isRight: Boolean): Boolean {
        return sendMutex.withLock {
            runCatching {
                val authPackets = EvenG2Protocol.buildAuthPackets()
                for (pkt in authPackets) {
                    if (!temple.writeNoResponseWithRetry(pkt, allowUnauthenticated = true)) {
                        return@runCatching false
                    }
                    delay(EvenG2Protocol.DELAY_AUTH_PACKET_MS)
                }
                delay(EvenG2Protocol.DELAY_POST_AUTH_MS)
                if (isRight || !evenHubSessionActive) {
                    seqCounter = 0x10
                    magicCounter = 0x20
                    evenHubSessionActive = false
                    evenHubStoppedAtMs = 0L
                }
                true
            }.getOrElse { err ->
                Log.w(TAG, "G2 single-temple auth failed", err)
                false
            }
        }
    }

    private suspend fun authenticateTemples(authLeft: Boolean, authRight: Boolean): Boolean {
        return sendMutex.withLock {
            runCatching {
                val authPackets = EvenG2Protocol.buildAuthPackets()
                for (pkt in authPackets) {
                    if (authRight) {
                        val rOk = rightTemple?.writeNoResponseWithRetry(pkt) == true
                        if (!rOk) return@runCatching false
                    }
                    if (authRight && authLeft) {
                        delay(EvenG2Protocol.DELAY_TEMPLE_MS)
                    }
                    if (authLeft) {
                        val lOk = leftTemple?.writeNoResponseWithRetry(pkt) == true
                        if (!lOk) return@runCatching false
                    }
                    delay(EvenG2Protocol.DELAY_AUTH_PACKET_MS)
                }
                delay(EvenG2Protocol.DELAY_POST_AUTH_MS)
                if (authRight || !evenHubSessionActive) {
                    seqCounter = 0x10
                    magicCounter = 0x20
                    evenHubSessionActive = false
                    evenHubStoppedAtMs = 0L
                }
                true
            }.getOrElse { err ->
                Log.w(TAG, "G2 auth failed", err)
                false
            }
        }
    }

    private fun refreshConnectionStateLocked() {
        val leftUp = leftTemple?.isReady == true
        val rightUp = rightTemple?.isReady == true
        val commandLensLost = expectedRightAddress.isNotBlank() && !rightUp
        if (commandLensLost || (!leftUp && !rightUp)) {
            stopEvenHubHeartbeat()
            evenHubSessionActive = false
            evenHubStoppedAtMs = 0L
            displayOwner = DisplayOwner.NONE
            _connectionState.value = if (leftUp || rightUp) {
                EvenG2ConnectionState.Connected(leftConnected = leftUp, rightConnected = rightUp)
            } else {
                EvenG2ConnectionState.Disconnected
            }
        } else {
            _connectionState.value = EvenG2ConnectionState.Connected(
                leftConnected = leftUp,
                rightConnected = rightUp,
            )
        }
    }

    /**
     * Opens the EvenHub text page for the Voice Assistant (PRELUDE + cmd 0 + heartbeat),
     * respecting the user's configured [displayLayout].
     * Takes priority over any active notification or preview display.
     */
    suspend fun startSessionDisplay(initialText: String, header: String? = "Karakuri") {
        if (!isReady) return
        notificationDismissJob?.cancel()
        notificationDismissJob = null
        val layout = displayLayout
        val formatted = EvenG2TextFormatter.formatHudText(initialText, header, layout = layout)
        sendMutex.withLock {
            runCatching {
                val now = System.currentTimeMillis()
                val reuseExistingPage = evenHubSessionActive ||
                    (evenHubStoppedAtMs > 0L && (now - evenHubStoppedAtMs) < 4_500L)

                if (reuseExistingPage) {
                    val needsRebuild = activePageLayout != layout || activePageHasBorder
                    val frames = if (needsRebuild) {
                        EvenG2Protocol.buildEvenHubRebuildTextPageFrames(
                            seq = nextSeq(),
                            magic = nextMagic(),
                            text = formatted,
                            layout = layout,
                        )
                    } else {
                        EvenG2Protocol.buildEvenHubTextUpgradeFrames(
                            seq = nextSeq(),
                            magic = nextMagic(),
                            text = formatted,
                        )
                    }
                    writeFramesCommandLens(frames)
                } else {
                    val prelude = EvenG2Protocol.buildEvenHubPreludeFrame()
                    writeFramesCommandLens(listOf(prelude))
                    delay(EvenG2Protocol.DELAY_PRELUDE_MS)

                    val createFrames = EvenG2Protocol.buildEvenHubCreateTextPageFrames(
                        seq = nextSeq(),
                        magic = nextMagic(),
                        initialText = formatted,
                        layout = layout,
                    )
                    writeFramesCommandLens(createFrames)
                    delay(120L)
                }
                evenHubSessionActive = true
                evenHubStoppedAtMs = 0L
                activePageLayout = layout
                activePageHasBorder = false
                displayOwner = DisplayOwner.VOICE_ASSISTANT
                startEvenHubHeartbeat()
            }.onFailure { err ->
                Log.w(TAG, "Failed to start Even G2 EvenHub display", err)
            }
        }
    }

    /**
     * Displays a phone notification exclusively on Even G2 for [durationSeconds] seconds,
     * then closes cleanly via EvenHub cmd 9 shutdown.
     * - If the Voice Assistant is currently active ([deferForAssistant] or [displayOwner] == VOICE_ASSISTANT),
     *   queues the notification and shows it automatically as soon as the assistant session ends.
     * - When idle, replaces any currently visible notification and resets its auto-dismiss timer.
     */
    fun showNotificationDisplayAsync(
        appLabel: String,
        body: String,
        durationSeconds: Int,
        deferForAssistant: Boolean = false,
    ) {
        if (!isReady) return
        val item = PendingNotification(
            appLabel = appLabel,
            body = body,
            durationSeconds = durationSeconds.coerceIn(3, 30),
        )
        if (deferForAssistant || displayOwner == DisplayOwner.VOICE_ASSISTANT) {
            enqueuePendingNotification(item)
            return
        }
        scope.launch {
            showNotificationDisplay(item)
        }
    }

    /**
     * Displays a TTS-synchronized sentence during proactive notification playback or Bot Chat replay.
     * Cancels any auto-dismiss timer until [dismissProactiveDisplayAsync] is invoked when playback finishes.
     * Never takes over an active [DisplayOwner.VOICE_ASSISTANT] session.
     */
    fun showProactiveTextAsync(header: String, body: String) {
        if (!isReady) return
        if (displayOwner == DisplayOwner.VOICE_ASSISTANT) return
        scope.launch {
            if (!isReady || displayOwner == DisplayOwner.VOICE_ASSISTANT) return@launch
            notificationDismissJob?.cancel()
            val layout = displayLayout
            val formatted = EvenG2TextFormatter.formatHudText(
                body = body,
                header = header.ifBlank { "Karakuri" },
                followTail = false,
                layout = layout,
            )
            acquireNotificationWakeLock(20_000L)
            sendMutex.withLock {
                if (!isReady || displayOwner == DisplayOwner.VOICE_ASSISTANT) return@withLock
                runCatching {
                    if (evenHubSessionActive) {
                        val needsRebuild = activePageLayout != layout || activePageHasBorder
                        val frames = if (needsRebuild) {
                            EvenG2Protocol.buildEvenHubRebuildTextPageFrames(
                                seq = nextSeq(),
                                magic = nextMagic(),
                                text = formatted,
                                layout = layout,
                            )
                        } else {
                            EvenG2Protocol.buildEvenHubTextUpgradeFrames(
                                seq = nextSeq(),
                                magic = nextMagic(),
                                text = formatted,
                            )
                        }
                        writeFramesCommandLens(frames)
                    } else {
                        val prelude = EvenG2Protocol.buildEvenHubPreludeFrame()
                        writeFramesCommandLens(listOf(prelude))
                        delay(EvenG2Protocol.DELAY_PRELUDE_MS)
                        val createFrames = EvenG2Protocol.buildEvenHubCreateTextPageFrames(
                            seq = nextSeq(),
                            magic = nextMagic(),
                            initialText = formatted,
                            layout = layout,
                        )
                        writeFramesCommandLens(createFrames)
                        delay(120L)
                    }
                    evenHubSessionActive = true
                    evenHubStoppedAtMs = 0L
                    activePageLayout = layout
                    activePageHasBorder = false
                    displayOwner = DisplayOwner.NOTIFICATION
                    startEvenHubHeartbeat()
                }.onFailure { err ->
                    Log.w(TAG, "Failed to update proactive G2 display", err)
                }
            }
        }
    }

    /**
     * Cleanly shuts down the EvenHub text page (`cmd = 9`) after proactive notification / replay ends.
     */
    fun dismissProactiveDisplayAsync() {
        if (displayOwner != DisplayOwner.NOTIFICATION) return
        notificationDismissJob?.cancel()
        scope.launch {
            if (displayOwner == DisplayOwner.NOTIFICATION) {
                clearSessionDisplay()
            }
        }
    }

    private fun enqueuePendingNotification(item: PendingNotification) {
        synchronized(pendingNotificationsLock) {
            val tail = pendingNotifications.lastOrNull()
            if (tail != null && tail.appLabel == item.appLabel && tail.body == item.body) {
                return
            }
            while (pendingNotifications.size >= MAX_PENDING_NOTIFICATIONS) {
                pendingNotifications.removeFirst()
            }
            pendingNotifications.addLast(item)
        }
    }

    private fun popNextPendingNotification(): PendingNotification? {
        return synchronized(pendingNotificationsLock) {
            if (pendingNotifications.isEmpty()) null else pendingNotifications.removeFirst()
        }
    }

    private fun clearPendingNotifications() {
        synchronized(pendingNotificationsLock) {
            pendingNotifications.clear()
        }
    }

    private suspend fun showNotificationDisplay(
        item: PendingNotification,
        allowTakeoverFromAssistant: Boolean = false,
    ) {
        if (!isReady) return
        if (!allowTakeoverFromAssistant && displayOwner == DisplayOwner.VOICE_ASSISTANT) {
            enqueuePendingNotification(item)
            return
        }

        val layout = displayLayout
        val formatted = EvenG2TextFormatter.formatHudText(
            body = item.body,
            header = item.appLabel.ifBlank { "通知" },
            followTail = false,
            layout = layout,
        )
        val clampedDurationMs = item.durationSeconds.coerceIn(3, 30) * 1_000L

        // Keep CPU awake through the EvenHub heartbeat + cmd 9 shutdown even when screen is off
        acquireNotificationWakeLock(clampedDurationMs + 5_000L)

        var shown = false
        sendMutex.withLock {
            if (!isReady) return@withLock
            if (!allowTakeoverFromAssistant && displayOwner == DisplayOwner.VOICE_ASSISTANT) {
                enqueuePendingNotification(item)
                return@withLock
            }
            runCatching {
                if (evenHubSessionActive) {
                    val needsRebuild = activePageLayout != layout || activePageHasBorder
                    val frames = if (needsRebuild) {
                        EvenG2Protocol.buildEvenHubRebuildTextPageFrames(
                            seq = nextSeq(),
                            magic = nextMagic(),
                            text = formatted,
                            layout = layout,
                        )
                    } else {
                        EvenG2Protocol.buildEvenHubTextUpgradeFrames(
                            seq = nextSeq(),
                            magic = nextMagic(),
                            text = formatted,
                        )
                    }
                    writeFramesCommandLens(frames)
                } else {
                    val prelude = EvenG2Protocol.buildEvenHubPreludeFrame()
                    writeFramesCommandLens(listOf(prelude))
                    delay(EvenG2Protocol.DELAY_PRELUDE_MS)

                    val createFrames = EvenG2Protocol.buildEvenHubCreateTextPageFrames(
                        seq = nextSeq(),
                        magic = nextMagic(),
                        initialText = formatted,
                        layout = layout,
                    )
                    writeFramesCommandLens(createFrames)
                    delay(120L)
                }
                evenHubSessionActive = true
                evenHubStoppedAtMs = 0L
                activePageLayout = layout
                activePageHasBorder = false
                displayOwner = DisplayOwner.NOTIFICATION
                startEvenHubHeartbeat()
                shown = true
            }.onFailure { err ->
                Log.w(TAG, "Failed to show notification on Even G2", err)
            }
        }

        if (!shown) {
            releaseNotificationWakeLock()
            return
        }

        notificationDismissJob?.cancel()
        notificationDismissJob = scope.launch {
            delay(clampedDurationMs)
            if (displayOwner == DisplayOwner.NOTIFICATION) {
                val nextQueued = popNextPendingNotification()
                if (nextQueued != null && isReady) {
                    showNotificationDisplay(nextQueued)
                } else {
                    clearSessionDisplay()
                }
            }
        }
    }

    private fun acquireNotificationWakeLock(timeoutMs: Long) {
        val pm = context.getSystemService(PowerManager::class.java) ?: return
        runCatching {
            val wl = notificationWakeLock ?: pm.newWakeLock(
                PowerManager.PARTIAL_WAKE_LOCK,
                "hermes:g2_notif",
            ).apply {
                setReferenceCounted(false)
                notificationWakeLock = this
            }
            wl.acquire(timeoutMs)
        }
    }

    private fun releaseNotificationWakeLock() {
        val wl = notificationWakeLock ?: return
        if (wl.isHeld) {
            runCatching { wl.release() }
        }
    }

    /**
     * Non-blocking update queued to the conflated live-subtitle worker.
     * Uses live-confirmed EvenHub cmd 5 (TextUpgrade) with gentle BLE pacing so rapid streaming
     * deltas (reasoning / text / partial STT) update smoothly without flooding the glasses.
     */
    fun postLiveText(
        text: String,
        header: String? = "Karakuri",
        followTail: Boolean = false,
    ) {
        if (!isReady) return
        liveUpdateChannel.trySend(HudUpdate(text = text, header = header, followTail = followTail))
    }

    /**
     * Enables the Even G2 built-in microphone stream (`Cmd=15 AudioCtrCommand { AudoFuncEn = 1 }`).
     * Ensures an active EvenHub page container exists first (firmware precondition) and boosts
     * connection priority on both arms so `0x6402` LC3 packets stream cleanly at 20 pkt/s.
     */
    suspend fun startMicrophone(
        initialPromptText: String = "聞いています...",
        header: String? = "Karakuri",
    ): Boolean {
        if (!hasAudioStreamCapability) return false
        if (!evenHubSessionActive || displayOwner != DisplayOwner.VOICE_ASSISTANT) {
            startSessionDisplay(initialPromptText, header)
        }
        if (!evenHubSessionActive || !isReady) return false

        leftTemple?.markLinkActivity()
        rightTemple?.markLinkActivity()

        return sendMutex.withLock {
            if (!isReady || !evenHubSessionActive) return@withLock false
            runCatching {
                if (micEnabledOnGlasses) {
                    // Hardware requires a 0 -> 1 rising edge to re-arm if left open
                    val offFrames = EvenG2Protocol.buildEvenHubAudioControlFrames(
                        seq = nextSeq(),
                        magic = nextMagic(),
                        enable = false,
                    )
                    writeFramesCommandLens(offFrames)
                    delay(120L)
                }
                val onFrames = EvenG2Protocol.buildEvenHubAudioControlFrames(
                    seq = nextSeq(),
                    magic = nextMagic(),
                    enable = true,
                )
                writeFramesCommandLens(onFrames)
                micEnabledOnGlasses = true
                delay(80L)
                true
            }.getOrElse { err ->
                Log.w(TAG, "Failed to start Even G2 microphone", err)
                false
            }
        }
    }

    /**
     * Toggles `AudioCtrCommand` `false -> true` if the glasses were already in `enable=1` state
     * from a prior interrupted session and needed an explicit falling-to-rising edge.
     */
    suspend fun retriggerMicrophoneEdge() {
        if (!hasAudioStreamCapability || !evenHubSessionActive) return
        leftTemple?.markLinkActivity()
        rightTemple?.markLinkActivity()
        sendMutex.withLock {
            if (!isReady || !evenHubSessionActive) return@withLock
            runCatching {
                val offFrames = EvenG2Protocol.buildEvenHubAudioControlFrames(
                    seq = nextSeq(),
                    magic = nextMagic(),
                    enable = false,
                )
                writeFramesCommandLens(offFrames)
                delay(150L)
                val onFrames = EvenG2Protocol.buildEvenHubAudioControlFrames(
                    seq = nextSeq(),
                    magic = nextMagic(),
                    enable = true,
                )
                writeFramesCommandLens(onFrames)
                micEnabledOnGlasses = true
            }.onFailure { err ->
                Log.w(TAG, "Failed to retrigger Even G2 microphone edge", err)
            }
        }
    }

    suspend fun stopMicrophone() {
        if (!micEnabledOnGlasses) return
        sendMutex.withLock {
            if (isReady && evenHubSessionActive && micEnabledOnGlasses) {
                runCatching {
                    val offFrames = EvenG2Protocol.buildEvenHubAudioControlFrames(
                        seq = nextSeq(),
                        magic = nextMagic(),
                        enable = false,
                    )
                    writeFramesCommandLens(offFrames)
                    delay(40L)
                }.onFailure { err ->
                    Log.w(TAG, "Failed to stop Even G2 microphone", err)
                }
            }
            micEnabledOnGlasses = false
        }
    }

    fun stopMicrophoneAsync() {
        if (!micEnabledOnGlasses) return
        scope.launch {
            stopMicrophone()
        }
    }

    /**
     * Runs on EvenG2BleManager's own persistent scope so AssistantService.onDestroy() cannot
     * cancel teardown. If notifications arrived while the Voice Assistant was active, seamlessly
     * displays them in order before sending EvenHub cmd 9 (`shutdown`, exitMode=0).
     */
    fun endSessionDisplayAsync() {
        while (liveUpdateChannel.tryReceive().isSuccess) {
            // discard any stale voice-assistant updates queued right before shutdown
        }
        scope.launch {
            stopMicrophone()
            val nextQueued = if (isReady) popNextPendingNotification() else null
            if (nextQueued != null) {
                showNotificationDisplay(nextQueued, allowTakeoverFromAssistant = true)
            } else {
                clearSessionDisplay()
            }
        }
    }

    /**
     * Sends hardware brightness settings via SID 0x09 (`DeviceReceive_Brightness`).
     */
    suspend fun setHardwareBrightness(level: Int, autoAdjust: Boolean): Boolean {
        if (!isReady) return false
        return sendMutex.withLock {
            if (!isReady) return@withLock false
            runCatching {
                val frames = EvenG2Protocol.buildSetBrightnessFrames(
                    seq = nextSeq(),
                    magic = nextMagic(),
                    level = level,
                    autoAdjust = autoAdjust,
                )
                writeFramesCommandLens(frames)
                true
            }.getOrElse { err ->
                Log.w(TAG, "Failed to set Even G2 brightness", err)
                false
            }
        }
    }

    /**
     * Sends hardware vertical display height level (0..12) via SID 0x09 (`DeviceReceive_Y_Coordinate`).
     */
    suspend fun setHardwareDisplayHeight(level: Int): Boolean {
        if (!isReady) return false
        return sendMutex.withLock {
            if (!isReady) return@withLock false
            runCatching {
                val frames = EvenG2Protocol.buildSetDisplayHeightFrames(
                    seq = nextSeq(),
                    magic = nextMagic(),
                    level = level,
                )
                writeFramesCommandLens(frames)
                true
            }.getOrElse { err ->
                Log.w(TAG, "Failed to set Even G2 display height", err)
                false
            }
        }
    }

    /**
     * Sends hardware display distance / depth level (0..2) via SID 0x09 (`DeviceReceive_X_Coordinate`).
     */
    suspend fun setHardwareDisplayDepth(level: Int): Boolean {
        if (!isReady) return false
        return sendMutex.withLock {
            if (!isReady) return@withLock false
            runCatching {
                val frames = EvenG2Protocol.buildSetDisplayDepthFrames(
                    seq = nextSeq(),
                    magic = nextMagic(),
                    level = level,
                )
                writeFramesCommandLens(frames)
                true
            }.getOrElse { err ->
                Log.w(TAG, "Failed to set Even G2 display depth", err)
                false
            }
        }
    }

    /**
     * Sends hardware head-up wake switch and angle (0..60 deg) via SID 0x09.
     */
    suspend fun setHardwareHeadUp(enabled: Boolean, angle: Int): Boolean {
        if (!isReady) return false
        return sendMutex.withLock {
            if (!isReady) return@withLock false
            runCatching {
                val switchFrames = EvenG2Protocol.buildSetHeadUpSwitchFrames(
                    seq = nextSeq(),
                    magic = nextMagic(),
                    enabled = enabled,
                )
                writeFramesCommandLens(switchFrames)
                if (enabled) {
                    delay(60L)
                    val angleFrames = EvenG2Protocol.buildSetHeadUpAngleFrames(
                        seq = nextSeq(),
                        magic = nextMagic(),
                        angle = angle,
                    )
                    writeFramesCommandLens(angleFrames)
                }
                true
            }.getOrElse { err ->
                Log.w(TAG, "Failed to set Even G2 head-up settings", err)
                false
            }
        }
    }

    /**
     * Applies all persisted hardware display & brightness settings to the glasses sequentially.
     */
    suspend fun applyHardwareDisplayConfig(config: EvenG2HardwareDisplayConfig): Boolean {
        if (!isReady) return false
        val norm = config.normalized()
        return sendMutex.withLock {
            if (!isReady) return@withLock false
            runCatching {
                writeFramesCommandLens(
                    EvenG2Protocol.buildSetBrightnessFrames(
                        seq = nextSeq(),
                        magic = nextMagic(),
                        level = norm.brightnessLevel,
                        autoAdjust = norm.autoBrightness,
                    ),
                )
                delay(60L)
                writeFramesCommandLens(
                    EvenG2Protocol.buildSetDisplayHeightFrames(
                        seq = nextSeq(),
                        magic = nextMagic(),
                        level = norm.displayHeightLevel,
                    ),
                )
                delay(60L)
                writeFramesCommandLens(
                    EvenG2Protocol.buildSetDisplayDepthFrames(
                        seq = nextSeq(),
                        magic = nextMagic(),
                        level = norm.displayDepthLevel,
                    ),
                )
                delay(60L)
                writeFramesCommandLens(
                    EvenG2Protocol.buildSetHeadUpSwitchFrames(
                        seq = nextSeq(),
                        magic = nextMagic(),
                        enabled = norm.headUpEnabled,
                    ),
                )
                if (norm.headUpEnabled) {
                    delay(60L)
                    writeFramesCommandLens(
                        EvenG2Protocol.buildSetHeadUpAngleFrames(
                            seq = nextSeq(),
                            magic = nextMagic(),
                            angle = norm.headUpAngle,
                        ),
                    )
                }
                true
            }.getOrElse { err ->
                Log.w(TAG, "Failed to apply Even G2 hardware display config", err)
                false
            }
        }
    }

    private fun syncHardwareDisplayConfigIfEnabledAsync() {
        val cfg = hardwareDisplayConfig
        if (!cfg.syncOnConnect) return
        scope.launch {
            delay(180L)
            if (isReady && hardwareDisplayConfig.syncOnConnect) {
                applyHardwareDisplayConfig(hardwareDisplayConfig)
            }
        }
    }

    /**
     * Shows or live-updates a bordered alignment preview frame on the Even G2 glasses so the user
     * can see exact display bounds, brightness, height, and depth in real time while adjusting.
     */
    suspend fun showDisplayPreview(
        layout: EvenG2DisplayLayout,
        hardwareConfig: EvenG2HardwareDisplayConfig,
    ): Boolean {
        if (!isReady) return false
        if (displayOwner == DisplayOwner.VOICE_ASSISTANT) return false
        notificationDismissJob?.cancel()
        notificationDismissJob = null

        val normLayout = layout.normalized()
        val normHw = hardwareConfig.normalized()
        val depthLabel = when (normHw.displayDepthLevel) {
            0 -> "近"
            2 -> "遠"
            else -> "中"
        }
        val brightLabel = if (normHw.autoBrightness) "自動" else "${normHw.brightnessLevel}%"
        val previewBody = buildString {
            append("位置 X:${normLayout.x} Y:${normLayout.y}  枠 ${normLayout.width}x${normLayout.height}\n")
            append("高さ:${normHw.displayHeightLevel}/12  距離:$depthLabel  明るさ:$brightLabel\n")
            append("Karakuri 音声アシスタントの表示位置と見え方をリアルタイムで確認できます。")
        }
        val formatted = EvenG2TextFormatter.formatHudText(
            body = previewBody,
            header = "表示プレビュー",
            followTail = false,
            layout = normLayout,
        )

        return sendMutex.withLock {
            if (!isReady || displayOwner == DisplayOwner.VOICE_ASSISTANT) return@withLock false
            runCatching {
                if (evenHubSessionActive) {
                    val frames = EvenG2Protocol.buildEvenHubRebuildTextPageFrames(
                        seq = nextSeq(),
                        magic = nextMagic(),
                        text = formatted,
                        layout = normLayout,
                        borderWidth = 1,
                        borderColor = 12,
                        borderRadius = 2,
                    )
                    writeFramesCommandLens(frames)
                } else {
                    val prelude = EvenG2Protocol.buildEvenHubPreludeFrame()
                    writeFramesCommandLens(listOf(prelude))
                    delay(EvenG2Protocol.DELAY_PRELUDE_MS)

                    val createFrames = EvenG2Protocol.buildEvenHubCreateTextPageFrames(
                        seq = nextSeq(),
                        magic = nextMagic(),
                        initialText = formatted,
                        layout = normLayout,
                        borderWidth = 1,
                        borderColor = 12,
                        borderRadius = 2,
                    )
                    writeFramesCommandLens(createFrames)
                    delay(120L)
                }
                evenHubSessionActive = true
                evenHubStoppedAtMs = 0L
                activePageLayout = normLayout
                activePageHasBorder = true
                displayOwner = DisplayOwner.PREVIEW
                startEvenHubHeartbeat()
                true
            }.getOrElse { err ->
                Log.w(TAG, "Failed to render Even G2 display preview", err)
                false
            }
        }
    }

    /**
     * Cleanly closes the alignment preview via EvenHub cmd 9 without disturbing voice assistant
     * or notification displays.
     */
    fun stopDisplayPreviewAsync() {
        if (displayOwner != DisplayOwner.PREVIEW) return
        scope.launch {
            if (displayOwner == DisplayOwner.PREVIEW) {
                clearSessionDisplay()
            }
        }
    }

    suspend fun clearSessionDisplay() {
        notificationDismissJob?.cancel()
        notificationDismissJob = null
        stopEvenHubHeartbeat()
        if (!isReady || !evenHubSessionActive) {
            evenHubSessionActive = false
            evenHubStoppedAtMs = 0L
            activePageLayout = null
            activePageHasBorder = false
            displayOwner = DisplayOwner.NONE
            micEnabledOnGlasses = false
            releaseNotificationWakeLock()
            return
        }
        sendMutex.withLock {
            runCatching {
                if (micEnabledOnGlasses) {
                    val offFrames = EvenG2Protocol.buildEvenHubAudioControlFrames(
                        seq = nextSeq(),
                        magic = nextMagic(),
                        enable = false,
                    )
                    writeFramesCommandLens(offFrames)
                    delay(40L)
                }
                val shutdownFrames = EvenG2Protocol.buildEvenHubShutdownFrames(
                    seq = nextSeq(),
                    magic = nextMagic(),
                    exitMode = 0,
                )
                writeFramesCommandLens(shutdownFrames)
                delay(80L)
            }.onFailure { err ->
                Log.w(TAG, "Failed to shut down Even G2 EvenHub page", err)
            }
            evenHubSessionActive = false
            activePageLayout = null
            activePageHasBorder = false
            displayOwner = DisplayOwner.NONE
            micEnabledOnGlasses = false
            // Cmd 9 tears down the EvenHub plugin task immediately, so the next session
            // must replay PRELUDE + cmd 0 CREATE cleanly.
            evenHubStoppedAtMs = 0L
        }
        releaseNotificationWakeLock()
    }

    /**
     * Hardware-verified Even G2 BLE link keep-alive (`BASE_CONNECT_HEART_BEAT`, `80-00` cmd 14):
     * - Official Even App BTSnoop cadence is 15.00s per lens (L -> +2s -> R); we run at 12s.
     * - Uses single-byte wrapped `msgId` (`0x00..0xFF`, never >= 256).
     * - Relaxes connection priority to `BALANCED` once idle > 10s (keeps strict 1M PHY; G2 does
     *   not support BLE 5.0 2M PHY).
     * - Verifies application-level liveness via incoming `0x5402` notify ACKs (3 consecutive
     *   unacked rounds = ~36s of total silence tears down ONLY the dead lens for immediate recovery).
     */
    @SuppressLint("MissingPermission")
    suspend fun sendBleKeepAliveRound(): Boolean {
        if (!isReady) return false
        val left = leftTemple?.takeIf { it.isReady }
        val right = rightTemple?.takeIf { it.isReady }

        var leftFailed = false
        var rightFailed = false

        if (expectedLeftAddress.isNotBlank()) {
            if (left == null) {
                leftFailed = leftTemple?.isPassiveWaiting != true
            } else if (!left.checkPreviousKeepAliveAcked()) {
                Log.w(TAG, "G2 [L] unresponsive (3 consecutive unacked keep-alives); scheduling reconnect")
                leftFailed = true
            } else {
                left.syncAdaptiveLinkPriority()
                val written = sendMutex.withLock {
                    val frame = EvenG2Protocol.buildBleKeepAliveFrame(nextSeq(), nextMagic())
                    left.markKeepAliveSent()
                    runCatching { left.writeNoResponseWithRetry(frame) }.getOrDefault(false)
                }
                if (!written) {
                    Log.w(TAG, "G2 [L] keep-alive write failed")
                    leftFailed = true
                }
            }
        }

        if (left != null && !leftFailed && right != null) {
            delay(EvenG2Protocol.BLE_KEEPALIVE_LEFT_LEAD_MS)
        }

        if (expectedRightAddress.isNotBlank()) {
            val currentRight = rightTemple?.takeIf { it.isReady }
            if (currentRight == null) {
                rightFailed = true
            } else if (!currentRight.checkPreviousKeepAliveAcked()) {
                Log.w(TAG, "G2 [R] unresponsive (3 consecutive unacked keep-alives); scheduling reconnect")
                rightFailed = true
            } else {
                currentRight.syncAdaptiveLinkPriority()
                val written = sendMutex.withLock {
                    val frame = EvenG2Protocol.buildBleKeepAliveFrame(nextSeq(), nextMagic())
                    currentRight.markKeepAliveSent()
                    runCatching { currentRight.writeNoResponseWithRetry(frame) }.getOrDefault(false)
                }
                if (!written) {
                    Log.w(TAG, "G2 [R] keep-alive write failed")
                    rightFailed = true
                }
            }
        }

        if (leftFailed || rightFailed) {
            lifecycleMutex.withLock {
                if (leftFailed) {
                    leftTemple?.closeGracefully()
                    leftTemple = null
                }
                if (rightFailed) {
                    releaseNotificationWakeLock()
                    stopEvenHubHeartbeat()
                    evenHubSessionActive = false
                    evenHubStoppedAtMs = 0L
                    displayOwner = DisplayOwner.NONE
                    rightTemple?.closeGracefully()
                    rightTemple = null
                }
                refreshConnectionStateLocked()
            }
            return false
        }
        return true
    }

    fun disconnect() {
        connectionGeneration.incrementAndGet()
        scope.launch {
            lifecycleMutex.withLock {
                disconnectLocked()
            }
        }
    }

    suspend fun disconnectSuspending() {
        connectionGeneration.incrementAndGet()
        lifecycleMutex.withLock {
            disconnectLocked()
        }
    }

    private suspend fun disconnectLocked() {
        notificationDismissJob?.cancel()
        notificationDismissJob = null
        clearPendingNotifications()
        releaseNotificationWakeLock()
        stopEvenHubHeartbeat()
        liveUpdateWorker?.cancel()
        liveUpdateWorker = null
        evenHubSessionActive = false
        evenHubStoppedAtMs = 0L
        activePageLayout = null
        activePageHasBorder = false
        displayOwner = DisplayOwner.NONE
        micEnabledOnGlasses = false
        leftTemple?.closeGracefully()
        leftTemple = null
        rightTemple?.closeGracefully()
        rightTemple = null
        _connectionState.value = EvenG2ConnectionState.Disconnected
    }

    private fun startEvenHubHeartbeat() {
        if (heartbeatJob?.isActive == true) return
        heartbeatJob = scope.launch {
            while (isActive && isReady && evenHubSessionActive) {
                delay(EvenG2Protocol.EVENHUB_HEARTBEAT_MS)
                if (!isReady || !evenHubSessionActive) break
                sendMutex.withLock {
                    if (!isReady || !evenHubSessionActive) return@withLock
                    runCatching {
                        val hb = EvenG2Protocol.buildEvenHubHeartbeatFrames(
                            seq = nextSeq(),
                            magic = nextMagic(),
                        )
                        writeFramesCommandLens(hb)
                    }.onFailure { err ->
                        Log.w(TAG, "EvenHub heartbeat write error", err)
                    }
                }
            }
        }
    }

    private fun stopEvenHubHeartbeat() {
        heartbeatJob?.cancel()
        heartbeatJob = null
    }

    private fun startLiveUpdateWorker() {
        liveUpdateWorker?.cancel()
        liveUpdateWorker = scope.launch {
            for (update in liveUpdateChannel) {
                if (!isReady) continue
                if (!evenHubSessionActive || displayOwner != DisplayOwner.VOICE_ASSISTANT) {
                    startSessionDisplay(update.text, update.header)
                } else {
                    sendMutex.withLock {
                        if (!isReady || !evenHubSessionActive) return@withLock
                        runCatching {
                            val layout = displayLayout
                            val formatted = EvenG2TextFormatter.formatHudText(
                                body = update.text,
                                header = update.header,
                                followTail = update.followTail,
                                layout = layout,
                            )
                            val needsRebuild = activePageLayout != layout || activePageHasBorder
                            val frames = if (needsRebuild) {
                                EvenG2Protocol.buildEvenHubRebuildTextPageFrames(
                                    seq = nextSeq(),
                                    magic = nextMagic(),
                                    text = formatted,
                                    layout = layout,
                                )
                            } else {
                                EvenG2Protocol.buildEvenHubTextUpgradeFrames(
                                    seq = nextSeq(),
                                    magic = nextMagic(),
                                    text = formatted,
                                )
                            }
                            writeFramesCommandLens(frames)
                            if (needsRebuild) {
                                activePageLayout = layout
                                activePageHasBorder = false
                            }
                        }.onFailure { err ->
                            Log.w(TAG, "Failed live EvenHub text upgrade on Even G2", err)
                        }
                    }
                    // Coalesce rapid token deltas into smooth ~4 updates/sec on BLE
                    delay(250L)
                }
            }
        }
    }

    /**
     * Live-confirmed: EvenHub commands go to the RIGHT lens (which relays internally to Left).
     * Falls back to Left lens if only Left is connected.
     * Boosts connection priority to HIGH for 10s (matching official Even `AndroidBleAdaptiveLinkPolicy`).
     */
    private suspend fun writeFramesCommandLens(frames: List<ByteArray>) {
        val target = rightTemple?.takeIf { it.isReady } ?: leftTemple?.takeIf { it.isReady } ?: return
        target.markLinkActivity()
        for ((index, pkt) in frames.withIndex()) {
            if (index > 0) {
                delay(EvenG2Protocol.DELAY_FRAGMENT_MS)
            }
            target.writeNoResponseWithRetry(pkt)
        }
    }

    /**
     * Performs a brief hardware-filtered BLE scan (permitted even while the screen is off on
     * Android 8.1+) using an OR-list of filters:
     * - `setDeviceName(targetName)` -> matches BOTH Public & Random BLE addresses (and rotated MACs)
     * - `setDeviceAddress(upperAddr)` -> matches Public MACs
     * - `setServiceUuid(SERVICE_UUID)` -> matches Even G2 advertisements carrying 0x5450
     *
     * Note: Android's public `ScanFilter.Builder.setDeviceAddress(addr)` defaults to
     * `ADDRESS_TYPE_PUBLIC`, so relying on address filter alone misses Random-address peripherals!
     * If the filtered scan finds nothing while the screen is interactive, runs a brief unfiltered
     * fallback scan so even Scan-Response-only Random devices are recovered.
     */
    @SuppressLint("MissingPermission")
    private suspend fun scanForFreshDevice(
        adapter: BluetoothAdapter,
        targetAddress: String,
        targetName: String,
        timeoutMs: Long = 4_000L,
    ): BluetoothDevice? {
        if (!hasBlePermissions() || !adapter.isEnabled) return null
        val upperAddr = targetAddress.trim().uppercase(Locale.US)
        val cleanName = targetName.trim()
        val expectedParsed = cleanName.takeIf { it.isNotBlank() }?.let { parseG2DeviceName(it) }

        val filters = buildList {
            if (cleanName.isNotBlank()) {
                runCatching { ScanFilter.Builder().setDeviceName(cleanName).build() }.getOrNull()?.let { add(it) }
            }
            runCatching { ScanFilter.Builder().setDeviceAddress(upperAddr).build() }.getOrNull()?.let { add(it) }
            runCatching {
                ScanFilter.Builder().setServiceUuid(ParcelUuid(EvenG2Protocol.SERVICE_UUID)).build()
            }.getOrNull()?.let { add(it) }
        }

        val filteredMatch = runSingleRecoveryScan(
            adapter = adapter,
            filters = filters.ifEmpty { null },
            upperAddr = upperAddr,
            cleanName = cleanName,
            expectedParsed = expectedParsed,
            timeoutMs = timeoutMs,
        )
        if (filteredMatch != null) return filteredMatch

        // If screen is on, try a brief unfiltered scan in case G2 uses a Random address + scan-response name
        val pm = context.getSystemService(PowerManager::class.java)
        if (pm?.isInteractive == true && filters.isNotEmpty()) {
            return runSingleRecoveryScan(
                adapter = adapter,
                filters = null,
                upperAddr = upperAddr,
                cleanName = cleanName,
                expectedParsed = expectedParsed,
                timeoutMs = 2_500L,
            )
        }
        return null
    }

    @SuppressLint("MissingPermission")
    private suspend fun runSingleRecoveryScan(
        adapter: BluetoothAdapter,
        filters: List<ScanFilter>?,
        upperAddr: String,
        cleanName: String,
        expectedParsed: Pair<String, Char>?,
        timeoutMs: Long,
    ): BluetoothDevice? {
        val scanner = adapter.bluetoothLeScanner ?: return null
        val found = CompletableDeferred<BluetoothDevice?>()

        fun matchesResult(result: ScanResult): Boolean {
            val dev = result.device ?: return false
            if (dev.address.equals(upperAddr, ignoreCase = true)) return true
            val advName = (result.scanRecord?.deviceName ?: runCatching { dev.name }.getOrNull()).orEmpty().trim()
            if (advName.isEmpty()) return false
            if (cleanName.isNotBlank() && advName.equals(cleanName, ignoreCase = true)) return true
            if (expectedParsed != null && parseG2DeviceName(advName) == expectedParsed) return true
            return false
        }

        val cb = object : ScanCallback() {
            override fun onScanResult(callbackType: Int, result: ScanResult) {
                if (matchesResult(result) && !found.isCompleted) {
                    found.complete(result.device)
                }
            }

            override fun onBatchScanResults(results: MutableList<ScanResult>) {
                for (result in results) {
                    if (matchesResult(result) && !found.isCompleted) {
                        found.complete(result.device)
                        return
                    }
                }
            }

            override fun onScanFailed(errorCode: Int) {
                Log.w(TAG, "Recovery BLE scan failed: code=$errorCode")
                if (!found.isCompleted) found.complete(null)
            }
        }

        val settings = ScanSettings.Builder()
            .setScanMode(ScanSettings.SCAN_MODE_LOW_LATENCY)
            .build()
        val started = runCatching {
            scanner.startScan(filters, settings, cb)
            true
        }.getOrDefault(false)
        if (!started) return null

        return try {
            withTimeoutOrNull(timeoutMs) { found.await() }
        } finally {
            runCatching { scanner.stopScan(cb) }
        }
    }

    private fun nextSeq(): Int {
        val current = seqCounter
        seqCounter = (seqCounter + 1) and 0xFF
        return current
    }

    /**
     * Hardware-verified single-byte msgId rule (G2CC / MentraOS):
     * Protobuf field 2 (`msgId` / `magicRandom`) MUST wrap `0x00..0xFF` (255 -> 0).
     * Any value >= 256 silently kills the Even G2 session while leaving BLE GATT open.
     */
    private fun nextMagic(): Int {
        val current = magicCounter and 0xFF
        magicCounter = (current + 1) and 0xFF
        return current
    }

    private data class ConnectAttemptResult(
        val success: Boolean,
        val reason: String? = null,
    )

    @SuppressLint("MissingPermission")
    private inner class TempleConnection(
        private val context: Context,
        private var device: BluetoothDevice,
        private val savedName: String,
        private val sideLabel: String,
    ) {
        @Volatile
        var isReady: Boolean = false
            private set

        @Volatile
        var hasAudioNotify: Boolean = false
            private set

        @Volatile
        var isPassiveWaiting: Boolean = false
            private set

        @Volatile
        var lastNotifyElapsedMs: Long = 0L
            private set

        @Volatile
        private var lastKeepAliveSentElapsedMs: Long = 0L

        @Volatile
        private var consecutiveUnackedKeepAlives: Int = 0

        @Volatile
        private var lastLinkActivityAtMs: Long = 0L

        @Volatile
        private var isHighPriority: Boolean = false

        @Volatile
        private var closingIntentionally: Boolean = false

        @Volatile
        private var disconnectedDeferred: CompletableDeferred<Unit>? = null

        @Volatile
        private var passiveSetupJob: Job? = null

        private val gattRef = AtomicReference<BluetoothGatt?>(null)
        private var writeChar: BluetoothGattCharacteristic? = null

        /**
         * Official Even 2.4.1 aligned 3-stage connect:
         * 1. Direct connect (`autoConnect = false`, `TRANSPORT_LE`, `PHY_LE_1M_MASK`) when cache is warm
         * 2. Multi-filter BLE scan (DeviceName + Address + ServiceUUID) + direct connect on `PHY_LE_1M_MASK`
         * 3. Arm a persistent passive `autoConnect = true` GATT (`TRANSPORT_LE`, `PHY_LE_1M_MASK`)
         *    in Android's Bluetooth controller accept-list without closing it, so Even G2 wakes the
         *    CPU and reconnects automatically even during Deep Doze.
         */
        suspend fun connectDirectOrArmPassive(adapter: BluetoothAdapter): ConnectAttemptResult {
            val first = connectOnce(targetDevice = device, timeoutMs = 8_000L)
            if (first.success) return first
            closeGracefully()

            Log.i(TAG, "G2 [$sideLabel] direct connect failed (${first.reason}); scanning to refresh BLE cache")
            val scanned = scanForFreshDevice(
                adapter = adapter,
                targetAddress = device.address,
                targetName = savedName,
                timeoutMs = 4_000L,
            )
            if (scanned != null) {
                device = scanned
                delay(200L)
                val second = connectOnce(targetDevice = scanned, timeoutMs = 8_000L)
                if (second.success) return second
                closeGracefully()
                Log.i(TAG, "G2 [$sideLabel] post-scan direct connect failed (${second.reason}); arming passive autoConnect")
            } else {
                Log.i(TAG, "G2 [$sideLabel] not seen in recovery scan; arming passive autoConnect")
            }

            delay(250L)
            val armed = armPassiveAutoConnect()
            return if (armed) {
                ConnectAttemptResult(false, "passive待機")
            } else {
                ConnectAttemptResult(false, "passive登録失敗")
            }
        }

        private suspend fun connectOnce(
            targetDevice: BluetoothDevice,
            timeoutMs: Long,
        ): ConnectAttemptResult {
            closingIntentionally = false
            isPassiveWaiting = false
            hasAudioNotify = false
            val servicesDeferred = CompletableDeferred<ConnectAttemptResult>()
            val cccdDeferredRef = AtomicReference<CompletableDeferred<Unit>?>(null)
            val mtuDeferred = CompletableDeferred<Unit>()
            var discoveredNotifyChar: BluetoothGattCharacteristic? = null
            var discoveredAudioChar: BluetoothGattCharacteristic? = null
            var retriedDiscovery = false

            val callback = object : BluetoothGattCallback() {
                override fun onConnectionStateChange(gatt: BluetoothGatt, status: Int, newState: Int) {
                    if (newState == BluetoothProfile.STATE_CONNECTED && status == BluetoothGatt.GATT_SUCCESS) {
                        Log.i(TAG, "G2 [$sideLabel] direct connected, scheduling service discovery on 1M PHY")
                        val isBonded = runCatching {
                            targetDevice.bondState == BluetoothDevice.BOND_BONDED
                        }.getOrDefault(false)
                        scope.launch {
                            delay(if (isBonded) 550L else 250L)
                            if (gattRef.get() !== gatt) return@launch
                            applyInitialLinkParameters(gatt)
                            val started = runCatching { gatt.discoverServices() }.getOrDefault(false)
                            if (!started && !servicesDeferred.isCompleted) {
                                servicesDeferred.complete(ConnectAttemptResult(false, "discover開始失敗"))
                            }
                        }
                    } else {
                        Log.w(TAG, "G2 [$sideLabel] disconnected status=$status state=$newState")
                        val wasReady = isReady
                        val intentional = closingIntentionally
                        isReady = false
                        hasAudioNotify = false
                        isHighPriority = false
                        lastKeepAliveSentElapsedMs = 0L
                        consecutiveUnackedKeepAlives = 0
                        disconnectedDeferred?.complete(Unit)
                        if (!servicesDeferred.isCompleted) {
                            servicesDeferred.complete(ConnectAttemptResult(false, "status=$status"))
                        }
                        cccdDeferredRef.get()?.complete(Unit)
                        if (!mtuDeferred.isCompleted) mtuDeferred.complete(Unit)
                        if (gattRef.compareAndSet(gatt, null)) {
                            writeChar = null
                            if (!intentional && status in GATT_CACHE_REFRESH_STATUSES) {
                                refreshDeviceCache(gatt)
                            }
                            runCatching { gatt.close() }
                        }
                        if (!intentional) {
                            onUnexpectedTempleDrop(wasReady)
                        }
                    }
                }

                override fun onServicesDiscovered(gatt: BluetoothGatt, status: Int) {
                    if (status != BluetoothGatt.GATT_SUCCESS) {
                        servicesDeferred.complete(ConnectAttemptResult(false, "services=$status"))
                        return
                    }
                    val targetService = gatt.getService(EvenG2Protocol.SERVICE_UUID)
                        ?: gatt.services.firstOrNull { svc ->
                            svc.getCharacteristic(EvenG2Protocol.WRITE_CHAR_UUID) != null
                        }
                    val wChar = targetService?.getCharacteristic(EvenG2Protocol.WRITE_CHAR_UUID)
                    val nChar = targetService?.getCharacteristic(EvenG2Protocol.NOTIFY_CHAR_UUID)
                    val audioService = gatt.getService(EvenG2Protocol.AUDIO_SERVICE_UUID)
                        ?: gatt.services.firstOrNull { svc ->
                            svc.getCharacteristic(EvenG2Protocol.AUDIO_NOTIFY_CHAR_UUID) != null
                        }
                    val aChar = audioService?.getCharacteristic(EvenG2Protocol.AUDIO_NOTIFY_CHAR_UUID)
                    if (wChar == null) {
                        if (!retriedDiscovery) {
                            retriedDiscovery = true
                            Log.w(
                                TAG,
                                "G2 [$sideLabel] missing 5401 on first discovery (services=${gatt.services.size}); refreshing GATT cache",
                            )
                            refreshDeviceCache(gatt)
                            scope.launch {
                                delay(500L)
                                if (gattRef.get() === gatt && !servicesDeferred.isCompleted) {
                                    if (!runCatching { gatt.discoverServices() }.getOrDefault(false)) {
                                        servicesDeferred.complete(ConnectAttemptResult(false, "5401未検出"))
                                    }
                                }
                            }
                            return
                        }
                        Log.w(TAG, "G2 [$sideLabel] missing 5401 write characteristic (services=${gatt.services.size})")
                        servicesDeferred.complete(ConnectAttemptResult(false, "5401未検出"))
                        return
                    }
                    writeChar = wChar
                    discoveredNotifyChar = nChar
                    discoveredAudioChar = aChar
                    servicesDeferred.complete(ConnectAttemptResult(true))
                }

                override fun onDescriptorWrite(
                    gatt: BluetoothGatt,
                    descriptor: BluetoothGattDescriptor,
                    status: Int,
                ) {
                    Log.i(TAG, "G2 [$sideLabel] CCCD written status=$status")
                    cccdDeferredRef.get()?.complete(Unit)
                }

                override fun onMtuChanged(gatt: BluetoothGatt, mtu: Int, status: Int) {
                    Log.i(TAG, "G2 [$sideLabel] MTU=$mtu status=$status")
                    if (!mtuDeferred.isCompleted) mtuDeferred.complete(Unit)
                }

                override fun onPhyUpdate(gatt: BluetoothGatt, txPhy: Int, rxPhy: Int, status: Int) {
                    Log.i(TAG, "G2 [$sideLabel] PHY updated tx=$txPhy rx=$rxPhy status=$status")
                }

                override fun onCharacteristicChanged(
                    gatt: BluetoothGatt,
                    characteristic: BluetoothGattCharacteristic,
                    value: ByteArray,
                ) {
                    handleCharacteristicNotification(characteristic, value)
                }

                @Deprecated("Deprecated in Java")
                override fun onCharacteristicChanged(
                    gatt: BluetoothGatt,
                    characteristic: BluetoothGattCharacteristic,
                ) {
                    @Suppress("DEPRECATION")
                    val raw = characteristic.value
                    handleCharacteristicNotification(characteristic, raw)
                }
            }

            val localGatt = connectGattOn1mPhy(targetDevice, autoConnect = false, callback = callback)
                ?: return ConnectAttemptResult(false, "connectGatt null")
            gattRef.set(localGatt)

            val svcResult = withTimeoutOrNull(timeoutMs) { servicesDeferred.await() }
                ?: ConnectAttemptResult(false, "接続タイムアウト")
            if (!svcResult.success) {
                closeGracefully()
                return svcResult
            }

            enableNotificationsAndMtu(
                localGatt = localGatt,
                nChar = discoveredNotifyChar,
                aChar = discoveredAudioChar,
                cccdDeferredRef = cccdDeferredRef,
                mtuDeferred = mtuDeferred,
            )

            isReady = writeChar != null && gattRef.get() != null
            if (!isReady) {
                closeGracefully()
            } else {
                lastKeepAliveSentElapsedMs = 0L
                consecutiveUnackedKeepAlives = 0
                lastLinkActivityAtMs = SystemClock.elapsedRealtime()
            }
            return ConnectAttemptResult(isReady, if (isReady) null else "writeChar消失")
        }

        /**
         * Registers a persistent `autoConnect = true` GATT handle on `TRANSPORT_LE` + `PHY_LE_1M_MASK`
         * (matching official Even `AndroidBlePassiveGattFactory` / `BleAutoReconnectSupervisor`).
         * Android keeps the device in the BLE controller's hardware accept-list so the glasses
         * reconnect autonomously even during Deep Doze.
         */
        private fun armPassiveAutoConnect(): Boolean {
            closingIntentionally = false
            isReady = false
            hasAudioNotify = false
            isHighPriority = false
            lastKeepAliveSentElapsedMs = 0L
            consecutiveUnackedKeepAlives = 0

            val servicesDeferredRef = AtomicReference<CompletableDeferred<ConnectAttemptResult>?>(null)
            val cccdDeferredRef = AtomicReference<CompletableDeferred<Unit>?>(null)
            val mtuDeferredRef = AtomicReference<CompletableDeferred<Unit>?>(null)
            val discoveredNotifyCharRef = AtomicReference<BluetoothGattCharacteristic?>(null)
            val discoveredAudioCharRef = AtomicReference<BluetoothGattCharacteristic?>(null)
            val retriedDiscoveryRef = java.util.concurrent.atomic.AtomicBoolean(false)

            val passiveCallback = object : BluetoothGattCallback() {
                override fun onConnectionStateChange(gatt: BluetoothGatt, status: Int, newState: Int) {
                    if (newState == BluetoothProfile.STATE_CONNECTED && status == BluetoothGatt.GATT_SUCCESS) {
                        Log.i(TAG, "G2 [$sideLabel] passive autoConnect woke up (STATE_CONNECTED)")
                        if (gattRef.get() !== gatt) return
                        val svcDef = CompletableDeferred<ConnectAttemptResult>()
                        val mtuDef = CompletableDeferred<Unit>()
                        servicesDeferredRef.set(svcDef)
                        cccdDeferredRef.set(null)
                        mtuDeferredRef.set(mtuDef)
                        discoveredNotifyCharRef.set(null)
                        discoveredAudioCharRef.set(null)
                        retriedDiscoveryRef.set(false)
                        passiveSetupJob?.cancel()
                        passiveSetupJob = scope.launch {
                            completePassiveConnection(
                                gatt = gatt,
                                servicesDeferred = svcDef,
                                cccdDeferredRef = cccdDeferredRef,
                                mtuDeferred = mtuDef,
                                notifyCharProvider = { discoveredNotifyCharRef.get() },
                                audioCharProvider = { discoveredAudioCharRef.get() },
                            )
                        }
                    } else {
                        Log.w(
                            TAG,
                            "G2 [$sideLabel] passive GATT disconnected status=$status state=$newState ready=$isReady",
                        )
                        val wasReady = isReady
                        val intentional = closingIntentionally
                        passiveSetupJob?.cancel()
                        passiveSetupJob = null
                        isReady = false
                        hasAudioNotify = false
                        isHighPriority = false
                        lastKeepAliveSentElapsedMs = 0L
                        consecutiveUnackedKeepAlives = 0
                        disconnectedDeferred?.complete(Unit)
                        servicesDeferredRef.get()?.complete(ConnectAttemptResult(false, "status=$status"))
                        cccdDeferredRef.get()?.complete(Unit)
                        mtuDeferredRef.get()?.complete(Unit)

                        val mustTearDown = intentional || wasReady ||
                            status in GATT_CACHE_REFRESH_STATUSES || status == 257 || !isPassiveWaiting
                        if (mustTearDown) {
                            isPassiveWaiting = false
                            if (gattRef.compareAndSet(gatt, null)) {
                                writeChar = null
                                if (!intentional && status in GATT_CACHE_REFRESH_STATUSES) {
                                    refreshDeviceCache(gatt)
                                }
                                runCatching { gatt.close() }
                            }
                            if (!intentional) {
                                onUnexpectedTempleDrop(wasReady || status != BluetoothGatt.GATT_SUCCESS)
                            }
                        }
                    }
                }

                override fun onServicesDiscovered(gatt: BluetoothGatt, status: Int) {
                    val svcDef = servicesDeferredRef.get() ?: return
                    if (status != BluetoothGatt.GATT_SUCCESS) {
                        svcDef.complete(ConnectAttemptResult(false, "services=$status"))
                        return
                    }
                    val targetService = gatt.getService(EvenG2Protocol.SERVICE_UUID)
                        ?: gatt.services.firstOrNull { svc ->
                            svc.getCharacteristic(EvenG2Protocol.WRITE_CHAR_UUID) != null
                        }
                    val wChar = targetService?.getCharacteristic(EvenG2Protocol.WRITE_CHAR_UUID)
                    val nChar = targetService?.getCharacteristic(EvenG2Protocol.NOTIFY_CHAR_UUID)
                    val audioService = gatt.getService(EvenG2Protocol.AUDIO_SERVICE_UUID)
                        ?: gatt.services.firstOrNull { svc ->
                            svc.getCharacteristic(EvenG2Protocol.AUDIO_NOTIFY_CHAR_UUID) != null
                        }
                    val aChar = audioService?.getCharacteristic(EvenG2Protocol.AUDIO_NOTIFY_CHAR_UUID)
                    if (wChar == null) {
                        if (retriedDiscoveryRef.compareAndSet(false, true)) {
                            Log.w(
                                TAG,
                                "G2 [$sideLabel] passive missing 5401 (services=${gatt.services.size}); refreshing GATT cache",
                            )
                            refreshDeviceCache(gatt)
                            scope.launch {
                                delay(500L)
                                if (gattRef.get() === gatt && !svcDef.isCompleted) {
                                    if (!runCatching { gatt.discoverServices() }.getOrDefault(false)) {
                                        svcDef.complete(ConnectAttemptResult(false, "5401未検出"))
                                    }
                                }
                            }
                            return
                        }
                        svcDef.complete(ConnectAttemptResult(false, "5401未検出"))
                        return
                    }
                    writeChar = wChar
                    discoveredNotifyCharRef.set(nChar)
                    discoveredAudioCharRef.set(aChar)
                    svcDef.complete(ConnectAttemptResult(true))
                }

                override fun onDescriptorWrite(
                    gatt: BluetoothGatt,
                    descriptor: BluetoothGattDescriptor,
                    status: Int,
                ) {
                    Log.i(TAG, "G2 [$sideLabel] passive CCCD written status=$status")
                    cccdDeferredRef.get()?.complete(Unit)
                }

                override fun onMtuChanged(gatt: BluetoothGatt, mtu: Int, status: Int) {
                    Log.i(TAG, "G2 [$sideLabel] passive MTU=$mtu status=$status")
                    mtuDeferredRef.get()?.complete(Unit)
                }

                override fun onPhyUpdate(gatt: BluetoothGatt, txPhy: Int, rxPhy: Int, status: Int) {
                    Log.i(TAG, "G2 [$sideLabel] PHY updated tx=$txPhy rx=$rxPhy status=$status")
                }

                override fun onCharacteristicChanged(
                    gatt: BluetoothGatt,
                    characteristic: BluetoothGattCharacteristic,
                    value: ByteArray,
                ) {
                    handleCharacteristicNotification(characteristic, value)
                }

                @Deprecated("Deprecated in Java")
                override fun onCharacteristicChanged(
                    gatt: BluetoothGatt,
                    characteristic: BluetoothGattCharacteristic,
                ) {
                    @Suppress("DEPRECATION")
                    val raw = characteristic.value
                    handleCharacteristicNotification(characteristic, raw)
                }
            }

            val localGatt = connectGattOn1mPhy(device, autoConnect = true, callback = passiveCallback)
                ?: return false
            gattRef.set(localGatt)
            isPassiveWaiting = true
            Log.i(TAG, "G2 [$sideLabel] persistent passive autoConnect armed on 1M PHY")
            return true
        }

        private suspend fun completePassiveConnection(
            gatt: BluetoothGatt,
            servicesDeferred: CompletableDeferred<ConnectAttemptResult>,
            cccdDeferredRef: AtomicReference<CompletableDeferred<Unit>?>,
            mtuDeferred: CompletableDeferred<Unit>,
            notifyCharProvider: () -> BluetoothGattCharacteristic?,
            audioCharProvider: () -> BluetoothGattCharacteristic?,
        ) {
            val pm = context.getSystemService(PowerManager::class.java)
            val wl = runCatching {
                pm?.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "hermes:g2_passive_up")?.apply {
                    setReferenceCounted(false)
                    acquire(15_000L)
                }
            }.getOrNull()
            try {
                val isBonded = runCatching {
                    device.bondState == BluetoothDevice.BOND_BONDED
                }.getOrDefault(false)
                delay(if (isBonded) 550L else 250L)
                if (gattRef.get() !== gatt) return

                applyInitialLinkParameters(gatt)
                val started = runCatching { gatt.discoverServices() }.getOrDefault(false)
                if (!started) {
                    failPassiveSetup(gatt, "discover開始失敗")
                    return
                }
                val svcResult = withTimeoutOrNull(8_000L) { servicesDeferred.await() }
                    ?: ConnectAttemptResult(false, "passiveサービス探索タイムアウト")
                if (!svcResult.success || gattRef.get() !== gatt) {
                    failPassiveSetup(gatt, svcResult.reason ?: "services失敗")
                    return
                }

                enableNotificationsAndMtu(
                    localGatt = gatt,
                    nChar = notifyCharProvider(),
                    aChar = audioCharProvider(),
                    cccdDeferredRef = cccdDeferredRef,
                    mtuDeferred = mtuDeferred,
                )
                if (writeChar == null || gattRef.get() !== gatt) {
                    failPassiveSetup(gatt, "writeChar消失")
                    return
                }

                val authOk = authenticateSingleTemple(this, isRight = (sideLabel == "R"))
                if (!authOk || gattRef.get() !== gatt) {
                    failPassiveSetup(gatt, "passive認証失敗")
                    return
                }

                lifecycleMutex.withLock {
                    val stillRegistered = (this === rightTemple || this === leftTemple) && gattRef.get() === gatt
                    if (!stillRegistered) return@withLock
                    isReady = true
                    isPassiveWaiting = false
                    lastKeepAliveSentElapsedMs = 0L
                    consecutiveUnackedKeepAlives = 0
                    markLinkActivity()
                    refreshConnectionStateLocked()
                    if (liveUpdateWorker?.isActive != true) {
                        startLiveUpdateWorker()
                    }
                    Log.i(TAG, "G2 [$sideLabel] passive connection authenticated and ready")
                    if (sideLabel == "R" || expectedRightAddress.isBlank()) {
                        syncHardwareDisplayConfigIfEnabledAsync()
                    }
                }
            } finally {
                if (wl != null && wl.isHeld) {
                    runCatching { wl.release() }
                }
            }
        }

        private suspend fun failPassiveSetup(gatt: BluetoothGatt, reason: String) {
            Log.w(TAG, "G2 [$sideLabel] passive setup failed ($reason); tearing down for clean re-arm")
            if (gattRef.get() !== gatt) return
            closeGracefully()
            val stillRegistered = (this === rightTemple || this === leftTemple)
            if (stillRegistered) {
                _disconnectEvents.tryEmit(Unit)
            }
        }

        private fun connectGattOn1mPhy(
            targetDevice: BluetoothDevice,
            autoConnect: Boolean,
            callback: BluetoothGattCallback,
        ): BluetoothGatt? {
            return runCatching {
                targetDevice.connectGatt(
                    context,
                    autoConnect,
                    callback,
                    BluetoothDevice.TRANSPORT_LE,
                    BluetoothDevice.PHY_LE_1M_MASK,
                )
            }.getOrElse {
                runCatching {
                    targetDevice.connectGatt(context, autoConnect, callback, BluetoothDevice.TRANSPORT_LE)
                }.getOrNull()
            }
        }

        private fun applyInitialLinkParameters(gatt: BluetoothGatt) {
            lastLinkActivityAtMs = SystemClock.elapsedRealtime()
            isHighPriority = true
            runCatching { gatt.requestConnectionPriority(BluetoothGatt.CONNECTION_PRIORITY_HIGH) }
            // Even G2 hardware is 1M PHY only (BTSnoop verified: 2M PHY is rejected).
            runCatching {
                gatt.setPreferredPhy(
                    BluetoothDevice.PHY_LE_1M_MASK,
                    BluetoothDevice.PHY_LE_1M_MASK,
                    BluetoothDevice.PHY_OPTION_NO_PREFERRED,
                )
            }
        }

        private suspend fun enableNotificationsAndMtu(
            localGatt: BluetoothGatt,
            nChar: BluetoothGattCharacteristic?,
            aChar: BluetoothGattCharacteristic?,
            cccdDeferredRef: AtomicReference<CompletableDeferred<Unit>?>,
            mtuDeferred: CompletableDeferred<Unit>,
        ) {
            if (nChar != null) {
                enableSingleCharacteristicNotification(localGatt, nChar, cccdDeferredRef)
            }
            if (aChar != null) {
                val subscribed = enableSingleCharacteristicNotification(localGatt, aChar, cccdDeferredRef)
                hasAudioNotify = subscribed
            } else {
                hasAudioNotify = false
            }

            val mtuRequested = runCatching {
                localGatt.requestMtu(EvenG2Protocol.RECOMMENDED_MTU)
            }.getOrDefault(false)
            if (mtuRequested) {
                withTimeoutOrNull(1_500L) { mtuDeferred.await() }
            }
        }

        private suspend fun enableSingleCharacteristicNotification(
            localGatt: BluetoothGatt,
            targetChar: BluetoothGattCharacteristic,
            cccdDeferredRef: AtomicReference<CompletableDeferred<Unit>?>,
        ): Boolean {
            return runCatching {
                val localSet = localGatt.setCharacteristicNotification(targetChar, true)
                val cccd = targetChar.getDescriptor(EvenG2Protocol.CCCD_UUID)
                if (cccd != null) {
                    val cccdWait = CompletableDeferred<Unit>()
                    cccdDeferredRef.set(cccdWait)
                    val props = targetChar.properties
                    val enableVal = if (
                        (props and BluetoothGattCharacteristic.PROPERTY_NOTIFY) == 0 &&
                        (props and BluetoothGattCharacteristic.PROPERTY_INDICATE) != 0
                    ) {
                        BluetoothGattDescriptor.ENABLE_INDICATION_VALUE
                    } else {
                        BluetoothGattDescriptor.ENABLE_NOTIFICATION_VALUE
                    }
                    val started = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                        localGatt.writeDescriptor(cccd, enableVal) == android.bluetooth.BluetoothStatusCodes.SUCCESS
                    } else {
                        @Suppress("DEPRECATION")
                        cccd.value = enableVal
                        @Suppress("DEPRECATION")
                        localGatt.writeDescriptor(cccd)
                    }
                    if (started) {
                        withTimeoutOrNull(1_500L) { cccdWait.await() }
                    }
                    if (cccdDeferredRef.get() === cccdWait) {
                        cccdDeferredRef.set(null)
                    }
                    started || localSet
                } else {
                    localSet
                }
            }.getOrDefault(false)
        }

        private fun handleCharacteristicNotification(
            characteristic: BluetoothGattCharacteristic,
            value: ByteArray?,
        ) {
            recordNotifyReceived()
            if (characteristic.uuid == EvenG2Protocol.AUDIO_NOTIFY_CHAR_UUID && value != null && value.isNotEmpty()) {
                lastLinkActivityAtMs = SystemClock.elapsedRealtime()
                _audioPackets.tryEmit(value.copyOf())
            }
        }

        private fun onUnexpectedTempleDrop(emitEvent: Boolean) {
            val rightStillUp = rightTemple?.isReady == true
            val leftStillUp = leftTemple?.isReady == true
            val commandLensLost = expectedRightAddress.isNotBlank() && !rightStillUp
            if ((commandLensLost || (!leftStillUp && !rightStillUp)) &&
                _connectionState.value is EvenG2ConnectionState.Connected
            ) {
                releaseNotificationWakeLock()
                stopEvenHubHeartbeat()
                evenHubSessionActive = false
                displayOwner = DisplayOwner.NONE
                _connectionState.value = EvenG2ConnectionState.Disconnected
            } else if (_connectionState.value is EvenG2ConnectionState.Connected) {
                _connectionState.value = EvenG2ConnectionState.Connected(
                    leftConnected = leftStillUp,
                    rightConnected = rightStillUp,
                )
            }
            if (emitEvent && (this === rightTemple || this === leftTemple)) {
                _disconnectEvents.tryEmit(Unit)
            }
        }

        private fun recordNotifyReceived() {
            lastNotifyElapsedMs = SystemClock.elapsedRealtime()
            consecutiveUnackedKeepAlives = 0
        }

        fun markKeepAliveSent() {
            lastKeepAliveSentElapsedMs = SystemClock.elapsedRealtime()
        }

        /**
         * Verifies that at least one `0x5402` notify (such as the `80-00` heartbeat ACK) arrived
         * after the previous keep-alive was written. Returns `false` only after 3 consecutive
         * completely unacknowledged rounds (~36s of total firmware silence).
         */
        fun checkPreviousKeepAliveAcked(): Boolean {
            val sentAt = lastKeepAliveSentElapsedMs
            if (sentAt <= 0L) return true
            if (lastNotifyElapsedMs >= sentAt) {
                consecutiveUnackedKeepAlives = 0
                return true
            }
            consecutiveUnackedKeepAlives += 1
            Log.w(
                TAG,
                "G2 [$sideLabel] no 0x5402 notify ACK for previous 80-00 keep-alive (misses=$consecutiveUnackedKeepAlives/$MAX_UNACKED_KEEPALIVES)",
            )
            return consecutiveUnackedKeepAlives < MAX_UNACKED_KEEPALIVES
        }

        /**
         * Clears Android's cached GATT service table via reflection (matching official Even
         * `BleManager.refreshDeviceCache`).
         */
        private fun refreshDeviceCache(gatt: BluetoothGatt): Boolean {
            return runCatching {
                val refreshMethod = gatt.javaClass.getMethod("refresh")
                val ok = refreshMethod.invoke(gatt) as? Boolean ?: false
                Log.i(TAG, "G2 [$sideLabel] gatt.refresh() -> $ok")
                ok
            }.getOrDefault(false)
        }

        fun markLinkActivity() {
            lastLinkActivityAtMs = SystemClock.elapsedRealtime()
            val g = gattRef.get() ?: return
            if (!isReady || isHighPriority) return
            if (runCatching { g.requestConnectionPriority(BluetoothGatt.CONNECTION_PRIORITY_HIGH) }.getOrDefault(false)) {
                isHighPriority = true
            }
        }

        /**
         * Relaxes connection priority from `HIGH` to `BALANCED` once idle for > 10s so the
         * glasses can settle into their preferred low-power interval without extra HCI chatter.
         */
        fun syncAdaptiveLinkPriority() {
            val g = gattRef.get() ?: return
            if (!isReady) return
            val now = SystemClock.elapsedRealtime()
            if (isHighPriority && now - lastLinkActivityAtMs >= HIGH_PRIORITY_IDLE_TIMEOUT_MS) {
                runCatching { g.requestConnectionPriority(BluetoothGatt.CONNECTION_PRIORITY_BALANCED) }
                isHighPriority = false
            }
        }

        fun isSystemConnected(bm: BluetoothManager): Boolean {
            return runCatching {
                bm.getConnectedDevices(BluetoothProfile.GATT)
                    .any { it.address.equals(device.address, ignoreCase = true) }
            }.getOrDefault(false)
        }

        suspend fun writeNoResponseWithRetry(
            data: ByteArray,
            maxAttempts: Int = 5,
            allowUnauthenticated: Boolean = false,
        ): Boolean {
            repeat(maxAttempts) { attempt ->
                if (!isReady && !allowUnauthenticated) return false
                if (writeNoResponse(data, allowUnauthenticated)) return true
                if (attempt < maxAttempts - 1) {
                    delay(20L)
                }
            }
            return false
        }

        fun writeNoResponse(data: ByteArray, allowUnauthenticated: Boolean = false): Boolean {
            val g = gattRef.get() ?: return false
            val ch = writeChar ?: return false
            if (!isReady && !allowUnauthenticated) return false
            return runCatching {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                    g.writeCharacteristic(ch, data, BluetoothGattCharacteristic.WRITE_TYPE_NO_RESPONSE) ==
                        android.bluetooth.BluetoothStatusCodes.SUCCESS
                } else {
                    @Suppress("DEPRECATION")
                    ch.writeType = BluetoothGattCharacteristic.WRITE_TYPE_NO_RESPONSE
                    @Suppress("DEPRECATION")
                    ch.value = data
                    @Suppress("DEPRECATION")
                    g.writeCharacteristic(ch)
                }
            }.getOrDefault(false)
        }

        /**
         * Gracefully disconnects first and waits briefly for `onConnectionStateChange(STATE_DISCONNECTED)`
         * before calling `gatt.close()`, ensuring Android transmits `LL_TERMINATE_IND` so Even G2
         * releases the connection slot and resumes advertising immediately.
         */
        suspend fun closeGracefully() {
            closingIntentionally = true
            passiveSetupJob?.cancel()
            passiveSetupJob = null
            isReady = false
            hasAudioNotify = false
            isPassiveWaiting = false
            isHighPriority = false
            lastKeepAliveSentElapsedMs = 0L
            consecutiveUnackedKeepAlives = 0
            val g = gattRef.get() ?: return
            val waitDisc = CompletableDeferred<Unit>()
            disconnectedDeferred = waitDisc
            runCatching { g.disconnect() }
            withTimeoutOrNull(500L) { waitDisc.await() }
            if (disconnectedDeferred === waitDisc) {
                disconnectedDeferred = null
            }
            if (gattRef.compareAndSet(g, null)) {
                writeChar = null
                runCatching { g.close() }
            }
        }

        fun closeImmediately() {
            closingIntentionally = true
            passiveSetupJob?.cancel()
            passiveSetupJob = null
            isReady = false
            hasAudioNotify = false
            isPassiveWaiting = false
            isHighPriority = false
            lastKeepAliveSentElapsedMs = 0L
            consecutiveUnackedKeepAlives = 0
            disconnectedDeferred?.complete(Unit)
            disconnectedDeferred = null
            val g = gattRef.getAndSet(null)
            writeChar = null
            if (g != null) {
                runCatching {
                    g.disconnect()
                    g.close()
                }
            }
        }
    }

    companion object {
        private const val TAG = "EvenG2BleManager"
        private const val MAX_PENDING_NOTIFICATIONS = 5
        private const val HIGH_PRIORITY_IDLE_TIMEOUT_MS = 10_000L
        private const val MAX_UNACKED_KEEPALIVES = 3
        private val GATT_CACHE_REFRESH_STATUSES = setOf(5, 8, 12, 15, 133)

        fun parseG2DeviceName(name: String): Pair<String, Char>? {
            val trimmed = name.trim()
            if (!trimmed.contains("G2", ignoreCase = true)) return null

            val parts = trimmed.split('_')
            if (parts.size >= 4) {
                val side = parts[2].uppercase().firstOrNull()
                if (side == 'L' || side == 'R') {
                    return parts[1] to side
                }
            }
            if (parts.size == 3) {
                val side = parts[1].uppercase().firstOrNull()
                if (side == 'L' || side == 'R') {
                    return "00" to side
                }
            }
            val sideRegex = Regex("""(?:^|[\s_-])([LR])(?:$|[\s_-])""", RegexOption.IGNORE_CASE)
            val match = sideRegex.find(trimmed)
            if (match != null) {
                val side = match.groupValues[1].uppercase().first()
                return "00" to side
            }
            return null
        }
    }
}
