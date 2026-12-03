package nz.chrisbarlow.popsradio

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import java.nio.ByteBuffer
import java.nio.ByteOrder

/** Each heard Turn, kept as a WAV for its Transcript (#99), as talk.html's TurnCollector does. */
class TurnCollectorTest {
    private val turns = mutableListOf<TurnCollector.Turn>()
    private val c = TurnCollector { turns += it }

    private fun audio(fill: Int) = ByteArray(FrameHeader.PCM_BYTES) { fill.toByte() }
    private fun hear(sender: Int, spurt: Int, seq: Int, fill: Int = seq, codec: Int = FrameHeader.CODEC_PCM, bytes: ByteArray = audio(fill)) =
        c.frame(FrameHeader(codec, sender, spurt, seq), bytes)

    /** The WAV's sample bytes, after its 44-byte header. */
    private fun pcm(t: TurnCollector.Turn) = t.wav.copyOfRange(44, t.wav.size)

    @Test fun aTurnBecomesAWavWhenItEnds() {
        (0 until 3).forEach { hear(sender = 2, spurt = 0, seq = it, fill = it + 1) }
        c.ended(2)
        val t = turns.single()
        assertEquals(2, t.sender)
        assertEquals(0.06, t.seconds, 1e-9)
        assertArrayEquals(audio(1) + audio(2) + audio(3), pcm(t))
    }

    @Test fun theWavHeaderIs16kMono16Bit() {
        hear(2, 0, 0); c.ended(2)
        val w = turns.single().wav
        val b = ByteBuffer.wrap(w).order(ByteOrder.LITTLE_ENDIAN)
        assertEquals("RIFF", String(w, 0, 4)); assertEquals("WAVE", String(w, 8, 4)); assertEquals("data", String(w, 36, 4))
        assertEquals(36 + FrameHeader.PCM_BYTES, b.getInt(4))
        assertEquals(1, b.getShort(20).toInt()) // PCM
        assertEquals(1, b.getShort(22).toInt()) // mono
        assertEquals(16_000, b.getInt(24))
        assertEquals(32_000, b.getInt(28))
        assertEquals(16, b.getShort(34).toInt())
        assertEquals(FrameHeader.PCM_BYTES, b.getInt(40))
    }

    @Test fun framesOutOfOrderGoInSeqOrderAndGapsAreSilent() {
        hear(2, 0, 0, fill = 1); hear(2, 0, 3, fill = 4); hear(2, 0, 2, fill = 3) // seq 1 never arrives
        c.ended(2)
        assertArrayEquals(audio(1) + audio(0) + audio(3) + audio(4), pcm(turns.single()))
    }

    @Test fun itStartsFromTheFirstSeqHeard() {
        hear(2, 0, 40, fill = 7); hear(2, 0, 41, fill = 8); hear(2, 0, 39, fill = 9) // before the start: dropped
        c.ended(2)
        assertArrayEquals(audio(7) + audio(8), pcm(turns.single()))
    }

    @Test fun aNewSpurtStartsANewTurn() {
        hear(2, 0, 0, fill = 1); hear(2, 1, 0, fill = 5)
        c.ended(2)
        assertArrayEquals(audio(5), pcm(turns.single()))
    }

    @Test fun theEndOfSomeoneElsesTurnGivesNothing() {
        hear(2, 0, 0); c.ended(3)
        assertEquals(0, turns.size)
    }

    @Test fun aDroppedConnectionThrowsTheHalfHeardTurnAway() {
        hear(2, 0, 0); c.stop(); c.ended(2)
        assertEquals(0, turns.size)
    }

    @Test fun onlyWholeCodec0Frames() {
        hear(2, 0, 0, codec = 1)
        hear(2, 0, 1, bytes = ByteArray(100))
        c.ended(2)
        assertEquals(0, turns.size)
    }

    @Test fun anEndWithNothingHeardGivesNothing() {
        c.ended(2)
        assertNull(turns.firstOrNull())
    }
}
