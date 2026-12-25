package app.hermes.voiceassistant.accessibility

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import android.util.Log
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * ロックの解除に使う PIN かパスワード。この端末の Keystore の鍵で暗号化する。
 * 設定の控え・記録・Bridge には渡さず、画面にも出さない。
 */
class UnlockSecretStore(context: Context) {
    private val prefs = context.getSharedPreferences("android_tool_unlock", Context.MODE_PRIVATE)

    val hasSecret: Boolean get() = prefs.contains(KEY_SECRET)

    /** 前に失敗した。続けて間違えて締め出されないよう、ユーザーが自分で解除するまで試さない */
    var blocked: Boolean
        get() = prefs.getBoolean(KEY_BLOCKED, false)
        set(value) {
            // 入力の直前に落ちても残るよう、書き終わるのを待つ
            prefs.edit().putBoolean(KEY_BLOCKED, value).commit()
        }

    /** 空なら消す。保存できなければ false */
    fun save(secret: String): Boolean = try {
        val editor = prefs.edit().remove(KEY_BLOCKED)
        if (secret.isEmpty()) editor.remove(KEY_SECRET) else editor.putString(KEY_SECRET, encrypt(secret))
        editor.commit()
    } catch (e: Exception) {
        Log.e(TAG, "unlock secret not saved: ${e.javaClass.simpleName}")
        false
    }

    fun load(): String? {
        val raw = prefs.getString(KEY_SECRET, null) ?: return null
        return try {
            decrypt(raw)
        } catch (e: Exception) {
            Log.e(TAG, "unlock secret not readable: ${e.javaClass.simpleName}")
            null
        }
    }

    private fun key(): SecretKey {
        val keyStore = KeyStore.getInstance(PROVIDER).apply { load(null) }
        (keyStore.getKey(ALIAS, null) as? SecretKey)?.let { return it }
        val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, PROVIDER)
        generator.init(
            KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .build(),
        )
        return generator.generateKey()
    }

    private fun encrypt(plain: String): String {
        val cipher = Cipher.getInstance(TRANSFORMATION).apply { init(Cipher.ENCRYPT_MODE, key()) }
        val body = cipher.doFinal(plain.toByteArray(Charsets.UTF_8))
        return listOf(cipher.iv, body).joinToString(":") { Base64.encodeToString(it, Base64.NO_WRAP) }
    }

    private fun decrypt(encoded: String): String {
        val (iv, body) = encoded.split(":").map { Base64.decode(it, Base64.NO_WRAP) }
        val cipher = Cipher.getInstance(TRANSFORMATION).apply { init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, iv)) }
        return String(cipher.doFinal(body), Charsets.UTF_8)
    }

    companion object {
        private const val TAG = "UnlockSecretStore"
        private const val KEY_SECRET = "secret"
        private const val KEY_BLOCKED = "blocked"
        private const val PROVIDER = "AndroidKeyStore"
        private const val ALIAS = "android_tool_unlock_v1"
        private const val TRANSFORMATION = "AES/GCM/NoPadding"
    }
}
