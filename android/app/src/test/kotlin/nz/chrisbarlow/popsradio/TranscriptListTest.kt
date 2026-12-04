package nz.chrisbarlow.popsradio

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** The R1's scroll-back list of the Channel's Transcripts (#116). */
class TranscriptListTest {
    private val list = TranscriptList().apply { channel("family") }

    private fun t(spurt: Int) = Transcript(1, spurt, "Words $spurt")

    @Test fun startsEmpty() = assertTrue(TranscriptList().items.isEmpty())

    @Test fun newestIsFirst() {
        list.add(t(1)); list.add(t(2)); list.add(t(3))
        assertEquals(listOf(3, 2, 1), list.items.map { it.spurt })
    }

    @Test fun keepsTheLastTwenty() {
        (1..25).forEach { list.add(t(it)) }
        assertEquals(20, list.items.size)
        assertEquals(25, list.items.first().spurt)
        assertEquals(6, list.items.last().spurt)
    }

    @Test fun aChannelChangeClearsIt() {
        list.add(t(1))
        assertTrue(list.channel("test"))
        assertTrue(list.items.isEmpty())
    }

    @Test fun theSameChannelAgainKeepsIt() {
        list.add(t(1))
        assertFalse(list.channel("family")) // a restart for a new name or microphone, on the same Channel
        assertEquals(listOf(1), list.items.map { it.spurt })
    }

    // #120: the Channel's recent Transcripts, sent on each join, oldest first.

    @Test fun theJoinListReplacesIt() {
        list.add(t(1)); list.add(t(2))
        list.replace(listOf(t(2), t(3))) // a rejoin after a drop: 2 again, and 3 missed while off
        assertEquals(listOf(3, 2), list.items.map { it.spurt })
    }

    @Test fun theJoinListKeepsTheNewestTwenty() {
        list.replace((1..25).map { t(it) })
        assertEquals(20, list.items.size)
        assertEquals(25, list.items.first().spurt)
    }

    @Test fun anEmptyJoinListEmptiesIt() {
        list.add(t(1))
        list.replace(emptyList())
        assertTrue(list.items.isEmpty())
    }
}
