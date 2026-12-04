package nz.chrisbarlow.popsradio

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

/** The Talker's side of a Turn, as protocol v0.1 sets out (Turn-taking, Pre-roll). */
class TurnSenderTest {
    /** A source that hands over whatever the test queues, and records what it was told. */
    private class FakeSource : FrameSource {
        val queued = ArrayDeque<ByteArray>()
        val calls = mutableListOf<String>()
        override fun start() { calls += "start" }
        override fun stop() { calls += "stop" }
        override fun discard() { calls += "discard"; queued.clear() }
        override fun drain(): List<SourceFrame> = buildList { while (queued.isNotEmpty()) add(SourceFrame.pcm(queued.removeFirst())) }
    }

    private val wire = mutableListOf<String>()
    private lateinit var source: FakeSource
    private lateinit var turn: TurnSender

    @Before fun setUp() {
        source = FakeSource()
        turn = TurnSender(source, object : TurnSender.Out {
            override fun floor() { wire += "floor" }
            override fun end() { wire += "end" }
            override fun frame(bytes: ByteArray, pcm: ByteArray) {
                val h = FrameHeader.read(bytes)!!
                wire += "frame s${h.sender} t${h.spurt} q${h.seq} a${bytes[8]}"
            }
        })
        turn.you = 4
    }

    private fun audio(vararg tags: Int) = tags.forEach { source.queued += byteArrayOf(it.toByte()) }

    @Test fun buttonDownStartsTheSourceAndAsksForTheFloor() {
        turn.down()
        assertEquals(listOf("start"), source.calls)
        assertEquals(listOf("floor"), wire)
    }

    @Test fun preRollGoesOutFromSeq0OnGrantedThenLive() {
        turn.down()
        audio(1, 2, 3) // captured before granted
        assertEquals(listOf("floor"), wire)
        turn.granted()
        audio(4)
        turn.tick()
        turn.up()
        assertEquals(listOf("floor", "frame s4 t0 q0 a1", "frame s4 t0 q1 a2", "frame s4 t0 q2 a3", "frame s4 t0 q3 a4", "end"), wire)
    }

    @Test fun nothingIsSentBeforeGranted() {
        turn.down()
        audio(1)
        turn.tick()
        assertEquals(listOf("floor"), wire)
    }

    @Test fun deniedThrowsThePreRollAway() {
        turn.down()
        audio(1, 2)
        turn.denied()
        turn.tick()
        assertEquals(listOf("floor"), wire)
        assertTrue("discard" in source.calls)
        assertEquals(TurnSender.State.IDLE, turn.state)
    }

    @Test fun releasedBeforeGrantedStillSendsItsAudioThenEnd() {
        turn.down()
        audio(1, 2)
        turn.up()
        assertEquals(listOf("floor"), wire) // waits for the answer
        assertFalse(turn.granted()) // the Turn is already over: no chirp
        assertEquals(listOf("floor", "frame s4 t0 q0 a1", "frame s4 t0 q1 a2", "end"), wire)
        assertEquals(TurnSender.State.IDLE, turn.state)
    }

    @Test fun grantedWhileHeldSaysTheTurnIsLive() {
        turn.down()
        assertTrue(turn.granted())
        assertEquals(TurnSender.State.SENDING, turn.state)
    }

    @Test fun eachFloorIsTheNextSpurtAndSeqStartsAgain() {
        turn.down(); turn.granted(); audio(1); turn.up()
        turn.down(); turn.granted(); audio(2); turn.up()
        assertEquals(listOf("floor", "frame s4 t0 q0 a1", "end", "floor", "frame s4 t1 q0 a2", "end"), wire)
    }

    @Test fun spurtWrapsAfter65535() {
        turn.spurt = 65534 // the next floor is 65535, then 0
        turn.down(); turn.granted(); audio(1); turn.up()
        turn.down(); turn.granted(); audio(2); turn.up()
        assertTrue("frame s4 t65535 q0 a1" in wire)
        assertTrue("frame s4 t0 q0 a2" in wire)
    }

    @Test fun theServiceEndingOurTurnStopsSending() {
        turn.down(); turn.granted()
        turn.endedByService()
        audio(1)
        turn.tick()
        turn.up()
        assertEquals(listOf("floor"), wire)
        assertEquals(TurnSender.State.IDLE, turn.state)
    }

    @Test fun aPressWhileTheLastOneAwaitsGrantedAsksOnceItsEndHasGone() {
        turn.down(); audio(1); turn.up() // released before granted
        turn.down()                      // pressed again before the answer
        assertEquals(listOf("floor"), wire)
        assertFalse(turn.granted())      // the first press's Turn: its audio, then end
        assertEquals(listOf("floor", "frame s4 t0 q0 a1", "end", "floor"), wire)
        assertEquals(TurnSender.State.ASKING_HELD, turn.state)
        assertTrue(turn.granted())       // the held press's own Turn
        audio(2); turn.tick()
        assertTrue("frame s4 t1 q0 a2" in wire)
    }

    @Test fun aPressWhileTheLastOneAwaitsDeniedAsksAfterTheDenial() {
        turn.down(); turn.up(); turn.down()
        turn.denied()
        assertEquals(listOf("floor", "floor"), wire)
        assertEquals(TurnSender.State.ASKING_HELD, turn.state)
    }

    @Test fun aQueuedPressReleasedBeforeTheAnswerIsForgotten() {
        turn.down(); turn.up(); turn.down(); turn.up()
        turn.granted()
        assertEquals(listOf("floor", "end"), wire)
        assertEquals(TurnSender.State.IDLE, turn.state)
    }

    @Test fun aSecondDownWhileBusyIsIgnored() {
        turn.down(); turn.down()
        assertEquals(listOf("floor"), wire)
    }

    @Test fun disconnectingThrowsEverythingAway() {
        turn.down(); audio(1)
        turn.reset()
        assertFalse(turn.granted())
        assertEquals(listOf("floor"), wire)
        assertEquals(TurnSender.State.IDLE, turn.state)
    }

    @Test fun silentSourceGivesOne640ByteFrameEachTick() {
        val s = SilentSource()
        assertEquals(0, s.drain().size)
        s.start()
        val got = s.drain()
        assertEquals(1, got.size)
        assertEquals(640, got[0].payload.size)
        assertTrue(got[0].payload.all { it == 0.toByte() })
        s.stop()
        assertEquals(0, s.drain().size)
    }
}
