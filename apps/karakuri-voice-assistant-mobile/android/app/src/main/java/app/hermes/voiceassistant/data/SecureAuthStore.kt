package app.hermes.voiceassistant.data

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import android.util.Log
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

@Serializable
enum class AuthMode {
    NONE,
    API_TOKEN,
    NATIVE_PKCE,
    COOKIE_SESSION,
    SESSION_TOKEN,
}

@Serializable
data class MobileOAuthSession(
    val accessToken: String,
    val refreshToken: String? = null,
    val expiresAt: Long = 0L,
    val provider: String = "",
    val userId: String = "",
    val baseUrl: String = "",
    val tokenId: String? = null,
)

@Serializable
data class StoredAuthState(
    val baseUrl: String = "",
    val authMode: AuthMode = AuthMode.NONE,
    val cloudflareCookies: Map<String, String> = emptyMap(),
    val hermesCookies: Map<String, String> = emptyMap(),
    val oauthSession: MobileOAuthSession? = null,
    val sessionToken: String? = null,
    val userLabel: String? = null,
    val cfAccessClientId: String? = null,
    val cfAccessClientSecret: String? = null,
    val companionBridgeToken: String? = null,
    val apiToken: String? = null,
) {
    val hasCloudflareCookie: Boolean
        get() = cloudflareCookies.isNotEmpty()

    val hasCloudflareServiceToken: Boolean
        get() = !cfAccessClientId.isNullOrBlank() && !cfAccessClientSecret.isNullOrBlank()

    val hasHermesCredentials: Boolean
        get() = when (authMode) {
            AuthMode.API_TOKEN -> !apiToken.isNullOrBlank()
            AuthMode.NATIVE_PKCE -> oauthSession?.accessToken?.isNotBlank() == true
            AuthMode.COOKIE_SESSION -> hermesCookies.isNotEmpty()
            AuthMode.SESSION_TOKEN -> !sessionToken.isNullOrBlank()
            AuthMode.NONE -> !apiToken.isNullOrBlank() || hasCloudflareCookie || hasCloudflareServiceToken
        }

    fun combinedCookieHeader(): String? {
        val merged = LinkedHashMap<String, String>()
        merged.putAll(cloudflareCookies)
        merged.putAll(hermesCookies)
        if (merged.isEmpty()) return null
        return merged.entries.joinToString("; ") { "${it.key}=${it.value}" }
    }
}

class SecureAuthStore(context: Context) {

    private val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
    private val json = Json {
        ignoreUnknownKeys = true
        encodeDefaults = true
    }

    private val _stateFlow = MutableStateFlow(loadState())
    val stateFlow: StateFlow<StoredAuthState> = _stateFlow.asStateFlow()

    val currentState: StoredAuthState
        get() = _stateFlow.value

    @Synchronized
    fun update(transform: (StoredAuthState) -> StoredAuthState): StoredAuthState {
        val updated = transform(_stateFlow.value)
        saveState(updated)
        _stateFlow.value = updated
        return updated
    }

    @Synchronized
    fun clear() {
        prefs.edit().remove(KEY_PAYLOAD).apply()
        _stateFlow.value = StoredAuthState()
    }

    private fun loadState(): StoredAuthState {
        val raw = prefs.getString(KEY_PAYLOAD, null) ?: return StoredAuthState()
        return try {
            val plaintext = decrypt(raw)
            json.decodeFromString<StoredAuthState>(plaintext)
        } catch (e: Exception) {
            Log.w(TAG, "Failed to decrypt stored auth state, resetting", e)
            prefs.edit().remove(KEY_PAYLOAD).apply()
            StoredAuthState()
        }
    }

    private fun saveState(state: StoredAuthState) {
        try {
            val plaintext = json.encodeToString(state)
            val encrypted = encrypt(plaintext)
            prefs.edit().putString(KEY_PAYLOAD, encrypted).commit()
        } catch (e: Exception) {
            Log.e(TAG, "Failed to save encrypted auth state", e)
        }
    }

    private fun getOrCreateKey(): SecretKey {
        val ks = KeyStore.getInstance(KEYSTORE_PROVIDER).apply { load(null) }
        val existing = ks.getKey(KEY_ALIAS, null) as? SecretKey
        if (existing != null) return existing

        val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE_PROVIDER)
        val spec = KeyGenParameterSpec.Builder(
            KEY_ALIAS,
            KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT,
        )
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256)
            .build()
        generator.init(spec)
        return generator.generateKey()
    }

    private fun encrypt(plaintext: String): String {
        val cipher = Cipher.getInstance(TRANSFORMATION)
        cipher.init(Cipher.ENCRYPT_MODE, getOrCreateKey())
        val iv = cipher.iv
        val ciphertext = cipher.doFinal(plaintext.toByteArray(Charsets.UTF_8))
        val combined = ByteArray(1 + iv.size + ciphertext.size)
        combined[0] = iv.size.toByte()
        System.arraycopy(iv, 0, combined, 1, iv.size)
        System.arraycopy(ciphertext, 0, combined, 1 + iv.size, ciphertext.size)
        return Base64.encodeToString(combined, Base64.NO_WRAP)
    }

    private fun decrypt(encoded: String): String {
        val combined = Base64.decode(encoded, Base64.NO_WRAP)
        val ivLen = combined[0].toInt() and 0xFF
        val iv = combined.copyOfRange(1, 1 + ivLen)
        val ciphertext = combined.copyOfRange(1 + ivLen, combined.size)
        val cipher = Cipher.getInstance(TRANSFORMATION)
        cipher.init(Cipher.DECRYPT_MODE, getOrCreateKey(), GCMParameterSpec(128, iv))
        val plainBytes = cipher.doFinal(ciphertext)
        return String(plainBytes, Charsets.UTF_8)
    }

    companion object {
        private const val TAG = "SecureAuthStore"
        private const val PREFS_NAME = "hermes_secure_auth"
        private const val KEY_PAYLOAD = "auth_state_gcm"
        private const val KEYSTORE_PROVIDER = "AndroidKeyStore"
        private const val KEY_ALIAS = "hermes_voice_auth_key_v1"
        private const val TRANSFORMATION = "AES/GCM/NoPadding"
    }
}
