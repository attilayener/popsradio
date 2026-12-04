package nz.chrisbarlow.popsradio

import org.junit.Assert.assertEquals
import org.junit.Test

/** Pre-roll, protocol v0.1: keep up to 50 Frames (1 s) until they can be sent. */
class PreRollBufferTest {
    private val b = PreRollBuffer<ByteArray>(maxFrames = 50)
    private fun f(tag: Int) = byteArrayOf(tag.toByte())
    private fun tags(list: List<ByteArray>) = list.map { it[0].toInt() }

    @Test fun drainGivesFramesInOrderAndEmpties() {
        b.add(f(1)); b.add(f(2)); b.add(f(3))
        assertEquals(listOf(1, 2, 3), tags(b.drain()))
        assertEquals(emptyList<Int>(), tags(b.drain()))
    }

    @Test fun keepsAtMost50FramesDroppingTheOldest() {
        for (i in 1..60) b.add(f(i))
        val got = tags(b.drain())
        assertEquals(50, got.size)
        assertEquals(11, got.first())
        assertEquals(60, got.last())
        assertEquals(10, b.dropped)
    }

    @Test fun onceDrainedTheTurnIsLiveAndNothingIsDropped() {
        b.add(f(0)); b.drain() // granted: the Pre-roll went out
        for (i in 1..60) b.add(f(i)) // the main thread fell behind
        val got = tags(b.drain())
        assertEquals(60, got.size) // every live Frame goes out: a dropped one would leave no seq gap
        assertEquals(0, b.dropped)
    }

    @Test fun discardStartsTheNextPressWithTheCapAgain() {
        b.drain()
        b.discard()
        for (i in 1..60) b.add(f(i))
        assertEquals(50, b.drain().size)
    }

    @Test fun discardThrowsEverythingAway() {
        b.add(f(1)); b.add(f(2))
        b.discard()
        assertEquals(emptyList<Int>(), tags(b.drain()))
    }

    @Test fun liveFramesPassStraightThroughAfterADrain() {
        b.add(f(1)); b.drain()
        b.add(f(2))
        assertEquals(listOf(2), tags(b.drain()))
    }

    @Test fun pcmShortsBecomeLittleEndianBytes() {
        val bytes = PreRollBuffer.toLittleEndian(shortArrayOf(0x0102, -2), 2)
        assertEquals(listOf(0x02, 0x01, 0xfe, 0xff), bytes.map { it.toInt() and 0xff })
    }
}
