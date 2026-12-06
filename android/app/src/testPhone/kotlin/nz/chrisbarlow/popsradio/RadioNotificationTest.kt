package nz.chrisbarlow.popsradio

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** What the ongoing notification says, while the phone is on a Channel with the screen off (#430). */
class RadioNotificationTest {
    private fun of(state: RadioState?, talker: String? = null, on: Int = 2, channel: String = "kitchen") =
        RadioNotification.of(channel, state, talker, on)

    @Test fun readyNamesTheChannelAndWhosOn() {
        val n = of(RadioState.READY, on = 3)
        assertEquals("#kitchen", n.title)
        assertEquals("3 on", n.text)
        assertEquals("Talk", n.talk)
    }

    @Test fun listeningNamesTheTalker() {
        val n = of(RadioState.LISTENING, talker = "Nana")
        assertEquals("Nana is talking", n.text)
        assertEquals("Talk", n.talk)
    }

    @Test fun talkingOffersTheEnd() {
        val n = of(RadioState.TALKING)
        assertEquals("You're talking", n.text)
        assertEquals("End", n.talk)
    }

    @Test fun askingOffersTheEndToo() {
        assertEquals("Asking for the Floor…", of(RadioState.ASKING).text)
        assertEquals("End", of(RadioState.ASKING).talk)
    }

    @Test fun waitNamesWhoHasTheFloor() {
        val n = of(RadioState.WAIT, talker = "Pop")
        assertEquals("Wait: Pop is talking", n.text)
        assertEquals("End", n.talk)
    }

    @Test fun offTheChannel() {
        assertEquals("Connecting…", of(RadioState.CONNECTING).text)
        assertEquals("Not connected", of(RadioState.NOT_CONNECTED).text)
        assertEquals("Connecting…", of(null).text) // nothing drawn yet
        assertEquals("Talk", of(RadioState.CONNECTING).talk)
    }

    /** Closed (#465): it says CLOSED and the line, and is left behind as the service lets go, with nothing to press. */
    @Test fun aClosedAccount() {
        val n = of(RadioState.CLOSED)
        assertEquals("#kitchen", n.title)
        assertEquals("CLOSED. This Account isn't open just now. Ask its Owner.", n.text)
        assertTrue(n.closed)
    }

    @Test fun onTheChannelItIsntClosed() = assertFalse(of(RadioState.READY).closed)

    @Test fun anUnnamedTalker() = assertEquals("Someone is talking", of(RadioState.LISTENING, talker = null).text)

    @Test fun beforeTheChannelIsKnown() = assertEquals("Pop's Radio", of(RadioState.CONNECTING, channel = "").title)
}
