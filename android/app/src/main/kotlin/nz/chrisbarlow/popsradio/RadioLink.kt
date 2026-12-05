package nz.chrisbarlow.popsradio

import org.json.JSONArray
import org.json.JSONObject
import java.net.URLEncoder
import java.time.ZonedDateTime
import java.time.format.DateTimeFormatter

/** One of the Radio's Channels, from its Channel list (RFC 0004). [ref] is opaque: kept and sent exactly as given. */
data class Channel(val ref: String, val name: String)

/**
 * The R1's signed requests to the Channel service (#208): pairing (`POST /radio/pair`,
 * RFC 0003) and its Channel list (`GET /radio/channels`, RFC 0004), and the signed URLs for
 * joining and Transcripts by reference. It reads each answer the way docs/protocol.md says:
 *
 * - **401 Clock:** takes the service's time from that answer's `Date` and tries once more;
 *   every answer's `Date` keeps [offset] up to date, so the R1 signs by the service's clock.
 * - **410 Removed:** the key is refused for good, so it makes a new one ([Keys.renew]).
 * - **403 Not paired**, or an empty list: the pairing screen.
 * - **429:** wait for `Retry-After`.
 * - **423 Account closed:** keep the key and the list, and wait for `Retry-After` (RFC 0008).
 * - **304:** the list sent with the last `ETag` still holds.
 *
 * Plain Kotlin, for the JVM tests: the HTTP is [Http], blocking, so call it off the main thread.
 */
class RadioLink(
    serviceUrl: String,
    private val keys: Keys,
    private val http: Http,
    /** What kind of Radio this is (Overline's `model`), shown to the Admin: `R1`, or `Android` for the phone (#427). */
    private val model: String = "R1",
    private val now: () -> Long = System::currentTimeMillis,
) {
    interface Keys {
        fun key(): RadioKey
        /** Forgets the key and makes a new one: the service answered 410. */
        fun renew(): RadioKey
    }

    fun interface Http {
        /** Throws IOException if no answer came. Header names in the answer are lower case. */
        fun request(method: String, url: String, body: ByteArray?, headers: Map<String, String>): HttpAnswer
    }

    data class HttpAnswer(val status: Int, val body: String?, val headers: Map<String, String> = emptyMap())

    sealed interface Pair {
        data class Waiting(val code: String, val expires: Long, val qr: String) : Pair
        data class Paired(val name: String) : Pair
        /** 410: a new key was made, to register now. */
        data object Removed : Pair
        /** 429: ask again in [ms]. */
        data class Busy(val ms: Long) : Pair
        data class Problem(val why: String) : Pair
    }

    sealed interface Listed {
        /** The Channels, in the Portal's order. [changed] is false for a 304. */
        data class Got(val radio: String, val list: List<Channel>, val changed: Boolean) : Listed
        /** 403 Not paired: the pairing screen. */
        data object Pairing : Listed
        /**
         * Paired, with no Channels: a Radio paired by code shows its pairing screen, as for
         * [Pairing]; a signed-in one asks for Channels (docs/client-behaviour.md, #435).
         */
        data class Empty(val radio: String) : Listed
        data object Removed : Listed
        data class Busy(val ms: Long) : Listed
        /** 423 Account closed (RFC 0008): CLOSED, and ask again in [ms]. The key and the list are kept. */
        data class Closed(val ms: Long) : Listed
        data class Problem(val why: String) : Listed
    }

    /** An Account, as a sign-in answer names it. [id] is opaque: kept and sent exactly as given. */
    data class Account(val id: String, val name: String)

    /** What `POST /radio/sign-in` answered (#435, docs/protocol.md "Signing In"). The R1 never signs in. */
    sealed interface SignIn {
        data class SignedIn(val radio: String, val person: String, val account: Account) : SignIn
        /** The Person is in several Accounts: sign in again with one of these. */
        data class Choose(val accounts: List<Account>) : SignIn
        /** Not the service's own answer, or its 401 Not signed in: the provider didn't let the token through. */
        data object Provider : SignIn
        /** A refusal a person can act on, in the spec's words, such as `Name taken` or `Account closed`. */
        data class Refused(val error: String) : SignIn
        /** 429: try again in [ms]. */
        data class Busy(val ms: Long) : SignIn
        data class Problem(val why: String) : SignIn
    }

    /** What `POST /radio/sign-out` answered. On [SignedOut] a new key has been made. */
    sealed interface SignOut {
        data object SignedOut : SignOut
        data class Problem(val why: String) : SignOut
    }

    /** The pairing request's body. [model] is a plain word, so it needs no escaping. */
    private val pairBody = """{"alg":"Ed25519","model":"$model"}""".toByteArray()

    /** The service's clock minus ours, from the last `Date` seen (RFC 0003, "Clocks"). */
    @Volatile var offset = 0L
        private set

    /** The service, as http(s) for requests and ws(s) for the Channel. */
    private val https = serviceUrl.trimEnd('/').replaceFirst(Regex("^ws"), "http")
    private val wss = https.replaceFirst(Regex("^http"), "ws")

    private var etag: String? = null
    private var last: Listed.Got? = null

    /** `POST /radio/pair`: register the key, or ask whether an Admin has added it. */
    @Synchronized fun pair(): Pair {
        val a = request("POST", "$https/radio/pair", pairBody)
        if (a.status == 200) {
            val j = json(a.body)
            when (j?.optString("state")) {
                "waiting" -> {
                    val code = j.optString("code")
                    if (code.length == 6) return Pair.Waiting(code, j.optLong("expires"), j.optString("qr", code))
                }
                "paired" -> return Pair.Paired(j.optString("name"))
            }
            return Pair.Problem("a 200 that isn't a pairing answer")
        }
        return when (a.status) {
            410 -> Pair.Removed
            429 -> Pair.Busy(retryMs(a, 2_000))
            else -> Pair.Problem(problem(a))
        }
    }

    /** `GET /radio/channels`, with the last `ETag` in `If-None-Match`. */
    @Synchronized fun channels(): Listed {
        val headers = etag?.let { mapOf("If-None-Match" to it) } ?: emptyMap()
        val a = request("GET", "$https/radio/channels", null, headers)
        return when (a.status) {
            200 -> {
                val j = json(a.body) ?: return Listed.Problem("a 200 that isn't a Channel list")
                val arr = j.optJSONArray("list") ?: JSONArray()
                val list = (0 until arr.length()).mapNotNull { i ->
                    val c = arr.optJSONObject(i) ?: return@mapNotNull null
                    val ref = c.opt("ref") as? String
                    val name = c.opt("name") as? String
                    if (ref != null && name != null && REF.matches(ref)) Channel(ref, name) else null
                }
                if (list.isEmpty()) { forget(); return Listed.Empty(j.optString("radio")) }
                etag = a.headers["etag"]
                Listed.Got(j.optString("radio"), list, changed = true).also { last = it }
            }
            304 -> last?.copy(changed = false) ?: run { etag = null; Listed.Problem("304 with no list kept") }
            403 -> { forget(); Listed.Pairing }
            410 -> { forget(); Listed.Removed }
            429 -> Listed.Busy(retryMs(a, 1_000))
            423 -> Listed.Closed(ChannelPlan.closedWait(a.headers["retry-after"]))
            else -> Listed.Problem(problem(a))
        }
    }

    /**
     * `POST /radio/sign-in` (#435, RFC 0006) to [url], the sign-in URL the provider stands in
     * front of, carrying the provider's [bearer] token as `Authorization: Bearer`, and no
     * `Origin`. [account]: as a [SignIn.Choose] gave it. [name]: the Member name asked for, or
     * none. On 410 a new key was made, and it signs in with that, once. The token is only
     * passed on, never kept.
     */
    @Synchronized fun signIn(url: String, bearer: String, account: String? = null, name: String? = null): SignIn {
        val body = JSONObject().put("alg", "Ed25519").put("model", model)
        name?.trim()?.takeIf { it.isNotEmpty() }?.let { body.put("name", it) }
        account?.let { body.put("account", it) }
        val bytes = body.toString().toByteArray()
        val headers = mapOf("Authorization" to "Bearer $bearer", "Content-Type" to "application/json")
        for (attempt in 0..1) {
            val a = request("POST", url, bytes, headers)
            if (a.status == 0) return SignIn.Problem(problem(a))
            if (!fromSignIn(a)) return SignIn.Provider
            val j = json(a.body)!!
            if (a.status == 200) {
                val acc = j.optJSONObject("account")
                return if (j.optString("state") == "signed-in") {
                    SignIn.SignedIn(j.getString("radio"), j.getString("person"), Account(acc!!.getString("id"), acc.getString("name")))
                } else {
                    val arr = j.getJSONArray("accounts")
                    SignIn.Choose((0 until arr.length()).map { arr.getJSONObject(it).let { o -> Account(o.getString("id"), o.getString("name")) } })
                }
            }
            if (a.status == 410 && attempt == 0) continue // request() made the new key
            val words = j.optString("error")
            REFUSED.firstOrNull { it.equals(words, ignoreCase = true) }?.let { return SignIn.Refused(it) }
            if (a.status == 429) return SignIn.Busy(retryMs(a, 2_000))
            return SignIn.Problem(problem(a))
        }
        error("unreachable")
    }

    /**
     * `POST /radio/sign-out` (RFC 0006) to the service host: the key is given up, and a new
     * one made, as after a 410. 403 Not paired: the service doesn't know the key, so a new one
     * is right too.
     */
    @Synchronized fun signOut(): SignOut {
        val a = request("POST", "$https/radio/sign-out", "{}".toByteArray(), mapOf("Content-Type" to "application/json"))
        return when {
            a.status == 410 -> SignOut.SignedOut // request() made the new key
            (a.status == 200 && json(a.body)?.optString("state") == "signed-out") || a.status == 403 -> {
                forget(); keys.renew(); SignOut.SignedOut
            }
            else -> SignOut.Problem(problem(a))
        }
    }

    /**
     * Whether a sign-in answer is the service's own, from its table: a signed-in or choose
     * answer, or a refusal it lists. Anything else, such as the provider's own 401, 403 or
     * 404, means "not signed in at the provider". So does 401 Not signed in: its token was refused.
     */
    private fun fromSignIn(a: HttpAnswer): Boolean {
        val j = json(a.body) ?: return false
        if (a.status == 200) {
            return when (j.optString("state")) {
                "signed-in" -> j.opt("radio") is String && j.opt("person") is String &&
                    j.optJSONObject("account")?.let { it.opt("id") is String && it.opt("name") is String } == true
                "choose" -> j.optJSONArray("accounts")?.let { arr ->
                    (0 until arr.length()).all { arr.optJSONObject(it)?.let { o -> o.opt("id") is String && o.opt("name") is String } == true }
                } == true
                else -> false
            }
        }
        val words = j.opt("error") as? String ?: return false
        if (a.status !in SIGN_IN_ERRORS) return false
        val known = SIGN_IN_ERRORS[a.status] ?: return true
        return words.lowercase() in known
    }

    /** The WebSocket join by reference (RFC 0004): signed, with the token while it lasts, and no name. */
    fun joinUrl(ref: String, token: String): String =
        // TEMPORARY(hack day): the shared test token, inside the signed query.
        sign("GET", "$wss/ref/${enc(ref)}/ws?token=${enc(token)}", null)

    /** `POST /transcribe` by reference, signed over the WAV. */
    fun transcribeUrl(token: String, ref: String, who: Int, spurt: Int, wav: ByteArray): String =
        // TEMPORARY(hack day): the shared test token, as on the join.
        sign("POST", "$https/transcribe?token=${enc(token)}&ref=${enc(ref)}&who=$who&spurt=$spurt", wav)

    /** [url] signed with the Radio key, by the service's clock as far as we know it. */
    fun sign(method: String, url: String, body: ByteArray?): String =
        SignedUrl.sign(keys.key(), method, url, body, now() + offset)

    /** Sets the clock from an answer's `Date`, from any request, the WebSocket's refusals included. */
    fun learnDate(date: String?) {
        val t = date?.let { runCatching { ZonedDateTime.parse(it, DateTimeFormatter.RFC_1123_DATE_TIME).toInstant().toEpochMilli() }.getOrNull() }
            ?: return
        offset = t - now()
    }

    /** The key was refused with 410 somewhere else (a join): make a new one. */
    @Synchronized fun removed() { forget(); keys.renew() }

    private fun forget() { etag = null; last = null }

    /** A signed request; status 0 if no answer came, with why as its body. On 401 Clock it tries once more; on 410 it makes a new key. */
    private fun request(method: String, url: String, body: ByteArray?, headers: Map<String, String> = emptyMap()): HttpAnswer {
        for (attempt in 0..1) {
            val a = try {
                http.request(method, sign(method, url, body), body, headers)
            } catch (e: Exception) {
                return HttpAnswer(0, e.message ?: e.javaClass.simpleName)
            }
            val before = offset
            learnDate(a.headers["date"])
            if (a.status == 401 && words(a) == "clock" && attempt == 0 && offset != before) continue
            if (a.status == 410) keys.renew()
            return a
        }
        error("unreachable")
    }

    private fun json(body: String?) = body?.let { runCatching { JSONObject(it) }.getOrNull() }

    /** The words of an error answer, `{"error":"Not paired"}`, lower case: the spec writes `Clock`, the service `clock`. */
    private fun words(a: HttpAnswer) = json(a.body)?.optString("error")?.lowercase()?.ifEmpty { null } ?: a.body?.trim()?.lowercase()

    private fun problem(a: HttpAnswer): String = when {
        a.status == 0 -> "can't reach the Channel service (${a.body})"
        a.status == 401 && words(a) == "clock" -> "this Radio's clock is more than 5 minutes out"
        else -> words(a)?.let { "${a.status} $it" } ?: "HTTP ${a.status}"
    }

    private fun retryMs(a: HttpAnswer, otherwise: Long) =
        a.headers["retry-after"]?.trim()?.toLongOrNull()?.takeIf { it >= 0 }?.let { it * 1_000 } ?: otherwise

    private fun enc(s: String) = URLEncoder.encode(s, "UTF-8")

    companion object {
        /** A Channel's reference (docs/protocol.md "Connecting"). */
        private val REF = Regex("[A-Za-z0-9_-]{1,64}")

        /** The sign-in refusals a person can act on, in the spec's words (docs/client-behaviour.md "Signing in"). */
        val REFUSED = listOf("Not in an Account", "Already paired", "Name taken", "Bad name", "Account closed", "No such Account")

        /** /radio/sign-in's own refusals by status, as its table has them, lower case; null: any JSON error. */
        private val SIGN_IN_ERRORS: Map<Int, List<String>?> = mapOf(
            400 to null,
            401 to listOf("bad signature", "clock", "replayed"),
            403 to listOf("not in an account", "bad origin"),
            404 to listOf("no such account"),
            409 to listOf("already paired", "name taken"),
            410 to listOf("removed"),
            415 to null,
            423 to listOf("account closed"),
            429 to listOf("too many"),
        )

        /** A Pairing code as a Radio shows it: two groups of three, "K7P 2XM". */
        fun showCode(code: String) = if (code.length == 6) "${code.substring(0, 3)} ${code.substring(3)}" else code
    }
}
