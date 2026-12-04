package nz.chrisbarlow.popsradio

/**
 * The Talker's side of a Turn, protocol v0.1 ("Turn-taking" and "Pre-roll"), with no
 * socket and no Android in it, so the JVM tests can drive it.
 *
 * - Button down: the source starts and `floor` goes out.
 * - `granted`: what the source captured goes out from `seq` 0, then live on each tick.
 * - `denied`: the captured audio is thrown away.
 * - Button up before `granted`: wait for the answer; on `granted`, send what was
 *   captured, then `end`.
 */
class TurnSender(private val source: FrameSource, private val out: Out) {

    interface Out {
        fun floor()
        fun end()
        /** One Frame for the wire, and the PCM it was made from (the recording POSTed for transcribing). */
        fun frame(bytes: ByteArray, pcm: ByteArray)
    }

    enum class State { IDLE, ASKING_HELD, ASKING_RELEASED, SENDING }

    var state = State.IDLE
        private set

    /** Our sender id, from `joined`. */
    var you = 0

    /** The last spurt sent: the next `floor` is one more. */
    var spurt = -1

    private var seq = 0

    /**
     * Pressed again while the last press still waits for its answer. It asks for the
     * Floor once that Turn is settled: its audio and `end` sent, or `denied`. Until
     * then the source is still holding the last press's audio, so it can't start yet.
     */
    private var queued = false

    fun down() {
        if (state == State.ASKING_RELEASED) { queued = true; return }
        if (state != State.IDLE) return
        spurt = (spurt + 1) and 0xffff
        seq = 0
        source.start()
        state = State.ASKING_HELD
        out.floor()
    }

    fun up() {
        if (queued) { queued = false; return } // the queued press came up before it could ask
        when (state) {
            State.ASKING_HELD -> { source.stop(); state = State.ASKING_RELEASED }
            State.SENDING -> { source.stop(); flush(); out.end(); state = State.IDLE }
            else -> Unit
        }
    }

    /** `granted` arrived. True if the Turn is live, false if the button already came up. */
    fun granted(): Boolean = when (state) {
        State.ASKING_HELD -> { state = State.SENDING; flush(); true }
        State.ASKING_RELEASED -> { flush(); out.end(); state = State.IDLE; askIfQueued(); false }
        State.SENDING -> true // asked again while holding: still ours
        State.IDLE -> false
    }

    fun denied() {
        if (state != State.ASKING_HELD && state != State.ASKING_RELEASED) return
        source.stop(); source.discard()
        state = State.IDLE
        askIfQueued()
    }

    private fun askIfQueued() {
        if (!queued) return
        queued = false
        down()
    }

    /** Every 20 ms: send whatever the source has ready. */
    fun tick() {
        if (state == State.SENDING) flush()
    }

    /** The service ended our Turn (silence or the 60 s limit): stop sending. */
    fun endedByService() {
        if (state == State.IDLE) return
        source.stop(); source.discard()
        state = State.IDLE
    }

    /** The connection dropped: forget the Turn. */
    fun reset() {
        if (state != State.IDLE) { source.stop(); source.discard() }
        state = State.IDLE
        queued = false
    }

    private fun flush() {
        for (f in source.drain()) {
            out.frame(FrameHeader(f.codec, you, spurt, seq).frame(f.payload), f.pcm)
            seq = (seq + 1) and 0xffff
        }
    }
}
