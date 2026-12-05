package nz.chrisbarlow.popsradio

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** What the R1 does with its Channel list and its pairing answers (#208, docs/client-behaviour.md "The Channel list"). */
class ChannelPlanTest {
    private val list = listOf(Channel("aaa", "kitchen"), Channel("bbb", "family"), Channel("ccc", "test"))

    @Test fun itStartsOnTheFirst() = assertEquals("aaa", ChannelPlan.whereNext(list, null))

    @Test fun itStaysOnItsChannelWhileItIsListed() = assertEquals("bbb", ChannelPlan.whereNext(list, "bbb"))

    @Test fun aRenamedChannelIsTheSameChannel() =
        assertEquals("bbb", ChannelPlan.whereNext(listOf(Channel("aaa", "kitchen"), Channel("bbb", "everyone")), "bbb"))

    @Test fun itsChannelGoneItJoinsTheFirst() = assertEquals("aaa", ChannelPlan.whereNext(list, "zzz"))

    @Test fun anEmptyListIsThePairingScreen() = assertNull(ChannelPlan.whereNext(emptyList(), "aaa"))

    @Test fun theWheelFollowsThePortalsOrderAndWraps() {
        assertEquals("bbb", ChannelPlan.wheel(list, "aaa", +1))
        assertEquals("aaa", ChannelPlan.wheel(list, "ccc", +1))
        assertEquals("ccc", ChannelPlan.wheel(list, "aaa", -1))
    }

    @Test fun theNameOfARef() {
        assertEquals("family", ChannelPlan.nameOf(list, "bbb"))
        assertNull(ChannelPlan.nameOf(list, "zzz"))
    }

    // The pairing screen asks every 5 s (RFC 0003, "Learning it was added").
    @Test fun waitingAsksAgainIn5s() = assertEquals(5_000L, ChannelPlan.pollAfter(RadioLink.Pair.Waiting("K7P2XM", 0, "q")))

    @Test fun aNewKeyRegistersAtOnce() = assertEquals(0L, ChannelPlan.pollAfter(RadioLink.Pair.Removed))

    @Test fun busyWaitsForRetryAfter() = assertEquals(7_000L, ChannelPlan.pollAfter(RadioLink.Pair.Busy(7_000)))

    @Test fun aProblemAsksAgainIn5s() = assertEquals(5_000L, ChannelPlan.pollAfter(RadioLink.Pair.Problem("x")))

    @Test fun aFailedListBacksOffFrom5sTo60s() {
        val b = ChannelPlan.Backoff()
        assertEquals(listOf(5_000L, 10_000L, 20_000L, 40_000L, 60_000L, 60_000L), List(6) { b.next() })
        b.reset()
        assertEquals(5_000L, b.next())
    }

    // A join by reference refused before the upgrade (docs/protocol.md "Connecting").
    @Test fun aRefusedJoinIsReadByItsStatus() {
        assertEquals(ChannelPlan.Refused.FETCH_LIST, ChannelPlan.refused(404))
        assertEquals(ChannelPlan.Refused.PAIRING, ChannelPlan.refused(403))
        assertEquals(ChannelPlan.Refused.NEW_KEY, ChannelPlan.refused(410))
        assertEquals(ChannelPlan.Refused.RECONNECT, ChannelPlan.refused(401))
        assertEquals(ChannelPlan.Refused.RECONNECT, ChannelPlan.refused(409))
        assertEquals(ChannelPlan.Refused.RECONNECT, ChannelPlan.refused(null))
    }

    // RFC 0008: a 423 is a wait of Retry-After, not a retry with backoff or a fetch of the list.
    @Test fun aJoinRefusedWith423IsAClosedAccount() =
        assertEquals(ChannelPlan.Refused.ACCOUNT_CLOSED, ChannelPlan.refused(423))

    @Test fun aClosedConnectionIsReadByItsReason() {
        assertEquals(ChannelPlan.Closed.FETCH_LIST, ChannelPlan.closed("archived"))
        assertEquals(ChannelPlan.Closed.FETCH_LIST, ChannelPlan.closed("deleted"))
        assertEquals(ChannelPlan.Closed.ACCOUNT_CLOSED, ChannelPlan.closed("closed"))
        assertEquals(ChannelPlan.Closed.RECONNECT, ChannelPlan.closed("bye"))
        assertEquals(ChannelPlan.Closed.RECONNECT, ChannelPlan.closed(""))
    }

    @Test fun aClosedAccountWaitsRetryAfterAndNeverLessThanAMinute() {
        assertEquals(60_000L, ChannelPlan.closedWait("60"))
        assertEquals(300_000L, ChannelPlan.closedWait(" 300 "))
        assertEquals("a close carries none", 60_000L, ChannelPlan.closedWait(null))
        assertEquals(60_000L, ChannelPlan.closedWait("Fri, 04 Dec 2026 10:00:00 GMT"))
        assertEquals("never a once-a-second loop", 60_000L, ChannelPlan.closedWait("1"))
        assertEquals(60_000L, ChannelPlan.closedWait("0"))
        assertEquals(60_000L, ChannelPlan.closedWait("-5"))
    }
}
