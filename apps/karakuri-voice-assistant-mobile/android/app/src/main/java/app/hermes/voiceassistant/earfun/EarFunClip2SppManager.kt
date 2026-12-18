package app.hermes.voiceassistant.earfun

import android.Manifest
import android.annotation.SuppressLint
import android.bluetooth.BluetoothAdapter
import android.bluetooth.BluetoothDevice
import android.bluetooth.BluetoothHeadset
import android.bluetooth.BluetoothManager
import android.bluetooth.BluetoothProfile
import android.bluetooth.BluetoothSocket
import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import android.os.SystemClock
import android.util.Log
import androidx.core.content.ContextCompat
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.coroutineScope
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
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import java.io.IOException
import java.util.concurrent.atomic.AtomicLong

sealed interface EarFunConnectionState {
    data object Disconnected : EarFunConnectionState
    data object Connecting : EarFunConnectionState
    data class Connected(
        val deviceName: String,
        val firmwareVersion: String = "",
    ) : EarFunConnectionState
    data class Error(val message: String) : EarFunConnectionState
}

data class BondedBluetoothDevice(
    val name: String,
    val address: String,
    val isLikelyEarFun: Boolean,
)

data class EarFunDiagnosticsSnapshot(
    val connected: Boolean,
    val deviceName: String,
    val firmwareVersion: String,
    val originalButtonConfigHex: String,
    val appliedButtonConfigHex: String,
    val wantDisableSingleTapMusic: Boolean,
    val wantDisableLeft: Boolean,
    val wantDisableRight: Boolean,
    val didModifyButtonConfig: Boolean,
    val leftTapCount: Int,
    val rightTapCount: Int,
    val lastTapSide: String,
    val lastTapAgeMs: Long?,
    val recentRxFrames: List<String>,
    val recentRawHex: List<String>,
    val recentTxFrames: List<String>,
)

/**
 * Manages the Bluetooth Classic SPP (RFCOMM) connection to EarFun Clip 2 (CW200)
 * for single-tap notifications (`CMD 23 65`) and optional single-tap button override (`20 70`/`20 75`),
 * plus best-effort HFP `stopVoiceRecognition` cleanup after `VOICE_COMMAND`.
 */
class EarFunClip2SppManager(private val context: Context) {

    private val bluetoothManager = context.getSystemService(Context.BLUETOOTH_SERVICE) as? BluetoothManager
    private val bluetoothAdapter: BluetoothAdapter? get() = bluetoothManager?.adapter

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val socketMutex = Mutex()
    private val lifecycleMutex = Mutex()
    private val connectionGeneration = AtomicLong(0L)

    private val _connectionState = MutableStateFlow<EarFunConnectionState>(EarFunConnectionState.Disconnected)
    val connectionState: StateFlow<EarFunConnectionState> = _connectionState.asStateFlow()

    private val _tapEvents = MutableSharedFlow<EarFunTapSide>(extraBufferCapacity = 16)
    val tapEvents: SharedFlow<EarFunTapSide> = _tapEvents.asSharedFlow()

    private val _disconnectEvents = MutableSharedFlow<Unit>(extraBufferCapacity = 4)
    val disconnectEvents: SharedFlow<Unit> = _disconnectEvents.asSharedFlow()

    private val _debugSummary = MutableStateFlow("")
    val debugSummary: StateFlow<String> = _debugSummary.asStateFlow()

    private val diagLock = Any()
    private val recentRxFrames = ArrayDeque<String>()
    private val recentRawHex = ArrayDeque<String>()
    private val recentTxFrames = ArrayDeque<String>()

    @Volatile
    private var appliedButtonConfig: ByteArray? = null

    @Volatile
    private var leftTapCount: Int = 0

    @Volatile
    private var rightTapCount: Int = 0

    @Volatile
    private var lastTapSideName: String = ""

    @Volatile
    private var socket: BluetoothSocket? = null

    @Volatile
    private var connectedAddress: String = ""

    @Volatile
    private var lastTargetAddress: String = ""

    @Volatile
    private var connectedDeviceName: String = ""

    @Volatile
    private var firmwareVersion: String = ""

    @Volatile
    private var savedOriginalButtonConfig: ByteArray? = null

    @Volatile
    private var didModifyButtonConfig: Boolean = false

    @Volatile
    private var appliedDisableLeft: Boolean = false

    @Volatile
    private var appliedDisableRight: Boolean = false

    @Volatile
    private var wantDisableSingleTapMusic: Boolean = false

    @Volatile
    private var wantDisableLeft: Boolean = false

    @Volatile
    private var wantDisableRight: Boolean = false

    @Volatile
    private var lastTapElapsedMs: Long = 0L

    @Volatile
    private var lastRxElapsedMs: Long = 0L

    @Volatile
    private var probeReplyDeferred: CompletableDeferred<Unit>? = null

    private var readerJob: Job? = null

    val isConnected: Boolean
        get() = _connectionState.value is EarFunConnectionState.Connected && socket?.isConnected == true

    fun hasBluetoothConnectPermission(): Boolean {
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            ContextCompat.checkSelfPermission(
                context,
                Manifest.permission.BLUETOOTH_CONNECT,
            ) == PackageManager.PERMISSION_GRANTED
        } else {
            true
        }
    }

    @SuppressLint("MissingPermission")
    fun getBondedClassicDevices(): List<BondedBluetoothDevice> {
        if (!hasBluetoothConnectPermission()) return emptyList()
        val adapter = bluetoothAdapter ?: return emptyList()
        val bonded = runCatching { adapter.bondedDevices }.getOrNull() ?: return emptyList()

        return bonded.mapNotNull { dev ->
            val addr = dev.address?.takeIf { it.isNotBlank() } ?: return@mapNotNull null
            val name = runCatching { dev.name }.getOrNull().orEmpty().ifBlank { addr }
            val lower = name.lowercase()
            // Exclude Even G2 BLE-only lenses from classic headset picker
            if (lower.startsWith("even g2")) return@mapNotNull null
            val isLikely = lower.contains("earfun") || lower.contains("clip") || lower.contains("cw200")
            BondedBluetoothDevice(
                name = name,
                address = addr,
                isLikelyEarFun = isLikely,
            )
        }.sortedWith(
            compareByDescending<BondedBluetoothDevice> { it.isLikelyEarFun }
                .thenBy { it.name.lowercase() },
        )
    }

    @SuppressLint("MissingPermission")
    suspend fun connect(
        address: String,
        disableSingleTapMusic: Boolean,
        disableLeftTap: Boolean,
        disableRightTap: Boolean,
    ): Boolean = withContext(Dispatchers.IO) {
        lifecycleMutex.withLock {
            val cleanAddress = address.trim()
            if (cleanAddress.isBlank()) {
                _connectionState.value = EarFunConnectionState.Error("EarFun デバイスが未選択です")
                return@withLock false
            }
            if (!hasBluetoothConnectPermission()) {
                _connectionState.value = EarFunConnectionState.Error("Bluetooth 接続権限が必要です")
                return@withLock false
            }
            val adapter = bluetoothAdapter
            if (adapter == null || !adapter.isEnabled) {
                _connectionState.value = EarFunConnectionState.Error("Bluetooth がオフです")
                return@withLock false
            }

            lastTargetAddress = cleanAddress

            // Already connected to the same device -> just reconcile button config if needed
            if (isConnected && connectedAddress.equals(cleanAddress, ignoreCase = true)) {
                updateSingleTapMusicConfig(disableSingleTapMusic, disableLeftTap, disableRightTap)
                return@withLock true
            }

            val myGen = connectionGeneration.incrementAndGet()
            disconnectLocked(restoreButtonConfig = false)

            _connectionState.value = EarFunConnectionState.Connecting
            wantDisableSingleTapMusic = disableSingleTapMusic
            wantDisableLeft = disableLeftTap
            wantDisableRight = disableRightTap
            savedOriginalButtonConfig = null
            appliedButtonConfig = null
            didModifyButtonConfig = false
            firmwareVersion = ""

            val device: BluetoothDevice = try {
                adapter.getRemoteDevice(cleanAddress)
            } catch (e: Exception) {
                _connectionState.value = EarFunConnectionState.Error("無効な Bluetooth アドレスです")
                return@withLock false
            }

            val devName = runCatching { device.name }.getOrNull().orEmpty().ifBlank { cleanAddress }
            val activeSocket = connectSocketWithTimeout(CONNECT_ATTEMPT_TIMEOUT_MS) {
                device.createRfcommSocketToServiceRecord(EarFunClip2Protocol.SPP_UUID)
            } ?: run {
                Log.w(TAG, "Secure SPP connect failed or timed out; trying insecure SPP")
                connectSocketWithTimeout(CONNECT_ATTEMPT_TIMEOUT_MS) {
                    device.createInsecureRfcommSocketToServiceRecord(EarFunClip2Protocol.SPP_UUID)
                }
            }

            if (activeSocket == null) {
                _connectionState.value = EarFunConnectionState.Error(
                    "SPP 接続できません（EarFun 公式アプリが開いている場合は終了してください）",
                )
                return@withLock false
            }

            if (connectionGeneration.get() != myGen) {
                runCatching { activeSocket.close() }
                return@withLock false
            }

            socket = activeSocket
            connectedAddress = cleanAddress
            connectedDeviceName = devName
            _connectionState.value = EarFunConnectionState.Connected(deviceName = devName)

            startReaderLoop(activeSocket)

            // Small settle pause, then query version + button config + enable single-tap notifications (0x11)
            delay(120L)
            sendFrameWithHardTimeout(activeSocket, EarFunClip2Protocol.buildVersionFrame(), PROBE_TIMEOUT_MS)
            delay(80L)
            sendFrameWithHardTimeout(activeSocket, EarFunClip2Protocol.buildReadButtonConfigFrame(), PROBE_TIMEOUT_MS)
            delay(80L)
            // Confirmed working on CW200_20260803_v0.3.2: enable both L+R tap events (0x11) and filter by settings
            val enabledOk = sendFrameWithHardTimeout(
                activeSocket,
                EarFunClip2Protocol.buildSetTapNotifyFrame(EarFunClip2Protocol.TAP_MASK_BOTH),
                PROBE_TIMEOUT_MS,
            )
            if (!enabledOk || connectionGeneration.get() != myGen) {
                disconnectLocked(restoreButtonConfig = false)
                if (!enabledOk) {
                    _connectionState.value = EarFunConnectionState.Error("タップ通知の有効化に失敗しました")
                }
                return@withLock false
            }

            true
        }
    }

    @SuppressLint("MissingPermission")
    private suspend fun connectSocketWithTimeout(
        timeoutMs: Long,
        createSocket: () -> BluetoothSocket,
    ): BluetoothSocket? = coroutineScope {
        val sock = runCatching { createSocket() }.getOrNull() ?: return@coroutineScope null
        val closer = launch(Dispatchers.IO) {
            delay(timeoutMs)
            Log.w(TAG, "RFCOMM connect timed out after ${timeoutMs}ms; forcing socket close")
            runCatching { sock.close() }
        }
        try {
            sock.connect()
            closer.cancel()
            sock
        } catch (e: Exception) {
            closer.cancel()
            Log.w(TAG, "RFCOMM connect failed (${e.javaClass.simpleName})")
            runCatching { sock.close() }
            null
        }
    }

    suspend fun updateSingleTapMusicConfig(
        disableSingleTapMusic: Boolean,
        disableLeftTap: Boolean,
        disableRightTap: Boolean,
    ) {
        wantDisableSingleTapMusic = disableSingleTapMusic
        wantDisableLeft = disableLeftTap
        wantDisableRight = disableRightTap
        if (!isConnected) return

        val original = savedOriginalButtonConfig
        if (original != null) {
            reconcileButtonConfig(original)
        } else {
            sendFrameLocked(EarFunClip2Protocol.buildReadButtonConfigFrame())
        }
    }

    private suspend fun reconcileButtonConfig(original: ByteArray) {
        val desired = EarFunClip2Protocol.buildEffectiveButtonConfig(
            original12 = original,
            disableSingleTapMusic = wantDisableSingleTapMusic,
            activeLeft = wantDisableLeft,
            activeRight = wantDisableRight,
        )
        val current = appliedButtonConfig ?: original
        if (desired.contentEquals(current)) return

        if (sendFrameLocked(EarFunClip2Protocol.buildWriteButtonConfigFrame(desired))) {
            val isRestored = desired.contentEquals(original)
            appliedButtonConfig = if (isRestored) null else desired.copyOf()
            didModifyButtonConfig = !isRestored
            appliedDisableLeft = wantDisableLeft
            appliedDisableRight = wantDisableRight
            delay(60L)
            sendFrameLocked(EarFunClip2Protocol.buildSetTapNotifyFrame(EarFunClip2Protocol.TAP_MASK_BOTH))
            refreshDebugSummary()
        }
    }

    /**
     * Actively probes the RFCOMM link with a harmless version read (`10 10`) and waits for
     * a reply frame so zombie Bluetooth Classic sockets (where `socket.isConnected` stays true
     * after sleep/case-cycle) are detected and torn down immediately without blocking on dead writes.
     * Also re-asserts tap notifications (`23 60 01 11`) in case the earbuds reset volatile state.
     */
    suspend fun probeHealthAndRefreshTapNotify(): Boolean {
        val activeSocket = socket
        if (!isConnected || activeSocket == null) return false
        val deferred = CompletableDeferred<Unit>()
        probeReplyDeferred = deferred
        val sent = sendFrameWithHardTimeout(activeSocket, EarFunClip2Protocol.buildVersionFrame(), PROBE_TIMEOUT_MS)
        if (!sent) {
            probeReplyDeferred = null
            Log.w(TAG, "EarFun SPP probe write failed or timed out; closing zombie socket")
            runCatching { activeSocket.close() }
            disconnect(restoreButtonConfig = false)
            return false
        }
        val gotReply = withTimeoutOrNull(PROBE_TIMEOUT_MS) { deferred.await() } != null
        if (probeReplyDeferred === deferred) {
            probeReplyDeferred = null
        }
        if (!gotReply) {
            Log.w(TAG, "EarFun SPP probe timed out; closing zombie socket")
            runCatching { activeSocket.close() }
            disconnect(restoreButtonConfig = false)
            return false
        }
        // Re-assert tap notifications silently in case earbuds reset volatile state
        val refreshed = sendFrameWithHardTimeout(
            activeSocket,
            EarFunClip2Protocol.buildSetTapNotifyFrame(EarFunClip2Protocol.TAP_MASK_BOTH),
            PROBE_TIMEOUT_MS,
        )
        if (!refreshed) {
            Log.w(TAG, "EarFun SPP tap-notify refresh failed; closing socket")
            runCatching { activeSocket.close() }
            disconnect(restoreButtonConfig = false)
            return false
        }
        return true
    }

    /**
     * Writes an RFCOMM frame while running a parallel watchdog that forcibly closes [activeSocket]
     * if the blocking native `outputStream.write()` hangs beyond [timeoutMs].
     */
    private suspend fun sendFrameWithHardTimeout(
        activeSocket: BluetoothSocket,
        frame: ByteArray,
        timeoutMs: Long,
    ): Boolean = coroutineScope {
        val watchdog = launch(Dispatchers.IO) {
            delay(timeoutMs)
            Log.w(TAG, "EarFun SPP write stalled for ${timeoutMs}ms; forcing socket close")
            runCatching { activeSocket.close() }
        }
        try {
            sendFrameLocked(frame)
        } finally {
            watchdog.cancel()
        }
    }

    fun onAclDisconnected(address: String) {
        if (address.isBlank()) return
        scope.launch {
            handleAclDisconnected(address)
        }
    }

    /**
     * Synchronized ACL disconnect handler: immediately closes the RFCOMM socket (unblocking any
     * stuck read/write) and completes teardown under [lifecycleMutex] before returning.
     */
    suspend fun handleAclDisconnected(address: String): Boolean {
        if (address.isBlank()) return false
        val matchesConnected = connectedAddress.equals(address, ignoreCase = true)
        val matchesTarget = lastTargetAddress.equals(address, ignoreCase = true)
        if (!matchesConnected && !matchesTarget) return false
        Log.i(TAG, "ACL disconnected for EarFun Clip 2; closing SPP socket")
        // Close socket immediately so any blocked read/write unblocks before acquiring lifecycleMutex
        runCatching { socket?.close() }
        disconnect(restoreButtonConfig = false)
        return true
    }

    fun disconnectAsync(restoreButtonConfig: Boolean = true) {
        connectionGeneration.incrementAndGet()
        if (!restoreButtonConfig) {
            runCatching { socket?.close() }
        }
        scope.launch {
            lifecycleMutex.withLock {
                disconnectLocked(restoreButtonConfig)
            }
        }
    }

    suspend fun disconnect(restoreButtonConfig: Boolean = true) {
        connectionGeneration.incrementAndGet()
        if (!restoreButtonConfig) {
            runCatching { socket?.close() }
        }
        lifecycleMutex.withLock {
            disconnectLocked(restoreButtonConfig)
        }
    }

    private suspend fun disconnectLocked(restoreButtonConfig: Boolean) {
        val activeSocket = socket
        // Only attempt graceful RFCOMM writes on intentional disconnect;
        // on abnormal teardown (ACL drop / probe timeout), close immediately without touching socketMutex.
        if (restoreButtonConfig && activeSocket != null && activeSocket.isConnected) {
            withTimeoutOrNull(1_500L) {
                runCatching {
                    sendFrameLocked(EarFunClip2Protocol.buildSetTapNotifyFrame(EarFunClip2Protocol.TAP_MASK_OFF))
                    delay(60L)
                    val original = savedOriginalButtonConfig
                    if (didModifyButtonConfig && original != null) {
                        sendFrameLocked(EarFunClip2Protocol.buildWriteButtonConfigFrame(original))
                        delay(60L)
                    }
                }
            }
        }
        didModifyButtonConfig = false
        appliedButtonConfig = null
        appliedDisableLeft = false
        appliedDisableRight = false
        probeReplyDeferred = null
        readerJob?.cancel()
        readerJob = null
        socket = null
        connectedAddress = ""
        runCatching { activeSocket?.close() }
        if (_connectionState.value !is EarFunConnectionState.Error) {
            _connectionState.value = EarFunConnectionState.Disconnected
        }
    }

    private fun startReaderLoop(activeSocket: BluetoothSocket) {
        readerJob?.cancel()
        readerJob = scope.launch {
            val parser = EarFunFrameParser()
            val buf = ByteArray(256)
            try {
                val input = activeSocket.inputStream
                while (isActive && socket === activeSocket) {
                    val count = input.read(buf)
                    if (count < 0) break
                    if (count == 0) continue

                    val frames = parser.feed(buf, count)
                    val onlyVersionFrames = frames.isNotEmpty() && frames.all {
                        it.cmd1 == EarFunClip2Protocol.CMD_VERSION_1 &&
                            it.cmd2 == EarFunClip2Protocol.CMD_VERSION_2
                    }
                    if (!onlyVersionFrames) {
                        recordRawChunk(buf, count)
                    }
                    for (frame in frames) {
                        handleIncomingFrame(frame)
                    }
                }
            } catch (e: IOException) {
                Log.i(TAG, "EarFun SPP stream closed (${e.javaClass.simpleName})")
            } catch (e: Exception) {
                Log.w(TAG, "EarFun SPP reader error (${e.javaClass.simpleName})")
            } finally {
                if (socket === activeSocket) {
                    socket = null
                    connectedAddress = ""
                    didModifyButtonConfig = false
                    runCatching { activeSocket.close() }
                    _connectionState.value = EarFunConnectionState.Disconnected
                    _disconnectEvents.tryEmit(Unit)
                }
            }
        }
    }

    private suspend fun handleIncomingFrame(frame: EarFunFrame) {
        lastRxElapsedMs = SystemClock.elapsedRealtime()
        probeReplyDeferred?.complete(Unit)

        val isVersionFrame = frame.cmd1 == EarFunClip2Protocol.CMD_VERSION_1 &&
            frame.cmd2 == EarFunClip2Protocol.CMD_VERSION_2
        if (!isVersionFrame) {
            recordRxFrame(frame)
        }

        EarFunClip2Protocol.parseVersion(frame)?.let { ver ->
            firmwareVersion = ver
            if (_connectionState.value is EarFunConnectionState.Connected) {
                _connectionState.value = EarFunConnectionState.Connected(
                    deviceName = connectedDeviceName,
                    firmwareVersion = ver,
                )
            }
            return
        }

        EarFunClip2Protocol.parseButtonConfig(frame)?.let { config12 ->
            if (savedOriginalButtonConfig == null) {
                savedOriginalButtonConfig = config12
                reconcileButtonConfig(config12)
            }
            refreshDebugSummary()
            return
        }

        EarFunClip2Protocol.parseTapEvent(frame)?.let { side ->
            val now = SystemClock.elapsedRealtime()
            if (now - lastTapElapsedMs >= TAP_DEBOUNCE_MS) {
                lastTapElapsedMs = now
                lastTapSideName = side.name
                if (side == EarFunTapSide.LEFT) leftTapCount += 1 else rightTapCount += 1
                refreshDebugSummary()
                _tapEvents.tryEmit(side)
            }
        }
    }

    fun getDiagnosticsSnapshot(): EarFunDiagnosticsSnapshot {
        val now = SystemClock.elapsedRealtime()
        val lastTapAge = if (lastTapElapsedMs > 0L) (now - lastTapElapsedMs).coerceAtLeast(0L) else null
        return synchronized(diagLock) {
            EarFunDiagnosticsSnapshot(
                connected = isConnected,
                deviceName = connectedDeviceName,
                firmwareVersion = firmwareVersion,
                originalButtonConfigHex = savedOriginalButtonConfig?.let { toHex(it, it.size) }.orEmpty(),
                appliedButtonConfigHex = appliedButtonConfig?.let { toHex(it, it.size) }.orEmpty(),
                wantDisableSingleTapMusic = wantDisableSingleTapMusic,
                wantDisableLeft = wantDisableLeft,
                wantDisableRight = wantDisableRight,
                didModifyButtonConfig = didModifyButtonConfig,
                leftTapCount = leftTapCount,
                rightTapCount = rightTapCount,
                lastTapSide = lastTapSideName,
                lastTapAgeMs = lastTapAge,
                recentRxFrames = recentRxFrames.toList(),
                recentRawHex = recentRawHex.toList(),
                recentTxFrames = recentTxFrames.toList(),
            )
        }
    }

    private fun recordRxFrame(frame: EarFunFrame) {
        val payloadHex = toHex(frame.payload, frame.payload.size)
        val entry = "%02X %02X [%d]%s".format(
            frame.cmd1 and 0xFF,
            frame.cmd2 and 0xFF,
            frame.payload.size,
            if (payloadHex.isNotEmpty()) " $payloadHex" else "",
        )
        synchronized(diagLock) {
            if (recentRxFrames.size >= 16) recentRxFrames.removeFirst()
            recentRxFrames.addLast(entry)
        }
        refreshDebugSummary()
    }

    private fun recordRawChunk(buf: ByteArray, count: Int) {
        val hex = toHex(buf, count.coerceAtMost(32))
        synchronized(diagLock) {
            if (recentRawHex.size >= 12) recentRawHex.removeFirst()
            recentRawHex.addLast(hex)
        }
        refreshDebugSummary()
    }

    private fun recordTxFrame(frame: ByteArray) {
        if (frame.size >= 3 &&
            (frame[1].toInt() and 0xFF) == EarFunClip2Protocol.CMD_VERSION_1 &&
            (frame[2].toInt() and 0xFF) == EarFunClip2Protocol.CMD_VERSION_2
        ) {
            return
        }
        val hex = toHex(frame, frame.size)
        synchronized(diagLock) {
            if (recentTxFrames.size >= 12) recentTxFrames.removeFirst()
            recentTxFrames.addLast(hex)
        }
    }

    private fun refreshDebugSummary() {
        val lastRx = synchronized(diagLock) {
            recentRxFrames.lastOrNull() ?: recentRawHex.lastOrNull()
        }.orEmpty()
        _debugSummary.value = buildString {
            append("L:$leftTapCount / R:$rightTapCount")
            if (lastRx.isNotBlank()) {
                append(" · RX: $lastRx")
            }
        }
    }

    private fun toHex(bytes: ByteArray, length: Int): String {
        if (length <= 0) return ""
        val sb = StringBuilder(length * 3)
        for (i in 0 until length) {
            if (i > 0) sb.append(' ')
            sb.append("%02X".format(bytes[i].toInt() and 0xFF))
        }
        return sb.toString()
    }

    private suspend fun sendFrameLocked(frame: ByteArray): Boolean = socketMutex.withLock {
        val activeSocket = socket ?: return false
        if (!activeSocket.isConnected) return false
        return try {
            activeSocket.outputStream.write(frame)
            activeSocket.outputStream.flush()
            recordTxFrame(frame)
            true
        } catch (e: Exception) {
            Log.w(TAG, "EarFun SPP write failed (${e.javaClass.simpleName})")
            false
        }
    }

    /**
     * Best-effort HFP voice recognition release after `ACTION_VOICE_COMMAND` so the earbuds
     * do not stay stuck in active VR mode (which could turn the next long-press into AT+BVRA=0).
     */
    @SuppressLint("MissingPermission")
    fun stopHfpVoiceRecognitionBestEffort(preferredAddress: String = "") {
        if (!hasBluetoothConnectPermission()) return
        val adapter = bluetoothAdapter ?: return
        if (!adapter.isEnabled) return

        runCatching {
            adapter.getProfileProxy(
                context,
                object : BluetoothProfile.ServiceListener {
                    override fun onServiceConnected(profile: Int, proxy: BluetoothProfile) {
                        val headset = proxy as? BluetoothHeadset
                        if (headset != null) {
                            runCatching {
                                val devices = headset.connectedDevices.orEmpty()
                                val targets = if (preferredAddress.isNotBlank()) {
                                    val exact = devices.filter { it.address.equals(preferredAddress, ignoreCase = true) }
                                    exact.ifEmpty { devices }
                                } else {
                                    devices
                                }
                                for (dev in targets) {
                                    runCatching { headset.stopVoiceRecognition(dev) }
                                }
                            }
                        }
                        runCatching { adapter.closeProfileProxy(BluetoothProfile.HEADSET, proxy) }
                    }

                    override fun onServiceDisconnected(profile: Int) = Unit
                },
                BluetoothProfile.HEADSET,
            )
        }
    }

    companion object {
        private const val TAG = "EarFunClip2Spp"
        private const val TAP_DEBOUNCE_MS = 650L
        private const val PROBE_TIMEOUT_MS = 4_000L
        private const val CONNECT_ATTEMPT_TIMEOUT_MS = 9_000L
    }
}
