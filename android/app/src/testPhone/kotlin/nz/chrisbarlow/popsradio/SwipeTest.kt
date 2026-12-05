package nz.chrisbarlow.popsradio

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** Swiping left and right changes Channel on the phone (#429), as the R1's wheel does. */
class SwipeTest {
    private val swipe = Swipe(minPx = 100f)

    @Test fun leftIsTheNextChannel() = assertEquals(1, swipe.step(dx = -300f, dy = 20f))

    @Test fun rightIsTheOneBefore() = assertEquals(-1, swipe.step(dx = 300f, dy = -20f))

    @Test fun aShortSwipeIsNothing() = assertNull(swipe.step(dx = -99f, dy = 0f))

    @Test fun aScrollIsNothing() {
        assertNull(swipe.step(dx = -150f, dy = 400f)) // the Transcripts scrolling
        assertNull(swipe.step(dx = 200f, dy = 101f)) // too slanted to tell
    }
}
