package nz.chrisbarlow.popsradio

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.IOException

/**
 * The R1's signed requests to the Channel service (#208): POST /radio/pair (RFC 0003) and
 * GET /radio/channels (RFC 0004), against a stand-in service.
 */
class RadioLinkTest {
    private class Keys : RadioLink.Keys {
        var made = 0
        private var k: RadioKey = SoftRadioKey(SoftRadioKey.newSeed())
        override fun key() = k
        override fun renew(): RadioKey { made++; k = SoftRadioKey(SoftRadioKey.newSeed()); return k }
    }

    /** Answers each request with the next of [answers], and keeps what was asked. */
    private class Service(vararg answers: RadioLink.HttpAnswer) : RadioLink.Http {
        val queue = ArrayDeque(answers.toList())
        val asked = mutableListOf<Triple<String, String, Map<String, String>>>()
        val bodies = mutableListOf<String?>()
        override fun request(method: String, url: String, body: ByteArray?, headers: Map<String, String>): RadioLink.HttpAnswer {
            asked += Triple(method, url, headers)
            bodies += body?.toString(Charsets.UTF_8)
            return queue.removeFirstOrNull() ?: throw IOException("no route to host")
        }
    }

    private fun answer(status: Int, body: String? = null, vararg headers: Pair<String, String>) =
        RadioLink.HttpAnswer(status, body, headers.associate { it.first.lowercase() to it.second })

    private val keys = Keys()
    private var clock = 1_000_000L
    private fun link(s: Service) = RadioLink("wss://h", keys, s) { clock }

    @Test fun pairingPostsTheSignedModelToTheHttpsAddress() {
        val s = Service(answer(200, """{"state":"waiting","code":"K7P2XM","expires":5,"qr":"https://x/add?code=K7P2XM"}"""))
        assertEquals(RadioLink.Pair.Waiting("K7P2XM", 5, "https://x/add?code=K7P2XM"), link(s).pair())
        val (method, url) = s.asked.single()
        assertEquals("POST", method)
        assertTrue(url, url.startsWith("https://h/radio/pair?key=${keys.key().pub}&ts=1000000&nonce="))
        assertEquals("""{"alg":"Ed25519","model":"R1"}""", s.bodies.single())
    }

    @Test fun aPhoneSaysItIsAnAndroid() {
        val s = Service(answer(200, """{"state":"paired","name":"Pat's phone"}"""))
        RadioLink("wss://h", keys, s, model = "Android") { clock }.pair()
        assertEquals("""{"alg":"Ed25519","model":"Android"}""", s.bodies.single())
    }

    @Test fun pairedGivesTheName() =
        assertEquals(RadioLink.Pair.Paired("Kitchen R1"), link(Service(answer(200, """{"state":"paired","name":"Kitchen R1"}"""))).pair())

    @Test fun aWrongClockIsSetFromDateAndTriedOnceMore() {
        val s = Service(
            answer(401, """{"error":"clock"}""", "Date" to "Thu, 01 Jan 1970 00:20:00 GMT"),
            answer(200, """{"state":"paired","name":"A"}"""),
        )
        val l = link(s)
        assertEquals(RadioLink.Pair.Paired("A"), l.pair())
        assertTrue(s.asked[1].second, s.asked[1].second.contains("&ts=1200000&")) // 20 minutes, by the service's clock
        assertEquals(200_000L, l.offset)
    }

    @Test fun theClockIsTriedOnlyOnce() {
        val clockOut = answer(401, """{"error":"Clock"}""", "Date" to "Thu, 01 Jan 1970 00:20:00 GMT")
        val s = Service(clockOut, clockOut)
        val got = link(s).pair()
        assertTrue(got.toString(), got is RadioLink.Pair.Problem && got.why.contains("clock"))
        assertEquals(2, s.asked.size)
    }

    @Test fun removedMakesANewKey() {
        val before = keys.key().pub
        assertEquals(RadioLink.Pair.Removed, link(Service(answer(410, """{"error":"removed"}"""))).pair())
        assertNotEquals(before, keys.key().pub)
    }

    @Test fun tooManyWaitsForRetryAfter() =
        assertEquals(RadioLink.Pair.Busy(3_000), link(Service(answer(429, """{"error":"too many"}""", "Retry-After" to "3"))).pair())

    @Test fun tooManyWithoutRetryAfterWaitsTwoSeconds() =
        assertEquals(RadioLink.Pair.Busy(2_000), link(Service(answer(429))).pair())

    @Test fun noAnswerIsAProblem() {
        val got = link(Service()).pair()
        assertTrue(got.toString(), got is RadioLink.Pair.Problem && got.why.contains("no route to host"))
    }

    @Test fun anotherRefusalIsAProblemWithItsWords() =
        assertEquals(RadioLink.Pair.Problem("400 bad body"), link(Service(answer(400, """{"error":"bad body"}"""))).pair())

    private val listJson = """{"radio":"Kitchen R1","list":[{"ref":"aaa","name":"kitchen"},{"ref":"bbb","name":"family"}]}"""
    private val listed = listOf(Channel("aaa", "kitchen"), Channel("bbb", "family"))

    @Test fun theListComesInThePortalsOrder() {
        val s = Service(answer(200, listJson, "ETag" to "\"7\""))
        assertEquals(RadioLink.Listed.Got("Kitchen R1", listed, changed = true), link(s).channels())
        assertEquals("GET", s.asked.single().first)
        assertTrue(s.asked.single().second.startsWith("https://h/radio/channels?key="))
        assertNull(s.asked.single().third["If-None-Match"])
    }

    @Test fun theLastETagIsSentAndA304KeepsTheList() {
        val s = Service(answer(200, listJson, "ETag" to "\"7\""), answer(304, null, "ETag" to "\"7\""))
        val l = link(s)
        l.channels()
        assertEquals(RadioLink.Listed.Got("Kitchen R1", listed, changed = false), l.channels())
        assertEquals("\"7\"", s.asked[1].third["If-None-Match"])
    }

    @Test fun badEntriesAreLeftOut() {
        val json = """{"radio":"R","list":[{"ref":"ok_1-A","name":"a"},{"ref":"bad ref","name":"b"},{"name":"c"},{"ref":"x","name":5}]}"""
        assertEquals(RadioLink.Listed.Got("R", listOf(Channel("ok_1-A", "a")), changed = true), link(Service(answer(200, json))).channels())
    }

    @Test fun anEmptyListIsTheRadioWithNoChannels() =
        // A Radio paired by code shows its pairing screen; a signed-in one asks for Channels (#435).
        assertEquals(RadioLink.Listed.Empty("R"), link(Service(answer(200, """{"radio":"R","list":[]}"""))).channels())

    @Test fun notPairedMeansThePairingScreen() =
        assertEquals(RadioLink.Listed.Pairing, link(Service(answer(403, """{"error":"not paired"}"""))).channels())

    @Test fun aRemovedListMakesANewKey() {
        assertEquals(RadioLink.Listed.Removed, link(Service(answer(410, """{"error":"removed"}"""))).channels())
        assertEquals(1, keys.made)
    }

    @Test fun aNewKeyForgetsTheETag() {
        val s = Service(answer(200, listJson, "ETag" to "\"7\""), answer(410), answer(200, listJson, "ETag" to "\"8\""))
        val l = link(s)
        l.channels(); l.channels(); l.channels()
        assertNull(s.asked[2].third["If-None-Match"])
    }

    @Test fun theListIsBusyAfter429() =
        assertEquals(RadioLink.Listed.Busy(1_000), link(Service(answer(429, null, "Retry-After" to "1"))).channels())

    // RFC 0008: the Account is closed. The Radio keeps its key and its list, and waits Retry-After.
    @Test fun aClosedAccountsListWaitsRetryAfter() =
        assertEquals(
            RadioLink.Listed.Closed(120_000),
            link(Service(answer(423, """{"error":"Account closed"}""", "Retry-After" to "120"))).channels(),
        )

    @Test fun aClosedAccountWithoutRetryAfterWaitsAMinute() =
        assertEquals(RadioLink.Listed.Closed(60_000), link(Service(answer(423, """{"error":"Account closed"}"""))).channels())

    @Test fun aClosedAccountKeepsTheKeyAndTheList() {
        val s = Service(
            answer(200, listJson, "ETag" to "\"7\""),
            answer(423, """{"error":"Account closed"}""", "Retry-After" to "60"),
            answer(304, null, "ETag" to "\"7\""),
        )
        val l = link(s)
        l.channels(); l.channels()
        assertEquals("opened again, the same list", RadioLink.Listed.Got("Kitchen R1", listed, changed = false), l.channels())
        assertEquals("\"7\"", s.asked[2].third["If-None-Match"])
        assertEquals(0, keys.made)
    }

    @Test fun afterErasureTheListIsThePairingScreen() {
        val s = Service(answer(423, """{"error":"Account closed"}""", "Retry-After" to "60"), answer(403, """{"error":"Not paired"}"""))
        val l = link(s)
        l.channels()
        assertEquals(RadioLink.Listed.Pairing, l.channels())
        assertEquals(0, keys.made)
    }

    @Test fun aJoinIsSignedWithTheTokenAndNoName() {
        val url = link(Service()).joinUrl("aaa", "t+1")
        assertTrue(url, url.startsWith("wss://h/ref/aaa/ws?token=t%2B1&key=${keys.key().pub}&ts=1000000&nonce="))
        assertTrue(url.contains("&sig="))
    }

    @Test fun aTurnIsSentByReferenceSignedOverTheWav() {
        val url = link(Service()).transcribeUrl("t", "aaa", 3, 12, byteArrayOf(1, 2, 3))
        assertTrue(url, url.startsWith("https://h/transcribe?token=t&ref=aaa&who=3&spurt=12&key="))
    }

    @Test fun aDateFromAnyAnswerSetsTheClock() {
        val l = link(Service())
        l.learnDate("Thu, 01 Jan 1970 00:10:00 GMT")
        assertEquals(-400_000L, l.offset)
        l.learnDate("not a date")
        assertEquals(-400_000L, l.offset)
    }

    // Signing in and out (#435, docs/protocol.md "Signing In", "Signing Out").

    private val signInUrl = "https://site/radio/sign-in"
    private fun signIn(vararg answers: RadioLink.HttpAnswer, account: String? = null, name: String? = null): Pair<RadioLink.SignIn, Service> {
        val s = Service(*answers)
        return RadioLink("wss://h", keys, s, model = "Android") { clock }.signIn(signInUrl, "oauth:t0ken", account, name) to s
    }

    /** The same JSON object, whatever its keys' order. */
    private fun assertSameJson(expected: String, actual: String?) {
        fun fields(s: String?) = org.json.JSONObject(s).let { j -> j.keys().asSequence().associateWith { j.get(it).toString() } }
        assertEquals(fields(expected), fields(actual))
    }

    @Test fun signingInPostsTheSignedBodyToTheSignInUrlWithTheBearerToken() {
        val (got, s) = signIn(answer(200, """{"state":"signed-in","radio":"Pat's phone","person":"pat@example.com","account":{"id":"a7c4","name":"The Barlows"}}"""), name = "Pat's phone")
        assertEquals(RadioLink.SignIn.SignedIn("Pat's phone", "pat@example.com", RadioLink.Account("a7c4", "The Barlows")), got)
        val (method, url, headers) = s.asked.single()
        assertEquals("POST", method)
        assertTrue(url, url.startsWith("$signInUrl?key=${keys.key().pub}&ts=1000000&nonce="))
        assertEquals("Bearer oauth:t0ken", headers["Authorization"])
        assertEquals("application/json", headers["Content-Type"])
        assertTrue("no Origin from an app", "Origin" !in headers)
        assertSameJson("""{"alg":"Ed25519","model":"Android","name":"Pat's phone"}""", s.bodies.single())
    }

    @Test fun theBodySaysTheChosenAccountAndLeavesOutAnEmptyName() {
        val (_, s) = signIn(answer(200, """{"state":"choose","accounts":[]}"""), account = "5d02", name = "  ")
        assertSameJson("""{"alg":"Ed25519","model":"Android","account":"5d02"}""", s.bodies.single())
    }

    @Test fun severalAccountsAreToChooseFrom() {
        val (got, _) = signIn(answer(200, """{"state":"choose","accounts":[{"id":"a7c4","name":"The Barlows"},{"id":"5d02","name":"Harbour Running Club"}]}"""))
        assertEquals(RadioLink.SignIn.Choose(listOf(RadioLink.Account("a7c4", "The Barlows"), RadioLink.Account("5d02", "Harbour Running Club"))), got)
    }

    @Test fun anAnswerThatIsntTheServicesIsTheProvidersSignIn() {
        // Access's own refusal, a redirect to its login page, a 404, or the service's 401 Not signed in.
        for (a in listOf(
            answer(401, "", "WWW-Authenticate" to "Bearer realm=\"OAuth\""),
            answer(302, "<p>Sign in</p>", "Location" to "/cdn-cgi/access/login"),
            answer(404, "<html>Not found</html>"),
            answer(403, """{"error":"Forbidden"}"""),
            answer(401, """{"error":"Not signed in"}"""),
            answer(200, """{"state":"signed-in"}"""),
        )) assertEquals(a.toString(), RadioLink.SignIn.Provider, signIn(a).first)
    }

    @Test fun theRefusalsAPersonCanActOnKeepTheirWords() {
        for ((status, words) in listOf(
            403 to "Not in an Account", 409 to "Already paired", 409 to "Name taken", 400 to "Bad name",
            404 to "No such Account", 423 to "Account closed",
        )) assertEquals(RadioLink.SignIn.Refused(words), signIn(answer(status, """{"error":"$words"}""")).first)
    }

    @Test fun theServicesLowerCaseWordsAreTheSpecs() =
        assertEquals(RadioLink.SignIn.Refused("Already paired"), signIn(answer(409, """{"error":"already paired"}""")).first)

    @Test fun aRemovedKeyIsMadeAfreshAndSignsInOnce() {
        val before = keys.key().pub
        val (got, s) = signIn(
            answer(410, """{"error":"Removed"}"""),
            answer(200, """{"state":"signed-in","radio":"Android","person":"p@e","account":{"id":"a","name":"A"}}"""),
        )
        assertTrue(got.toString(), got is RadioLink.SignIn.SignedIn)
        assertEquals(1, keys.made)
        assertTrue(s.asked[1].second.contains("key=${keys.key().pub}&"))
        assertNotEquals(before, keys.key().pub)
    }

    @Test fun removedTwiceIsAProblem() {
        val removed = answer(410, """{"error":"Removed"}""")
        val (got, s) = signIn(removed, removed)
        assertTrue(got.toString(), got is RadioLink.SignIn.Problem)
        assertEquals(2, s.asked.size)
    }

    @Test fun tooManySignInsWaitRetryAfter() =
        assertEquals(RadioLink.SignIn.Busy(2_000), signIn(answer(429, """{"error":"Too many"}""", "Retry-After" to "2")).first)

    @Test fun noAnswerToASignInIsAProblem() {
        val got = signIn().first
        assertTrue(got.toString(), got is RadioLink.SignIn.Problem && got.why.contains("can't reach"))
    }

    @Test fun signingOutPostsAnEmptySignedBodyToTheServiceAndMakesANewKey() {
        val before = keys.key().pub
        val s = Service(answer(200, """{"state":"signed-out"}"""))
        assertEquals(RadioLink.SignOut.SignedOut, link(s).signOut())
        val (method, url, headers) = s.asked.single()
        assertEquals("POST", method)
        assertTrue(url, url.startsWith("https://h/radio/sign-out?key=$before&"))
        assertEquals("{}", s.bodies.single())
        assertTrue("no bearer token", "Authorization" !in headers)
        assertEquals(1, keys.made)
        assertNotEquals(before, keys.key().pub)
    }

    @Test fun signingOutARemovedOrUnknownKeyMakesANewOneToo() {
        for (a in listOf(answer(410, """{"error":"Removed"}"""), answer(403, """{"error":"Not paired"}"""))) {
            val made = keys.made
            assertEquals(RadioLink.SignOut.SignedOut, link(Service(a)).signOut())
            assertEquals(made + 1, keys.made)
        }
    }

    @Test fun aRadioPairedByCodeCantSignOut() {
        val got = link(Service(answer(409, """{"error":"Not signed in"}"""))).signOut()
        assertTrue(got.toString(), got is RadioLink.SignOut.Problem)
        assertEquals(0, keys.made)
    }

    @Test fun theCodeShowsAsTwoGroupsOfThree() = assertEquals("K7P 2XM", RadioLink.showCode("K7P2XM"))
}
