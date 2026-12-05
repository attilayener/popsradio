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

    @Test fun anEmptyListMeansThePairingScreen() =
        assertEquals(RadioLink.Listed.Pairing, link(Service(answer(200, """{"radio":"R","list":[]}"""))).channels())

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

    @Test fun theCodeShowsAsTwoGroupsOfThree() = assertEquals("K7P 2XM", RadioLink.showCode("K7P2XM"))
}
