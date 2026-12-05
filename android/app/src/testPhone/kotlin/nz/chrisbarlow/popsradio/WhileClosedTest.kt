package nz.chrisbarlow.popsradio

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.IOException

/**
 * The phone's closed Account (#465, docs/client-behaviour.md "Account closed"), as the R1 has
 * it (#448): the line where the newest Transcript sits, the press check at most once a
 * minute, and every Channel list fetch gated, against #464's fake service.
 */
class WhileClosedTest {
    private val closed = WhileClosed()

    // The line.

    @Test fun openThereIsNoLine() = assertNull(closed.line(paused = null))

    @Test fun openThePausedLineStays() =
        assertEquals("Transcripts paused until 13:00", closed.line(paused = "Transcripts paused until 13:00"))

    @Test fun closedTheLineIsThePortals() {
        closed.closed(now = 0, retryMs = 60_000)
        assertEquals("This Account isn't open just now. Ask its Owner.", closed.line(paused = null))
    }

    @Test fun closedTheLineTakesThePausedLinesPlace() {
        closed.closed(now = 0, retryMs = 60_000)
        assertEquals(AccountClosed.LINE, closed.line(paused = "Transcripts paused until 13:00"))
    }

    @Test fun openAgainTheLineGoes() {
        closed.listed(now = 0, got = RadioLink.Listed.Closed(60_000))
        closed.listed(now = 60_000, got = RadioLink.Listed.Got("R", listOf(Channel("aaa", "kitchen")), changed = false))
        assertFalse(closed.isClosed)
        assertNull(closed.line(paused = null))
    }

    @Test fun thePairingScreenAfterErasureEndsIt() {
        closed.closed(now = 0, retryMs = 60_000)
        assertNull(closed.listed(now = 60_000, got = RadioLink.Listed.Pairing))
        assertFalse(closed.isClosed)
    }

    // The press check.

    @Test fun openAPressNeverChecks() = assertFalse(closed.pressChecks(now = 120_000))

    @Test fun aPressChecksOnceTheWaitIsOverAndAtMostOnceAMinute() {
        closed.closed(now = 0, retryMs = 60_000)
        assertFalse("not before Retry-After", closed.pressChecks(now = 30_000))
        assertTrue(closed.pressChecks(now = 90_000))
        assertFalse(closed.pressChecks(now = 100_000))
        assertFalse(closed.pressChecks(now = 149_999))
        assertTrue(closed.pressChecks(now = 150_000))
    }

    // The fetch gate.

    @Test fun openItFetchesAtOnce() = assertEquals(0L, closed.fetchWait(now = 5_000))

    @Test fun aClosedListWaitsItsRetryAfter() {
        assertEquals(300_000L, closed.listed(now = 0, got = RadioLink.Listed.Closed(300_000)))
        assertEquals(240_000L, closed.fetchWait(now = 60_000))
    }

    @Test fun aProblemWhileClosedWaitsAtLeastAMinute() {
        assertEquals(2_000L, closed.afterProblem(backoffMs = 2_000))
        closed.closed(now = 0, retryMs = 60_000)
        assertEquals(60_000L, closed.afterProblem(backoffMs = 2_000))
        assertEquals(120_000L, closed.afterProblem(backoffMs = 120_000))
    }

    @Test fun anotherServiceForgetsIt() {
        closed.closed(now = 0, retryMs = 300_000)
        closed.forget()
        assertFalse(closed.isClosed)
        assertEquals(0L, closed.fetchWait(now = 1_000))
    }

    /**
     * Everything that fetches the Channel list on the phone (the screen coming back, a
     * `channels` message, a refused join, a press, the list timer) asks every second for 10
     * minutes, through the gate, against a service that answers 423, then once the Account
     * opens, 200. It's asked no sooner than each Retry-After, and is back on its Channel at
     * the first check after it opens.
     */
    @Test fun aClosedAccountIsNeverAskedSoonerThanRetryAfter() {
        val asked = mutableListOf<Long>()
        var now = 0L
        var open = false
        val link = RadioLink("wss://h", Keys(), { _, url, _, _ ->
            if (!url.contains("/radio/channels")) throw IOException("not the list")
            asked += now
            if (open) RadioLink.HttpAnswer(200, """{"radio":"R","list":[{"ref":"aaa","name":"kitchen"}]}""")
            else RadioLink.HttpAnswer(423, """{"error":"Account closed"}""", mapOf("retry-after" to "120"))
        }) { now }
        closed.closed(now, ChannelPlan.closedWait(null)) // closed with `closed`: a minute
        var back: Long? = null
        while (now <= 600_000) {
            if (now == 400_000L) open = true
            val press = now % 7_000 == 0L && closed.pressChecks(now)
            if (closed.fetchWait(now) == 0L || press) {
                val got = link.channels()
                closed.listed(now, got)
                if (got is RadioLink.Listed.Got && back == null) back = now
            }
            now += 1_000
        }
        assertEquals(listOf(60_000L, 180_000L, 300_000L, 420_000L), asked.take(4))
        assertEquals("open again, it's back on its Channel at the next check", 420_000L, back)
    }

    private class Keys : RadioLink.Keys {
        private val k = SoftRadioKey(SoftRadioKey.newSeed())
        override fun key() = k
        override fun renew(): RadioKey = error("a closed Account never makes a new key")
    }
}
