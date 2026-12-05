package nz.chrisbarlow.popsradio

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** Signing a request with the Radio key (RFC 0003, "Signing a Request"), checked against the spec's test vector. */
class SignedUrlTest {
    // Test 1 of RFC 8032 section 7.1, the key the spec's test vector uses.
    private val seed = hex("9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60")
    private val key = SoftRadioKey(seed)
    private val nonce = ByteArray(16) { it.toByte() }

    @Test fun thePublicKeyIs43CharactersOfBase64url() =
        assertEquals("11qYAYKxCrfVS_7TyWQHOg7hcvPapiMlrwIaaPcHURo", key.pub)

    @Test fun theSpecsTestVectorSignsTheSame() =
        assertEquals(
            "https://h/radio/channels?key=11qYAYKxCrfVS_7TyWQHOg7hcvPapiMlrwIaaPcHURo&ts=1764792000000" +
                "&nonce=AAECAwQFBgcICQoLDA0ODw" +
                "&sig=w-YQNopQEVxXJKB3DLP3U9W2cR7Ll32t8K_AAQn3HxX4G9cTpc20Tc4KEoBzcZhDcFivNT5S72M35ywTzh8OAA",
            SignedUrl.sign(key, "GET", "https://h/radio/channels", null, 1764792000000, nonce),
        )

    @Test fun theSignedTextHasFiveLinesWithTheEmptyBodysHash() =
        assertEquals(
            "overline-v1\nGET\n/radio/channels\nkey=K&ts=1&nonce=N\n47DEQpj8HBSa-_TImW-5JCeuQeRkm5NMpJWZG3hSuFU",
            SignedUrl.text("GET", "/radio/channels", "key=K&ts=1&nonce=N", null),
        )

    @Test fun aQueryAlreadyThereIsSignedAndKeptAheadOfTheKey() {
        val url = SignedUrl.sign(key, "GET", "wss://h/ref/abc/ws?token=t%2B1", null, 5, nonce)
        assertTrue(url, url.startsWith("wss://h/ref/abc/ws?token=t%2B1&key=${key.pub}&ts=5&nonce=AAECAwQFBgcICQoLDA0ODw&sig="))
        val sig = url.substringAfter("&sig=")
        val expected = Base64Url.encode(key.sign(SignedUrl.text("GET", "/ref/abc/ws", "token=t%2B1&key=${key.pub}&ts=5&nonce=AAECAwQFBgcICQoLDA0ODw", null).toByteArray()))
        assertEquals(expected, sig)
    }

    @Test fun theBodyIsHashed() {
        val a = SignedUrl.text("POST", "/radio/pair", "q", "{}".toByteArray())
        assertNotEquals(SignedUrl.text("POST", "/radio/pair", "q", null), a)
        assertEquals("RBNvo1WzZ4oRRq0W9-hknpT7T8If536DEMBg9hyq_4o", a.lines().last()) // SHA-256 of "{}"
    }

    @Test fun aNewNonceIs22Characters() = assertEquals(22, Base64Url.encode(SignedUrl.newNonce()).length)

    private fun hex(s: String) = ByteArray(s.length / 2) { s.substring(2 * it, 2 * it + 2).toInt(16).toByte() }
}
