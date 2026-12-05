package nz.chrisbarlow.popsradio

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** The phone counts each heard Turn's Frames for the log, which CI checks (#429). */
class HeardTurnsTest {
    private val heard = HeardTurns()
    private fun frame(sender: Int, spurt: Int, seq: Int, codec: Int = FrameHeader.CODEC_OPUS) =
        heard.frame(FrameHeader(codec, sender, spurt, seq))

    @Test fun aTurnIsCountedAtItsEnd() {
        for (seq in 0 until 150) frame(sender = 2, spurt = 0, seq = seq)
        assertEquals("Heard a Turn from 2, spurt 0: 150 Frames, seq 0 to 149, codec 1", heard.ended(2))
    }

    @Test fun nothingHeardIsNothingToSay() = assertNull(heard.ended(2))

    @Test fun eachTurnIsCountedOnItsOwn() {
        frame(2, 0, 0); frame(2, 0, 1)
        heard.ended(2)
        frame(2, 1, 0)
        assertEquals("Heard a Turn from 2, spurt 1: 1 Frames, seq 0 to 0, codec 1", heard.ended(2))
    }

    @Test fun aDropForgetsTheTurn() {
        frame(2, 0, 0)
        heard.stop()
        assertNull(heard.ended(2))
    }
}
