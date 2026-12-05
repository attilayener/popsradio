package nz.chrisbarlow.popsradio

import org.junit.Assert.assertEquals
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

    @Test fun aClosedAccount() = assertEquals("The Account is closed", of(RadioState.CLOSED).text)

    @Test fun anUnnamedTalker() = assertEquals("Someone is talking", of(RadioState.LISTENING, talker = null).text)

    @Test fun beforeTheChannelIsKnown() = assertEquals("Pop's Radio", of(RadioState.CONNECTING, channel = "").title)
}
