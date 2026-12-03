package nz.chrisbarlow.popsradio

import nz.chrisbarlow.popsradio.WakeTouch.Phase.DOWN
import nz.chrisbarlow.popsradio.WakeTouch.Phase.MOVE
import nz.chrisbarlow.popsradio.WakeTouch.Phase.UP
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** A touch that begins on a dimmed screen only brightens it (#111). */
class WakeTouchTest {
    private val touch = WakeTouch()

    @Test fun aTouchOnABrightScreenGoesThrough() {
        assertFalse(touch.swallows(DOWN, dimmed = false))
        assertFalse(touch.swallows(MOVE, dimmed = false))
        assertFalse(touch.swallows(UP, dimmed = false))
    }

    @Test fun aTouchOnADimmedScreenIsSwallowedFromDownToUp() {
        assertTrue(touch.swallows(DOWN, dimmed = true))
        // The screen is bright from the touch's first moment, but it's still the waking touch:
        // no Turn, no flip, no scroll, and no click when the finger lifts.
        assertTrue(touch.swallows(MOVE, dimmed = false))
        assertTrue(touch.swallows(UP, dimmed = false))
    }

    @Test fun theNextTouchGoesThrough() {
        touch.swallows(DOWN, dimmed = true)
        touch.swallows(UP, dimmed = false)
        assertFalse(touch.swallows(DOWN, dimmed = false))
        assertFalse(touch.swallows(UP, dimmed = false))
    }

    @Test fun aTouchThatBeginsBrightIsNotCutOffByADim() {
        // HOLD TO TALK held: the screen won't dim then, but if it did, the lift must still reach the button.
        touch.swallows(DOWN, dimmed = false)
        assertFalse(touch.swallows(UP, dimmed = true))
    }
}
