package nz.chrisbarlow.popsradio

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** A touch that begins on a dimmed screen only brightens it (#111). */
class WakeTouchTest {
    private val touch = WakeTouch()

    @Test fun aTouchOnABrightScreenWorks() {
        touch.down(dimmed = false)
        assertFalse(touch.onlyWakes)
    }

    @Test fun aTouchOnADimmedScreenOnlyWakes() {
        touch.down(dimmed = true)
        assertTrue(touch.onlyWakes)
    }

    @Test fun theNextTouchWorks() {
        touch.down(dimmed = true)
        touch.down(dimmed = false)
        assertFalse(touch.onlyWakes)
    }

    @Test fun nothingIsSwallowedBeforeAnyTouch() = assertFalse(touch.onlyWakes)
}
