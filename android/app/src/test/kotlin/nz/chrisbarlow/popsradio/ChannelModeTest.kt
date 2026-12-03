package nz.chrisbarlow.popsradio

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** The Channel's Transcribe / Private mode (#124, docs/protocol.md "Private"). */
class ChannelModeTest {
    private fun flip(s: String) = ChannelMode.Flip.from(JSONObject(s))
    private fun joined(s: String) = ChannelMode.fromJoined(JSONObject(s))

    // Reading `private` and `joined`'s `private`.

    @Test fun aPrivateMessageIsRead() {
        assertEquals(ChannelMode.Flip(true, 3, "Chris"), flip("""{"t":"private","on":true,"who":3,"name":"Chris"}"""))
        assertEquals(ChannelMode.Flip(false, 1, "Pop"), flip("""{"t":"private","on":false,"who":1,"name":"Pop"}"""))
    }

    @Test fun oneWithoutATrueOrFalseIsIgnored() {
        assertNull(flip("""{"t":"private","who":3,"name":"Chris"}"""))
        assertNull(flip("""{"t":"private","on":"yes","who":3,"name":"Chris"}"""))
        assertNull(flip("""{"t":"private","on":1,"who":3,"name":"Chris"}"""))
    }

    @Test fun oneWithoutANameSaysSomeone() =
        assertEquals(ChannelMode.Flip(true, 0, "Someone"), flip("""{"t":"private","on":true}"""))

    @Test fun anotherMessageIsNotAFlip() = assertNull(flip("""{"t":"end","who":1,"reason":"end"}"""))

    @Test fun joinedGivesTheMode() {
        assertTrue(joined("""{"t":"joined","v":1,"you":3,"members":[],"talking":null,"private":true}"""))
        assertFalse(joined("""{"t":"joined","v":1,"you":3,"members":[],"talking":null,"private":false}"""))
        // A service from before Private: Transcribe.
        assertFalse(joined("""{"t":"joined","v":1,"you":3,"members":[],"talking":null}"""))
        assertFalse(joined("""{"t":"joined","v":1,"you":3,"members":[],"talking":null,"private":"true"}"""))
    }

    // The mode, and what the screen says when it changes.

    @Test fun transcribeUntilToldOtherwise() {
        val m = ChannelMode()
        assertFalse(m.private)
        assertNull(m.banner(0))
    }

    @Test fun joiningSetsTheModeWithNoBanner() {
        val m = ChannelMode()
        m.joined(true)
        assertTrue(m.private)
        assertNull("joining is not a flip", m.banner(0))
        m.joined(false)
        assertFalse(m.private)
    }

    @Test fun aFlipSaysWhoForFiveSeconds() {
        val m = ChannelMode(bannerMs = 5_000)
        m.flipped(ChannelMode.Flip(true, 3, "Chris"), now = 1_000)
        assertTrue(m.private)
        assertEquals("Chris turned Private on", m.banner(1_000))
        assertEquals("Chris turned Private on", m.banner(5_999))
        assertNull(m.banner(6_000))
        m.flipped(ChannelMode.Flip(false, 1, "Pop"), now = 7_000)
        assertFalse(m.private)
        assertEquals("Pop turned transcripts back on", m.banner(7_000))
    }

    @Test fun aNewFlipReplacesTheBannerAndRestartsItsFiveSeconds() {
        val m = ChannelMode(bannerMs = 5_000)
        m.flipped(ChannelMode.Flip(true, 3, "Chris"), now = 0)
        m.flipped(ChannelMode.Flip(false, 1, "Pop"), now = 4_000)
        assertEquals("Pop turned transcripts back on", m.banner(8_000))
    }

    // Whether our Turn goes for transcription.

    @Test fun aTurnInTranscribeModeIsSent() {
        val m = ChannelMode()
        m.turnStarted()
        assertTrue(m.mayTranscribe())
    }

    @Test fun noTurnIsSentWhilePrivate() {
        val m = ChannelMode()
        m.joined(true)
        m.turnStarted()
        assertFalse(m.mayTranscribe())
    }

    @Test fun turnsAreSentAgainOnceBackToTranscribe() {
        val m = ChannelMode()
        m.joined(true)
        m.turnStarted(); assertFalse(m.mayTranscribe())
        m.flipped(ChannelMode.Flip(false, 2, "Chris"), now = 0)
        m.turnStarted(); assertTrue(m.mayTranscribe())
        m.flipped(ChannelMode.Flip(true, 2, "Chris"), now = 0)
        m.turnStarted(); assertFalse("nor after it flips to Private", m.mayTranscribe())
    }

    @Test fun aTurnThatWasPrivateAtAnyMomentIsNotSent() {
        val m = ChannelMode()
        m.turnStarted()
        m.flipped(ChannelMode.Flip(true, 2, "Chris"), now = 0)
        m.flipped(ChannelMode.Flip(false, 2, "Chris"), now = 0)
        assertFalse("Private while it was held", m.mayTranscribe())
    }

    @Test fun aTurnStartedWhilePrivateIsNotSentEvenIfItEndsInTranscribe() {
        val m = ChannelMode()
        m.joined(true)
        m.turnStarted()
        m.flipped(ChannelMode.Flip(false, 2, "Chris"), now = 0)
        assertFalse(m.mayTranscribe())
    }

    @Test fun aRejoinThatSaysPrivateMarksTheTurnGoingOn() {
        val m = ChannelMode()
        m.turnStarted()
        m.joined(true)
        assertFalse(m.mayTranscribe())
    }
}
