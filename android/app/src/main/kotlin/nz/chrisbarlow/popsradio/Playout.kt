package nz.chrisbarlow.popsradio

import java.util.TreeMap

/**
 * Puts heard Frames in playing order, protocol v0.1. Plain Kotlin and thread-safe:
 * the network thread adds Frames, and the playback thread asks for the next 20 ms.
 *
 * - A Turn starts playing [startDelayMs] after its first Frame arrives.
 * - A gap in `seq` (a later Frame is here, the next isn't) plays as silence.
 * - If nothing has arrived yet (the network stalled), it plays silence and keeps
 *   waiting for the late Frame: Frames come over one WebSocket, so late isn't lost.
 * - After a stall, once more than [catchUpMs] is buffered beyond [startDelayMs], it
 *   skips the oldest Frames to win back the delay the stall added, and no more. So a
 *   Pre-roll burst at the start of a Turn is never skipped: it's the first word.
 * - A new `sender` or `spurt` is a new Turn. It plays after the one before drains.
 * - After `end`, the Turn plays out what's left and stops.
 */
class Playout(private val startDelayMs: Long = 80, private val catchUpMs: Long = 200) {

    private class Turn(val sender: Int, val spurt: Int, val firstAt: Long) {
        val frames = TreeMap<Int, ByteArray>() // seq -> audio
        var next = 0                            // the seq to play next
        var started = false
        var ended = false
        var stallDebt = 0                       // Frames of delay stalls have added
    }

    private val turns = ArrayDeque<Turn>()
    private val targetFrames = (startDelayMs / FrameHeader.FRAME_MS).toInt()
    private val catchUpFrames = (catchUpMs / FrameHeader.FRAME_MS).toInt()

    /** Frames played, gaps filled with silence, stalls waited out, and Frames skipped to catch up. */
    var played = 0; private set
    var gaps = 0; private set
    var stalls = 0; private set
    var skipped = 0; private set

    /** Turns that have started playing, and Turns that have played out to the end. */
    var turnsStarted = 0; private set
    var turnsFinished = 0; private set

    @Synchronized fun frame(header: FrameHeader, audio: ByteArray, now: Long) {
        val last = turns.lastOrNull()
        val turn = if (last != null && last.sender == header.sender && last.spurt == header.spurt) last
        else Turn(header.sender, header.spurt, now).also { t ->
            last?.ended = true // a new Turn means the last one is over, end or not
            turns.addLast(t)
            t.next = header.seq // Frames before the first one heard can't arrive later
        }
        if (header.seq < turn.next || turn.frames.size >= MAX_FRAMES) return
        turn.frames[header.seq] = audio
    }

    /** `end` for [who]'s Turn: play out what's here, then stop. */
    @Synchronized fun ended(who: Int) {
        turns.lastOrNull { it.sender == who }?.ended = true
    }

    /** The next 20 ms to play at [now], or null when there's nothing to play. */
    @Synchronized fun next(now: Long): ByteArray? {
        while (true) {
            val turn = turns.firstOrNull() ?: return null
            if (!turn.started) {
                if (now < turn.firstAt + startDelayMs) return null
                turn.started = true
                turnsStarted++
            }
            catchUp(turn)
            turn.frames.remove(turn.next)?.let { played++; turn.next++; return it }
            if (turn.frames.isNotEmpty()) { gaps++; turn.next++; return silence() }
            if (!turn.ended) { stalls++; turn.stallDebt++; return silence() }
            turns.removeFirst() // drained: on to the next Turn, if one is waiting
            turnsFinished++
        }
    }

    private fun catchUp(turn: Turn) {
        if (turn.stallDebt == 0 || turn.frames.isEmpty()) return
        val buffered = turn.frames.lastKey() - turn.next + 1
        if (buffered <= targetFrames + catchUpFrames) return
        val skip = minOf(turn.stallDebt, buffered - targetFrames)
        repeat(skip) { turn.frames.remove(turn.next); turn.next++ }
        turn.stallDebt -= skip
        skipped += skip
    }

    /** True while a Turn is playing or waiting to play. */
    @get:Synchronized val busy get() = turns.isNotEmpty()

    @Synchronized fun reset() = turns.clear()

    private fun silence() = ByteArray(FrameHeader.PCM_BYTES)

    companion object {
        const val MAX_FRAMES = 3_000 // 60 s, the longest Turn
    }
}
