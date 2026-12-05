package nz.chrisbarlow.popsradio

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.IOException

/**
 * When a closed Account's Radio may check again (RFC 0008, docs/client-behaviour.md
 * "Account closed"): every Retry-After, never sooner, and a press at most once a minute.
 */
class AccountClosedTest {
    private val gate = AccountClosed()

    @Test fun openItMayAskAtOnce() {
        assertFalse(gate.isClosed)
        assertEquals(0L, gate.waitLeft(now = 5_000))
    }

    @Test fun aCloseWaitsAMinuteBeforeItsList() {
        assertEquals(60_000L, gate.closed(now = 10_000, retryMs = ChannelPlan.closedWait(null)))
        assertTrue(gate.isClosed)
        assertEquals(60_000L, gate.waitLeft(now = 10_000))
        assertEquals(1_000L, gate.waitLeft(now = 69_000))
        assertEquals(0L, gate.waitLeft(now = 70_000))
    }

    @Test fun a423WaitsItsRetryAfter() {
        gate.closed(now = 0, retryMs = 300_000)
        assertEquals(240_000L, gate.waitLeft(now = 60_000))
    }

    @Test fun aSecondAnswerNeverShortensTheWait() {
        gate.closed(now = 0, retryMs = 300_000)
        gate.closed(now = 1_000, retryMs = 60_000) // a Transcript refused just after
        assertEquals(299_000L, gate.waitLeft(now = 1_000))
    }

    @Test fun openAgainItMayAskAtOnce() {
        gate.closed(now = 0, retryMs = 60_000)
        gate.opened()
        assertFalse(gate.isClosed)
        assertEquals(0L, gate.waitLeft(now = 1_000))
    }

    @Test fun aPressChecksOnlyOnceTheWaitIsOver() {
        assertFalse("open: a press is a press", gate.pressChecks(now = 0))
        gate.closed(now = 0, retryMs = 60_000)
        assertFalse(gate.pressChecks(now = 59_999))
        assertTrue(gate.pressChecks(now = 60_000))
    }

    @Test fun aPressChecksAtMostOnceAMinute() {
        gate.closed(now = 0, retryMs = 60_000)
        assertTrue(gate.pressChecks(now = 120_000)) // asleep through the timer's check: a press checks
        assertFalse(gate.pressChecks(now = 150_000))
        assertTrue(gate.pressChecks(now = 180_000))
    }

    /**
     * The once-a-second loop (#448): the R1 asked for its list each second, and the list still
     * held its Channel. Here it asks every second for 10 minutes, as the old loop did, through
     * the gate, against a service that answers 423, then once the Account opens, 200.
     */
    @Test fun aClosedAccountIsNeverAskedSoonerThanRetryAfter() {
        val asked = mutableListOf<Long>()
        var now = 0L
        var open = false
        val link = RadioLink("wss://h", Keys(), { _, url, _, _ ->
            if (!url.contains("/radio/channels")) throw IOException("not the list")
            asked += now
            if (open) RadioLink.HttpAnswer(200, """{"radio":"R","list":[{"ref":"aaa","name":"kitchen"}]}""")
            else RadioLink.HttpAnswer(423, """{"error":"Account closed"}""", mapOf("retry-after" to "60"))
        }) { now }
        gate.closed(now, ChannelPlan.closedWait(null)) // closed with `closed`
        var back: Long? = null
        while (now <= 600_000) {
            if (now == 400_000L) open = true
            if (gate.waitLeft(now) == 0L) when (val got = link.channels()) {
                is RadioLink.Listed.Closed -> gate.closed(now, got.ms)
                is RadioLink.Listed.Got -> { gate.opened(); if (back == null) back = now }
                else -> error("unexpected $got")
            }
            now += 1_000
        }
        assertEquals(listOf(60_000L, 120_000L, 180_000L, 240_000L, 300_000L, 360_000L, 420_000L), asked.take(7))
        assertEquals("open again, it's back on its Channel at the next check", 420_000L, back)
    }

    private class Keys : RadioLink.Keys {
        private val k = SoftRadioKey(SoftRadioKey.newSeed())
        override fun key() = k
        override fun renew(): RadioKey = error("a closed Account never makes a new key")
    }
}
