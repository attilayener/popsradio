package nz.chrisbarlow.popsradio

import org.json.JSONArray
import org.json.JSONObject
import java.io.IOException
import java.net.URLDecoder
import java.net.URLEncoder
import java.security.MessageDigest
import java.security.SecureRandom

/**
 * Cloudflare Access's Managed OAuth, as #319 recorded it (#435): how the phone gets a token
 * to sign in with. The provider is the sign-in URL's business, not Overline's
 * (docs/protocol.md "Signing In"), so all of it is here, in the phone flavour.
 *
 * 1. **Discovery.** The sign-in URL with no token answers 401, and its `WWW-Authenticate`
 *    names `resource_metadata`, which names the authorization server, whose
 *    `/.well-known/oauth-authorization-server` has the endpoints.
 * 2. **Dynamic registration** as a public client (`none`, no secret) for the one redirect
 *    URI, [REDIRECT], which the Access app allows exactly. Never a refresh token.
 * 3. **The authorization-code flow with PKCE S256,** which Access requires, in a Custom Tab.
 *    Access redirects back to [REDIRECT] with the code and our `state`.
 * 4. **The code swapped for a token,** which the phone sends once, as `Authorization: Bearer`,
 *    then revokes. It never keeps it.
 *
 * Plain Kotlin over [RadioLink.Http], blocking (call it off the main thread), for the JVM
 * tests. The [RadioLink.Http] given must not follow redirects. Every failure is an
 * [IOException] whose message says what went wrong, never a token or code.
 */
class ManagedOAuth(private val http: RadioLink.Http) {
    /** The authorization server's endpoints, for the protected [resource]: the sign-in URL. */
    data class Server(val resource: String, val authorize: String, val token: String, val register: String?, val revoke: String?)

    /** What came back to [REDIRECT]. */
    sealed interface Callback {
        data class Code(val code: String) : Callback
        /** Access's `error`, or `state` when it isn't ours: nothing to swap. */
        data class Refused(val error: String) : Callback
    }

    /**
     * A sign-in waiting for its callback, held across the trip to the browser (in the app's
     * storage, so a process the system stopped meanwhile can finish it). Taken once.
     */
    data class Pending(val server: Server, val clientId: String, val verifier: String, val state: String, val name: String?, val at: Long) {
        fun fresh(now: Long) = now - at in 0..PENDING_MS

        fun toJson(): String = JSONObject()
            .put("resource", server.resource).put("authorize", server.authorize).put("token", server.token)
            .put("register", server.register ?: JSONObject.NULL).put("revoke", server.revoke ?: JSONObject.NULL)
            .put("client", clientId).put("verifier", verifier).put("state", state)
            .put("name", name ?: JSONObject.NULL).put("at", at)
            .toString()

        companion object {
            fun fromJson(s: String?): Pending? = s?.let {
                runCatching {
                    val j = JSONObject(it)
                    fun opt(k: String) = if (j.isNull(k)) null else j.getString(k)
                    Pending(
                        Server(j.getString("resource"), j.getString("authorize"), j.getString("token"), opt("register"), opt("revoke")),
                        j.getString("client"), j.getString("verifier"), j.getString("state"), opt("name"), j.getLong("at"),
                    )
                }.getOrNull()
            }
        }
    }

    /** The authorization server for [signInUrl], from its 401's `resource_metadata`. */
    fun discover(signInUrl: String): Server {
        val challenge = get(signInUrl)
        val metadataUrl = resourceMetadata(challenge.headers["www-authenticate"])
            ?: throw IOException("the sign-in URL didn't say where to sign in (HTTP ${challenge.status})")
        val resource = json(get(metadataUrl), "the sign-in's resource metadata")
        val issuer = resource.optJSONArray("authorization_servers")?.optString(0)?.trimEnd('/')?.ifEmpty { null }
            ?: throw IOException("the sign-in's resource metadata names no authorization server")
        val m = json(get("$issuer/.well-known/oauth-authorization-server"), "the authorization server's metadata")
        val methods = m.optJSONArray("code_challenge_methods_supported")
        if (methods != null && (0 until methods.length()).none { methods.optString(it) == "S256" }) {
            throw IOException("the authorization server doesn't offer PKCE S256")
        }
        fun endpoint(k: String) = m.optString(k).ifEmpty { null }
        return Server(
            resource = resource.optString("resource").ifEmpty { signInUrl },
            authorize = endpoint("authorization_endpoint") ?: throw IOException("no authorization endpoint"),
            token = endpoint("token_endpoint") ?: throw IOException("no token endpoint"),
            register = endpoint("registration_endpoint"),
            revoke = endpoint("revocation_endpoint"),
        )
    }

    /** Registers this app as a public client for [REDIRECT]: its `client_id`. */
    fun register(s: Server): String {
        val url = s.register ?: throw IOException("the authorization server takes no registrations")
        val body = JSONObject()
            .put("client_name", CLIENT_NAME)
            .put("redirect_uris", JSONArray().put(REDIRECT))
            .put("grant_types", JSONArray().put("authorization_code"))
            .put("response_types", JSONArray().put("code"))
            .put("token_endpoint_auth_method", "none")
        val a = http.request("POST", url, body.toString().toByteArray(), mapOf("Content-Type" to "application/json", "Accept" to "application/json"))
        if (a.status !in 200..299) throw IOException("registering the app: ${refusal(a)}")
        return json(a, "the registration").optString("client_id").ifEmpty { null } ?: throw IOException("the registration gave no client_id")
    }

    /** Where the Custom Tab goes: Access's sign-in, then back to [REDIRECT] with a code. */
    fun authorizeUrl(s: Server, clientId: String, challenge: String, state: String): String =
        s.authorize + (if ('?' in s.authorize) "&" else "?") + form(
            "response_type" to "code",
            "client_id" to clientId,
            "redirect_uri" to REDIRECT,
            "resource" to s.resource,
            "state" to state,
            "code_challenge" to challenge,
            "code_challenge_method" to "S256",
        )

    /** Swaps the callback's [code] for an access token, proving the [verifier]. */
    fun exchange(s: Server, clientId: String, code: String, verifier: String): String {
        val a = post(s.token, form(
            "grant_type" to "authorization_code",
            "code" to code,
            "redirect_uri" to REDIRECT,
            "client_id" to clientId,
            "code_verifier" to verifier,
            "resource" to s.resource,
        ))
        if (a.status !in 200..299) throw IOException("getting a token: ${refusal(a)}")
        return json(a, "the token answer").optString("access_token").ifEmpty { null } ?: throw IOException("the token answer had no access_token")
    }

    /** Gives the token back once it's been used: the phone never keeps it. */
    fun revoke(s: Server, clientId: String, token: String) {
        val url = s.revoke ?: return
        post(url, form("token" to token, "client_id" to clientId))
    }

    private fun get(url: String) = http.request("GET", url, null, mapOf("Accept" to "application/json"))

    private fun post(url: String, body: String) =
        http.request("POST", url, body.toByteArray(), mapOf("Content-Type" to "application/x-www-form-urlencoded", "Accept" to "application/json"))

    private fun json(a: RadioLink.HttpAnswer, what: String): JSONObject {
        if (a.status !in 200..299) throw IOException("$what: HTTP ${a.status}")
        return a.body?.let { runCatching { JSONObject(it) }.getOrNull() } ?: throw IOException("$what isn't JSON")
    }

    /** An OAuth error answer's `error`, or its status: never the body, which might echo a code. */
    private fun refusal(a: RadioLink.HttpAnswer) =
        a.body?.let { runCatching { JSONObject(it).optString("error") }.getOrNull() }?.ifEmpty { null }?.let { "${a.status} $it" } ?: "HTTP ${a.status}"

    companion object {
        /** The app's private-use redirect URI, registered exactly on the Access app (#319). */
        const val REDIRECT = "nz.chrisbarlow.popsradio:/oauth/callback"
        const val CLIENT_NAME = "Pop's Radio for Android"
        /** How long a sign-in waits for its callback: long enough to fetch a one-time PIN, as talk.html's. */
        const val PENDING_MS = 15 * 60 * 1_000L

        /** `resource_metadata` from a `WWW-Authenticate: Bearer ...` challenge. */
        fun resourceMetadata(header: String?): String? =
            header?.let { Regex("""resource_metadata="([^"]+)"""").find(it)?.groupValues?.get(1) }

        /**
         * What came back to the app at [uri]: null if it isn't [REDIRECT]. A code counts only
         * with the [expected] state of the sign-in waiting; with none waiting, or another
         * state, it's refused as `state`.
         */
        fun callback(uri: String, expected: String?): Callback? {
            if (uri.substringBefore('?') != REDIRECT) return null
            val q = uri.substringAfter('?', "").split('&').filter { '=' in it }.associate {
                val (k, v) = it.split('=', limit = 2)
                k to URLDecoder.decode(v, "UTF-8")
            }
            if (expected == null || q["state"] != expected) return Callback.Refused("state")
            q["error"]?.let { return Callback.Refused(it) }
            return q["code"]?.let { Callback.Code(it) } ?: Callback.Refused("no code")
        }

        private fun form(vararg p: Pair<String, String>) = p.joinToString("&") { (k, v) -> "$k=${URLEncoder.encode(v, "UTF-8")}" }
    }
}

/** PKCE (RFC 7636), S256: a new [verifier] for each sign-in, and its [challenge]. */
object Pkce {
    private val random = SecureRandom()

    /** 32 random bytes in base64url: 43 unreserved characters. */
    fun verifier(): String = Base64Url.encode(ByteArray(32).also { random.nextBytes(it) })

    fun challenge(verifier: String): String = Base64Url.encode(MessageDigest.getInstance("SHA-256").digest(verifier.toByteArray(Charsets.US_ASCII)))

    /** A new `state`, to match the callback to this sign-in. */
    fun state(): String = Base64Url.encode(ByteArray(16).also { random.nextBytes(it) })
}
