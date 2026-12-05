package nz.chrisbarlow.popsradio

import org.bouncycastle.crypto.params.Ed25519PrivateKeyParameters
import org.bouncycastle.crypto.signers.Ed25519Signer
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.Base64

/**
 * The Radio key (#208, docs/protocol.md "Radio Keys", RFC 0003): an Ed25519 key pair this
 * R1 made for itself. The service knows the Radio by [pub]; the private half never leaves it.
 */
interface RadioKey {
    /** The public key: its 32 raw bytes in base64url, 43 characters. */
    val pub: String

    /** The 64-byte Ed25519 signature of [message]. */
    fun sign(message: ByteArray): ByteArray
}

/** A Radio key held as its 32-byte seed, signed with Bouncy Castle. */
class SoftRadioKey(seed: ByteArray) : RadioKey {
    private val private = Ed25519PrivateKeyParameters(seed, 0)
    override val pub: String = Base64Url.encode(private.generatePublicKey().encoded)

    override fun sign(message: ByteArray): ByteArray = Ed25519Signer().run {
        init(true, private)
        update(message, 0, message.size)
        generateSignature()
    }

    companion object {
        fun newSeed() = ByteArray(Ed25519PrivateKeyParameters.KEY_SIZE).also { SecureRandom().nextBytes(it) }
    }
}

/** Base64url without padding, as every key, nonce, hash and signature on the wire is. */
object Base64Url {
    fun encode(bytes: ByteArray): String = Base64.getUrlEncoder().withoutPadding().encodeToString(bytes)
}

/**
 * A request signed with the Radio key (docs/protocol.md "Signing a Request"): `key`, `ts` and
 * `nonce` go on the end of the query, then `sig`, last, over the five lines of [text].
 */
object SignedUrl {
    /** [url] with the signature added, signed at [ts] (ms since 1970) with [nonce]. [body] is null for none. */
    fun sign(key: RadioKey, method: String, url: String, body: ByteArray?, ts: Long, nonce: ByteArray = newNonce()): String {
        val q = url.indexOf('?')
        val path = pathOf(if (q < 0) url else url.substring(0, q))
        val before = if (q < 0) "" else url.substring(q + 1) + "&"
        val query = before + "key=${key.pub}&ts=$ts&nonce=${Base64Url.encode(nonce)}"
        val sig = Base64Url.encode(key.sign(text(method, path, query, body).toByteArray(Charsets.UTF_8)))
        return (if (q < 0) url else url.substring(0, q)) + "?" + query + "&sig=" + sig
    }

    /** The signed text: five lines, joined by a line feed, with none at the end. */
    fun text(method: String, path: String, query: String, body: ByteArray?): String =
        listOf("overline-v1", method, path, query, Base64Url.encode(sha256(body ?: ByteArray(0)))).joinToString("\n")

    /** 16 random bytes, new for every request. */
    fun newNonce() = ByteArray(16).also { random.nextBytes(it) }

    private val random = SecureRandom()

    private fun sha256(b: ByteArray) = MessageDigest.getInstance("SHA-256").digest(b)

    /** The path of `scheme://host[:port]/path`, exactly as sent. */
    private fun pathOf(noQuery: String): String {
        val afterScheme = noQuery.indexOf("://").let { if (it < 0) 0 else it + 3 }
        val slash = noQuery.indexOf('/', afterScheme)
        return if (slash < 0) "/" else noQuery.substring(slash)
    }
}
