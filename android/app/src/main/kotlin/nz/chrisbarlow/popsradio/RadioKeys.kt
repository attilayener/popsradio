package nz.chrisbarlow.popsradio

import android.content.Context
import android.os.Build
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyInfo
import android.security.keystore.KeyProperties
import android.util.Base64
import android.util.Log
import java.security.KeyFactory
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.security.PrivateKey
import java.security.Signature
import java.security.spec.ECGenParameterSpec
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * Where the R1 keeps its Radio key (#208, docs/protocol.md "The Key Pair"): made the first
 * time it's needed, and made again by [renew] when the service answers 410.
 *
 * - **In the Android Keystore**, non-exportable, where it can make Ed25519 keys (Android 13 and
 *   later). The R1 is this case. Its hardware is Keymaster 4.1, which has no Ed25519, so Keystore
 *   keeps the key at its software security level: outside the app, which can't read it, but not
 *   in secure hardware (checked on R1 A, 5 December 2026).
 * - **Otherwise, as its seed in the app's own storage, encrypted** with an AES key that stays in
 *   the Keystore, and signed with Bouncy Castle, since Android 14's own providers have no
 *   Ed25519 either. TEMPORARY: the seed is in the app's memory while it signs. For a phone on
 *   Android 12 or older, should the app go there.
 *
 * `adb logcat -s PopsKey` says which, and the public key.
 */
class RadioKeys(context: Context) : RadioLink.Keys {
    private val prefs = context.getSharedPreferences("radiokey", Context.MODE_PRIVATE)
    private val store = KeyStore.getInstance(KEYSTORE).apply { load(null) }
    private var kept: RadioKey? = null

    @Synchronized override fun key(): RadioKey = kept ?: (load() ?: make()).also { kept = it }

    @Synchronized override fun renew(): RadioKey {
        Log.i(TAG, "The service removed key ${kept?.pub ?: "?"}: forgetting it and making a new one")
        forget()
        return make().also { kept = it }
    }

    private fun load(): RadioKey? = try {
        when (prefs.getString(KIND, null)) {
            // Key and certificate apart: getEntry refuses an Ed25519 key (its key says EdDSA, its certificate Ed25519).
            KEYSTORE_KIND -> (store.getKey(ED_ALIAS, null) as? PrivateKey)?.let { KeystoreKey(it, rawPublic(store.getCertificate(ED_ALIAS).publicKey.encoded)) }
            WRAPPED_KIND -> prefs.getString(SEED, null)?.let { SoftRadioKey(unwrap(it)) }
            else -> null
        }?.also { Log.i(TAG, "Radio key ${it.pub}, kept ${prefs.getString(KIND, null)}") }
    } catch (e: Exception) {
        // Not a new key: that would unpair the Radio over what may be a passing fault. The next request tries again.
        throw IllegalStateException("couldn't load the Radio key: ${e.message}", e)
    }

    private fun make(): RadioKey {
        forget()
        val k = inKeystore() ?: wrapped()
        Log.i(TAG, "New Radio key ${k.pub}, kept ${prefs.getString(KIND, null)}")
        return k
    }

    /** An Ed25519 key in the Keystore, or null where the Keystore can't make one. */
    private fun inKeystore(): RadioKey? {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) return null
        return try {
            val gen = KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_EC, KEYSTORE)
            gen.initialize(
                KeyGenParameterSpec.Builder(ED_ALIAS, KeyProperties.PURPOSE_SIGN)
                    .setAlgorithmParameterSpec(ECGenParameterSpec("ed25519"))
                    .setDigests(KeyProperties.DIGEST_NONE)
                    .build(),
            )
            val pair = gen.generateKeyPair()
            val k = KeystoreKey(pair.private, rawPublic(pair.public.encoded))
            k.sign(byteArrayOf(0)) // a Keystore that makes the key but can't sign with it is no use
            Log.i(TAG, "Made in the Keystore, at security level ${securityLevel(pair.private)}")
            prefs.edit().putString(KIND, KEYSTORE_KIND).commit()
            k
        } catch (e: Exception) {
            Log.i(TAG, "The Keystore can't make an Ed25519 key here (${e.javaClass.simpleName}: ${e.message}); keeping the seed encrypted instead")
            runCatching { store.deleteEntry(ED_ALIAS) }
            null
        }
    }

    /** Where the Keystore keeps [key]: in secure hardware (TEE or StrongBox), or in software. */
    private fun securityLevel(key: PrivateKey): String = runCatching {
        // The Keystore names an Ed25519 key's algorithm EdDSA, but its KeyFactory answers only to EC.
        val info = KeyFactory.getInstance(KeyProperties.KEY_ALGORITHM_EC, KEYSTORE).getKeySpec(key, KeyInfo::class.java)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) when (info.securityLevel) {
            KeyProperties.SECURITY_LEVEL_SOFTWARE -> "software"
            KeyProperties.SECURITY_LEVEL_TRUSTED_ENVIRONMENT -> "TEE"
            KeyProperties.SECURITY_LEVEL_STRONGBOX -> "StrongBox"
            else -> "unknown (${info.securityLevel})"
        } else "unknown"
    }.getOrElse { "unknown (${it.javaClass.simpleName}: ${it.message})" }

    private fun wrapped(): RadioKey {
        val seed = SoftRadioKey.newSeed()
        prefs.edit().putString(KIND, WRAPPED_KIND).putString(SEED, wrap(seed)).commit()
        return SoftRadioKey(seed)
    }

    private fun forget() {
        kept = null
        prefs.edit().clear().commit()
        runCatching { store.deleteEntry(ED_ALIAS) }
    }

    /** The AES key the seed is encrypted with: made once, and never leaves the Keystore. */
    private fun wrapKey(): SecretKey = (store.getKey(WRAP_ALIAS, null) as? SecretKey) ?: KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE).run {
        init(
            KeyGenParameterSpec.Builder(WRAP_ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .build(),
        )
        generateKey()
    }

    private fun wrap(seed: ByteArray): String {
        val c = Cipher.getInstance(AES_GCM).apply { init(Cipher.ENCRYPT_MODE, wrapKey()) }
        return Base64.encodeToString(c.iv + c.doFinal(seed), Base64.NO_WRAP)
    }

    private fun unwrap(s: String): ByteArray {
        val b = Base64.decode(s, Base64.NO_WRAP)
        val c = Cipher.getInstance(AES_GCM).apply { init(Cipher.DECRYPT_MODE, wrapKey(), GCMParameterSpec(128, b, 0, IV_BYTES)) }
        return c.doFinal(b, IV_BYTES, b.size - IV_BYTES)
    }

    private class KeystoreKey(private val private: PrivateKey, raw: ByteArray) : RadioKey {
        override val pub = Base64Url.encode(raw)
        override fun sign(message: ByteArray): ByteArray = Signature.getInstance("Ed25519").run {
            initSign(private)
            update(message)
            sign()
        }
    }

    companion object {
        const val TAG = "PopsKey"
        private const val KEYSTORE = "AndroidKeyStore"
        private const val ED_ALIAS = "popsradio-radio-key"
        private const val WRAP_ALIAS = "popsradio-radio-key-wrap"
        private const val AES_GCM = "AES/GCM/NoPadding"
        private const val IV_BYTES = 12
        private const val KIND = "kind"
        private const val SEED = "seed"
        private const val KEYSTORE_KIND = "keystore"
        private const val WRAPPED_KIND = "encrypted seed"

        /** An Ed25519 public key's 32 raw bytes: the end of its X.509 SubjectPublicKeyInfo. */
        private fun rawPublic(x509: ByteArray) = x509.copyOfRange(x509.size - 32, x509.size)
    }
}
