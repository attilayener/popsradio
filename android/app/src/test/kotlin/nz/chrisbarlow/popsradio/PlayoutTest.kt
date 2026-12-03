package nz.chrisbarlow.popsradio

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** Playback rules, protocol v0.1 ("Audio frames" and "What clients show and play"). */
class PlayoutTest {
    private val p = Playout(startDelayMs = 80)

    /** A one-byte payload tagged with its seq, so the test can see what plays. */
    private fun heard(sender: Int, spurt: Int, seq: Int, now: Long) =
        p.frame(FrameHeader(0, sender, spurt, seq), byteArrayOf((seq + 1).toByte()), now)

    /** What plays at [now]: "-" for nothing, "s" for silence, or the seq tag. */
    private fun play(now: Long): String = when (val out = p.next(now)) {
        null -> "-"
        else -> if (out.all { it == 0.toByte() }) "s" else (out[0] - 1).toString()
    }

    @Test fun nothingPlaysWithoutATurn() = assertEquals("-", play(0))

    @Test fun playbackStarts80msAfterTheFirstFrame() {
        heard(1, 0, 0, now = 1000)
        heard(1, 0, 1, now = 1020)
        assertEquals("-", play(1000))
        assertEquals("-", play(1079))
        assertEquals("0", play(1080))
        assertEquals("1", play(1100))
    }

    @Test fun aGapInSeqPlaysAsSilence() {
        heard(1, 0, 0, 0); heard(1, 0, 1, 0); heard(1, 0, 3, 0)
        assertEquals(listOf("0", "1", "s", "3"), (1..4).map { play(100) })
    }

    @Test fun silenceFillsAStallWithoutSkippingTheLateFrame() {
        heard(1, 0, 0, 0)
        assertEquals("0", play(80))
        assertEquals("s", play(100)) // seq 1 is late: play silence, keep waiting for it
        heard(1, 0, 1, 110)
        assertEquals("1", play(120))
        assertEquals(1, p.stalls)
    }

    @Test fun theTurnDrainsAfterEndThenStops() {
        heard(1, 0, 0, 0); heard(1, 0, 1, 0)
        p.ended(1)
        assertEquals(listOf("0", "1", "-", "-"), (1..4).map { play(100) })
    }

    @Test fun endBeforeThe80msStillPlaysTheTurn() {
        heard(1, 0, 0, 0)
        p.ended(1)
        assertEquals("-", play(10))
        assertEquals("0", play(80))
        assertEquals("-", play(100))
    }

    @Test fun aNewSpurtIsANewTurnAfterTheOldOneDrains() {
        heard(1, 0, 0, 0); heard(1, 0, 1, 0)
        heard(1, 1, 0, 30) // the next Turn arrives before the last one has played out
        assertEquals("0", play(80))
        assertEquals("1", play(100))
        assertEquals("0", play(120)) // its 80 ms has passed already
        assertEquals("s", play(140)) // still its Turn: waiting for seq 1
    }

    @Test fun aNewSenderIsANewTurnWithItsOwn80ms() {
        heard(1, 0, 0, 0)
        p.ended(1)
        assertEquals("0", play(80))
        assertEquals("-", play(100))
        heard(2, 0, 0, 500)
        assertEquals("-", play(560))
        assertEquals("0", play(580))
    }

    @Test fun endForSomeoneElseDoesntEndThisTurn() {
        heard(1, 0, 0, 0)
        p.ended(2)
        assertEquals("0", play(80))
        assertEquals("s", play(100))
    }

    @Test fun aFrameOlderThanWhatsPlayedIsDropped() {
        heard(1, 0, 0, 0); heard(1, 0, 1, 0)
        assertEquals("0", play(80)); assertEquals("1", play(100))
        heard(1, 0, 0, 110) // a repeat
        assertEquals("s", play(120))
    }

    @Test fun resetForgetsEverything() {
        heard(1, 0, 0, 0)
        p.reset()
        assertNull(p.next(200))
    }

    @Test fun countsTurnsStartingAndFinishing() {
        heard(1, 0, 0, 0); heard(1, 0, 1, 0)
        assertEquals(0, p.turnsStarted)
        p.next(80)
        assertEquals(1, p.turnsStarted)
        p.ended(1)
        p.next(100)
        assertEquals(0, p.turnsFinished)
        p.next(120) // drained
        assertEquals(1, p.turnsFinished)
    }

    @Test fun backToBackTurnsEachStartAndFinish() {
        heard(1, 0, 0, 0); p.ended(1)
        heard(2, 0, 0, 10); p.ended(2)
        repeat(4) { p.next(200) }
        assertEquals(2, p.turnsStarted)
        assertEquals(2, p.turnsFinished)
    }

    @Test fun aResetTurnDoesntCountAsFinished() {
        heard(1, 0, 0, 0)
        p.next(80)
        p.reset()
        p.next(100)
        assertEquals(1, p.turnsStarted)
        assertEquals(0, p.turnsFinished)
    }

    @Test fun countsGapsAndFrames() {
        heard(1, 0, 0, 0); heard(1, 0, 2, 0)
        p.ended(1)
        repeat(4) { p.next(100) }
        assertEquals(2, p.played)
        assertEquals(1, p.gaps)
    }
}
