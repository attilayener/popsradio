package nz.chrisbarlow.popsradio

import org.junit.Assert.assertEquals
import org.junit.Test

/**
 * The R1's wheel sends DPAD up and down, 5 or 6 events about 100 ms apart for one
 * felt click (measured on R1 B with getevent, 3 December 2026), so it counts events,
 * not presses. These tests use the app's defaults.
 */
class WheelTest {
    private val wheel = Wheel()
    private var now = 0L

    /** [n] events in [dir], 100 ms apart, as the R1 sends them; returns the moves they made. */
    private fun turn(dir: Int, n: Int): List<Int> = (1..n).mapNotNull { now += 100; wheel.step(dir, now) }

    @Test fun oneFeltClickMovesOnce() = assertEquals(listOf(1), turn(+1, 6))

    @Test fun aSmallerClickStillMovesOnce() = assertEquals(listOf(1), turn(+1, 4))

    @Test fun aBiggerClickStillMovesOnce() = assertEquals(listOf(1), turn(+1, 8))

    @Test fun aNudgeDoesNothing() = assertEquals(emptyList<Int>(), turn(+1, 3))

    @Test fun downMovesTheOtherWay() = assertEquals(listOf(-1), turn(-1, 6))

    @Test fun twoClicksInOneTurnMoveTwice() = assertEquals(listOf(1, 1), turn(+1, 12))

    @Test fun clicksWithAPauseBetweenEachMoveOnce() {
        assertEquals(listOf(1), turn(+1, 5)); now += 1000
        assertEquals(listOf(1), turn(+1, 6))
    }

    @Test fun aLeftoverNudgeIsForgottenAfterAPause() {
        assertEquals(emptyList<Int>(), turn(+1, 3)); now += 1000
        assertEquals(emptyList<Int>(), turn(+1, 3))
    }

    @Test fun turningBackStartsCountingAgain() {
        assertEquals(emptyList<Int>(), turn(+1, 3))
        assertEquals(listOf(-1), turn(-1, 5))
    }

    @Test fun channelsWrapAround() {
        val list = listOf("family", "test")
        assertEquals("test", Wheel.next(list, "family", +1))
        assertEquals("family", Wheel.next(list, "test", +1))
        assertEquals("test", Wheel.next(list, "family", -1))
    }

    @Test fun aChannelNotInTheListMovesToTheStart() =
        assertEquals("family", Wheel.next(listOf("family", "test"), "other", +1))
}
