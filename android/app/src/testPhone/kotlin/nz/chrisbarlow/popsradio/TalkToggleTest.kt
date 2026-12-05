package nz.chrisbarlow.popsradio

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** The notification's Talk and the headset button: press to talk, press again to end (#430). */
class TalkToggleTest {
    private val toggle = TalkToggle()

    @Test fun aPressTalksAndTheNextEnds() {
        assertEquals(TalkToggle.Do.DOWN, toggle.press(now = 1_000))
        assertTrue(toggle.down)
        assertEquals(TalkToggle.Do.UP, toggle.press(now = 4_000))
        assertFalse(toggle.down)
        assertEquals(TalkToggle.Do.DOWN, toggle.press(now = 5_000))
    }

    @Test fun aTurnEndsAt60s() {
        toggle.press(now = 1_000)
        assertEquals(60_000L, toggle.left(now = 1_000))
        assertNull(toggle.tick(now = 60_999))
        assertEquals(1L, toggle.left(now = 60_999))
        assertEquals(TalkToggle.Do.UP, toggle.tick(now = 61_000))
        assertFalse(toggle.down)
        assertNull(toggle.tick(now = 70_000)) // once
        assertNull(toggle.left(now = 70_000))
    }

    @Test fun nothingEndsWhileUp() {
        assertNull(toggle.tick(now = 100_000))
        assertNull(toggle.left(now = 100_000))
    }

    @Test fun theTurnEndingElsewhereLeavesNothingToEnd() {
        toggle.press(now = 0)
        assertTrue(toggle.ended()) // the service ended it, or the screen's button came up: it was down
        assertFalse(toggle.down)
        assertFalse(toggle.ended())
        assertNull(toggle.tick(now = 60_000))
        assertEquals(TalkToggle.Do.DOWN, toggle.press(now = 61_000)) // the next press talks again
    }
}
