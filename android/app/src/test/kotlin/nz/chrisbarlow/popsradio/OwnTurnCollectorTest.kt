package nz.chrisbarlow.popsradio

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Test
import java.nio.ByteBuffer
import java.nio.ByteOrder

/**
 * This R1's own Turn, kept as it was sent (Pre-roll included) for its Transcript (#99):
 * it wraps what TurnSender sends, so it holds exactly the Frames that went out.
 */
class OwnTurnCollectorTest {
    private val wire = mutableListOf<String>()
    private val turns = mutableListOf<OwnTurnCollector.Turn>()
    private val c = OwnTurnCollector(object : TurnSender.Out {
        override fun floor() { wire += "floor" }
        override fun end() { wire += "end" }
        override fun frame(bytes: ByteArray, pcm: ByteArray) { wire += "frame" }
    }) { turns += it }

    private fun audio(fill: Int) = ByteArray(FrameHeader.PCM_BYTES) { fill.toByte() }
    private fun send(spurt: Int, seq: Int, fill: Int = seq, codec: Int = FrameHeader.CODEC_PCM, bytes: ByteArray = audio(fill)) =
        c.frame(FrameHeader(codec, 3, spurt, seq).frame(bytes), bytes)

    /** The WAV's sample bytes, after its 44-byte header. */
    private fun pcm(t: OwnTurnCollector.Turn) = t.wav.copyOfRange(44, t.wav.size)

    @Test fun everythingStillGoesOut() {
        c.floor(); send(7, 0); c.end()
        assertEquals(listOf("floor", "frame", "end"), wire)
    }

    @Test fun theSentTurnBecomesAWavWithItsWhoAndSpurtAfterEnd() {
        c.floor()
        (0 until 3).forEach { send(7, it, fill = it + 1) }
        assertEquals(0, turns.size) // not until `end` has gone
        c.end()
        val t = turns.single()
        assertEquals(3, t.who)
        assertEquals(7, t.spurt)
        assertEquals(0.06, t.seconds, 1e-9)
        assertArrayEquals(audio(1) + audio(2) + audio(3), pcm(t))
    }

    @Test fun preRollAndLiveFramesFromTurnSenderAreAllKept() {
        val queued = ArrayDeque<ByteArray>()
        val source = object : FrameSource {
            override fun start() {}
            override fun stop() {}
            override fun discard() { queued.clear() }
            override fun drain() = buildList { while (queued.isNotEmpty()) add(SourceFrame.pcm(queued.removeFirst())) }
        }
        val sender = TurnSender(source, c).apply { you = 5 }
        sender.down()
        queued += audio(1); queued += audio(2) // Pre-roll, captured before granted
        sender.granted()
        queued += audio(3); sender.tick()
        sender.up()
        val t = turns.single()
        assertEquals(5, t.who)
        assertEquals(0, t.spurt)
        assertArrayEquals(audio(1) + audio(2) + audio(3), pcm(t))
    }

    @Test fun theWavHeaderIs16kMono16Bit() {
        c.floor(); send(7, 0); c.end()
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

    @Test fun aTurnTheServiceEndsIsSentToo() {
        c.floor(); send(7, 0)
        c.ended() // silence or the 60 s limit: no `end` from us, but the Turn is over
        assertEquals(7, turns.single().spurt)
    }

    @Test fun theServicesEchoOfOurEndSendsNothingMore() {
        c.floor(); send(7, 0); c.end()
        c.ended() // `end` comes back to the Talker too
        assertEquals(1, turns.size)
    }

    @Test fun aDroppedConnectionThrowsTheTurnAway() {
        c.floor(); send(7, 0)
        c.reset(); c.end()
        assertEquals(0, turns.size)
    }

    @Test fun aDeniedTurnSendsNothing() {
        c.floor(); c.end() // no Frames went out
        assertEquals(0, turns.size)
    }

    @Test fun aNewFloorStartsAFreshTurn() {
        c.floor(); send(7, 0, fill = 1)
        c.floor(); send(8, 0, fill = 2); c.end()
        assertEquals(8, turns.single().spurt)
        assertArrayEquals(audio(2), pcm(turns.single()))
    }

    @Test fun onlyWhole20msOfPcmIsKept() {
        c.floor()
        send(7, 1, bytes = ByteArray(100))
        c.end()
        assertEquals(0, turns.size)
    }

    /** protocol.md "Transcripts": with codec 1 the WAV is made from the audio the Talker fed its encoder. */
    @Test fun aCodec1TurnBecomesAWavOfItsCapturedPcm() {
        c.floor()
        c.frame(FrameHeader(1, 3, 7, 0).frame(byteArrayOf(9, 9, 9)), audio(1))
        c.frame(FrameHeader(1, 3, 7, 1).frame(byteArrayOf(8, 8)), audio(2))
        c.end()
        val t = turns.single()
        assertEquals(0.04, t.seconds, 1e-9)
        assertArrayEquals(audio(1) + audio(2), pcm(t))
    }
}
