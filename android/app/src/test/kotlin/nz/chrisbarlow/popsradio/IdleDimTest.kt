package nz.chrisbarlow.popsradio

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** The radio screen stays on to stay connected, so it dims when nothing happens (#96). */
class IdleDimTest {
    private val d = IdleDim(idleMs = 30_000).apply { active(now = 0) }

    @Test fun brightUntil30sIdle() = assertFalse(d.dim(now = 29_999, busy = false))

    @Test fun dimAfter30sIdle() = assertTrue(d.dim(now = 30_000, busy = false))

    @Test fun activityBrightensAtOnce() {
        assertTrue(d.dim(now = 40_000, busy = false))
        d.active(now = 40_000)
        assertFalse(d.dim(now = 40_000, busy = false))
        assertFalse(d.dim(now = 69_999, busy = false))
        assertTrue(d.dim(now = 70_000, busy = false))
    }

    @Test fun neverDimDuringATurn() = assertFalse(d.dim(now = 600_000, busy = true))

    @Test fun theIdleClockRunsFromTheEndOfATurn() {
        // A long Turn with no other activity: when it ends, that counts as activity.
        d.active(now = 90_000)
        assertFalse(d.dim(now = 100_000, busy = false))
    }
}
