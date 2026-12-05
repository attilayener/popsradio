package nz.chrisbarlow.popsradio

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** What the radio screen shows while it is off the Channel (#112, #114). */
class OnChannelTest {
    private val on = OnChannel(graceMs = 2_000)

    @Test fun offTheChannelShowsConnecting() = assertEquals(OnChannel.Shows.CONNECTING, on.shows(now = 0))

    @Test fun onTheChannelShowsItsOwnState() {
        on.joined()
        assertEquals(OnChannel.Shows.CHANNEL, on.shows(now = 0))
    }

    @Test fun aDropShorterThan2sKeepsTheScreen() {
        on.joined()
        on.dropped(now = 10_000)
        assertEquals(OnChannel.Shows.KEEP, on.shows(now = 10_000))
        assertEquals(OnChannel.Shows.KEEP, on.shows(now = 11_999))
        on.joined() // back on within the 2 s
        assertEquals(OnChannel.Shows.CHANNEL, on.shows(now = 11_999))
    }

    @Test fun aDropOf2sOrMoreShowsConnecting() {
        on.joined()
        on.dropped(now = 10_000)
        assertEquals(OnChannel.Shows.CONNECTING, on.shows(now = 12_000))
    }

    @Test fun aRejoinThatFailsDoesNotBuyMoreTime() {
        on.joined()
        on.dropped(now = 10_000)
        on.dropped(now = 11_500) // the first retry fails too
        assertEquals(OnChannel.Shows.CONNECTING, on.shows(now = 12_000))
    }

    @Test fun failingToJoinAtStartIsNotAGrace() {
        on.dropped(now = 0)
        assertEquals(OnChannel.Shows.CONNECTING, on.shows(now = 0))
    }

    @Test fun aPressWhileOffGivesNotConnected() {
        assertTrue("buzz", on.pressed())
        assertEquals(OnChannel.Shows.NOT_CONNECTED, on.shows(now = 0))
        on.released()
        assertEquals(OnChannel.Shows.CONNECTING, on.shows(now = 0))
    }

    @Test fun aPressDuringAShortDropGivesNotConnectedAtOnce() {
        on.joined()
        on.dropped(now = 10_000)
        assertTrue("buzz", on.pressed())
        assertEquals(OnChannel.Shows.NOT_CONNECTED, on.shows(now = 10_500))
    }

    @Test fun aPressWhileOnTalks() {
        on.joined()
        assertFalse("no buzz", on.pressed())
        assertEquals(OnChannel.Shows.CHANNEL, on.shows(now = 0))
    }

    @Test fun aDropWhileTalkingIsConnectingNotNotConnected() {
        // The button was pressed on the Channel, then the link went: no buzz, so not NOT CONNECTED.
        on.joined()
        on.pressed()
        on.dropped(now = 10_000)
        assertEquals(OnChannel.Shows.KEEP, on.shows(now = 10_000))
        assertEquals(OnChannel.Shows.CONNECTING, on.shows(now = 12_000))
    }

    @Test fun joiningClearsAPressWithNoConnection() {
        on.pressed()
        on.joined()
        assertEquals(OnChannel.Shows.CHANNEL, on.shows(now = 0))
    }

    @Test fun aNewChannelShowsConnectingAtOnce() {
        on.joined()
        on.restarted()
        assertEquals(OnChannel.Shows.CONNECTING, on.shows(now = 0))
    }

    @Test fun theGraceLeft() {
        on.joined()
        on.dropped(now = 10_000)
        assertEquals(1_500L, on.graceLeft(now = 10_500))
        assertEquals(null, on.graceLeft(now = 12_000))
    }

    // RFC 0008: CLOSED, not CONNECTING, until it's back on its Channel.
    @Test fun aClosedAccountShowsClosedAtOnce() {
        on.joined()
        on.accountClosed()
        assertFalse(on.isOn)
        assertEquals("no grace: it isn't coming back by itself", OnChannel.Shows.CLOSED, on.shows(now = 0))
    }

    @Test fun aPressWhileClosedBuzzesAndStillShowsClosed() {
        on.accountClosed()
        assertTrue(on.pressed())
        assertEquals(OnChannel.Shows.CLOSED, on.shows(now = 0))
    }

    @Test fun backOnItsChannelClosedGoes() {
        on.accountClosed()
        on.restarted()
        assertEquals(OnChannel.Shows.CONNECTING, on.shows(now = 0))
        on.accountClosed()
        on.joined()
        assertEquals(OnChannel.Shows.CHANNEL, on.shows(now = 0))
    }
}
