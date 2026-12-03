package nz.chrisbarlow.popsradio

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** The chirp on `granted` mustn't go out in the Turn: capture is muted while it plays (#46). */
class CaptureMuteTest {
    private val m = CaptureMute()

    @Test fun nothingIsMutedAtFirst() = assertFalse(m.muted(0))

    @Test fun mutedForTheWindowThenNot() {
        m.muteFor(200, now = 1000)
        assertTrue(m.muted(1000))
        assertTrue(m.muted(1199))
        assertFalse(m.muted(1200))
    }

    @Test fun aLaterMuteExtendsTheWindow() {
        m.muteFor(200, now = 0)
        m.muteFor(200, now = 100)
        assertTrue(m.muted(250))
    }

    @Test fun mutedAudioIsSilenceOfTheSameLength() {
        val samples = shortArrayOf(1, -2, 3)
        m.muteFor(200, now = 0)
        m.apply(samples, now = 10)
        assertTrue(samples.all { it == 0.toShort() })
    }

    @Test fun audioOutsideTheWindowIsUntouched() {
        val samples = shortArrayOf(1, -2, 3)
        m.muteFor(200, now = 0)
        m.apply(samples, now = 300)
        assertTrue(samples.contentEquals(shortArrayOf(1, -2, 3)))
    }
}
