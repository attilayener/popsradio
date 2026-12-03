package nz.chrisbarlow.popsradio

import org.junit.Assert.assertEquals
import org.junit.Test

/**
 * The R1's wheel sends DPAD up and down, about 23 events for one felt click
 * (R1 Flashing Runbook), so it counts events, not presses.
 */
class WheelTest {
    private val wheel = Wheel(stepsPerClick = 23, firstMoveAfter = 15, idleResetMs = 600)
    private var now = 0L

    /** [n] events in [dir], 5 ms apart; returns the moves they made. */
    private fun turn(dir: Int, n: Int): List<Int> = (1..n).mapNotNull { now += 5; wheel.step(dir, now) }

    @Test fun oneFeltClickMovesOnce() = assertEquals(listOf(1), turn(+1, 23))

    @Test fun aSmallerClickStillMovesOnce() = assertEquals(listOf(1), turn(+1, 17))

    @Test fun aBiggerClickStillMovesOnce() = assertEquals(listOf(1), turn(+1, 30))

    @Test fun aNudgeDoesNothing() = assertEquals(emptyList<Int>(), turn(+1, 10))

    @Test fun downMovesTheOtherWay() = assertEquals(listOf(-1), turn(-1, 23))

    @Test fun twoClicksInOneTurnMoveTwice() = assertEquals(listOf(1, 1), turn(+1, 46))

    @Test fun clicksWithAPauseBetweenEachMoveOnce() {
        assertEquals(listOf(1), turn(+1, 23)); now += 1000
        assertEquals(listOf(1), turn(+1, 23))
    }

    @Test fun aLeftoverNudgeIsForgottenAfterAPause() {
        assertEquals(emptyList<Int>(), turn(+1, 10)); now += 1000
        assertEquals(emptyList<Int>(), turn(+1, 10))
    }

    @Test fun turningBackStartsCountingAgain() {
        assertEquals(emptyList<Int>(), turn(+1, 12))
        assertEquals(listOf(-1), turn(-1, 20))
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
