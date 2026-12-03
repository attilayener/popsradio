package nz.chrisbarlow.popsradio

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** What the radio screen shows while it isn't joined to the Channel (#112, #114). */
class LinkTest {
    private val link = Link(graceMs = 2_000)

    @Test fun notJoinedShowsConnecting() = assertEquals(Link.Shows.CONNECTING, link.shows(now = 0))

    @Test fun joinedShowsTheChannelsOwnState() {
        link.joined()
        assertEquals(Link.Shows.CHANNEL, link.shows(now = 0))
    }

    @Test fun aDropShorterThan2sKeepsTheScreen() {
        link.joined()
        link.dropped(now = 10_000)
        assertEquals(Link.Shows.KEEP, link.shows(now = 10_000))
        assertEquals(Link.Shows.KEEP, link.shows(now = 11_999))
        link.joined() // back on within the 2 s
        assertEquals(Link.Shows.CHANNEL, link.shows(now = 11_999))
    }

    @Test fun aDropOf2sOrMoreShowsConnecting() {
        link.joined()
        link.dropped(now = 10_000)
        assertEquals(Link.Shows.CONNECTING, link.shows(now = 12_000))
    }

    @Test fun aRejoinThatFailsDoesNotBuyMoreTime() {
        link.joined()
        link.dropped(now = 10_000)
        link.dropped(now = 11_500) // the first retry fails too
        assertEquals(Link.Shows.CONNECTING, link.shows(now = 12_000))
    }

    @Test fun failingToJoinAtStartIsNotAGrace() {
        link.dropped(now = 0)
        assertEquals(Link.Shows.CONNECTING, link.shows(now = 0))
    }

    @Test fun aPressWithNoConnectionGivesNotConnected() {
        assertTrue("buzz", link.pressed())
        assertEquals(Link.Shows.NOT_CONNECTED, link.shows(now = 0))
        link.released()
        assertEquals(Link.Shows.CONNECTING, link.shows(now = 0))
    }

    @Test fun aPressDuringAShortDropGivesNotConnectedAtOnce() {
        link.joined()
        link.dropped(now = 10_000)
        assertTrue("buzz", link.pressed())
        assertEquals(Link.Shows.NOT_CONNECTED, link.shows(now = 10_500))
    }

    @Test fun aPressWhileJoinedTalks() {
        link.joined()
        assertFalse("no buzz", link.pressed())
        assertEquals(Link.Shows.CHANNEL, link.shows(now = 0))
    }

    @Test fun aDropWhileTalkingIsConnectingNotNotConnected() {
        // The button was pressed on the Channel, then the link went: no buzz, so not NOT CONNECTED.
        link.joined()
        link.pressed()
        link.dropped(now = 10_000)
        assertEquals(Link.Shows.KEEP, link.shows(now = 10_000))
        assertEquals(Link.Shows.CONNECTING, link.shows(now = 12_000))
    }

    @Test fun joiningClearsAPressWithNoConnection() {
        link.pressed()
        link.joined()
        assertEquals(Link.Shows.CHANNEL, link.shows(now = 0))
    }

    @Test fun aNewChannelShowsConnectingAtOnce() {
        link.joined()
        link.restarted()
        assertEquals(Link.Shows.CONNECTING, link.shows(now = 0))
    }

    @Test fun theGraceEndsAt() {
        link.joined()
        link.dropped(now = 10_000)
        assertEquals(12_000L, link.graceEndsAt)
    }
}
