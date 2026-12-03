package nz.chrisbarlow.popsradio

/**
 * Turns the R1 wheel's DPAD events into Channel moves (#57). The wheel is a Hall-sensor
 * wheel that turns smoothly, with no clicks to feel, and sends events about 100 ms apart
 * as it turns. A short deliberate turn sends 5 or 6 (measured on R1 B with getevent on
 * 3 December 2026; the R1 Flashing Runbook's "about 23" was too many), so this counts
 * events, not presses, and the app plays a tick for each move.
 *
 * - The first move comes after [firstMoveAfter] events, so a turn a little shorter
 *   than usual still counts. Each further move in the same turn takes [eventsPerMove].
 * - Turning the other way starts the count again.
 * - After [idleResetMs] without events, a leftover part-step is forgotten, so nudges
 *   don't add up into a move.
 */
class Wheel(
    private val eventsPerMove: Int = 6,
    private val firstMoveAfter: Int = 4,
    private val idleResetMs: Long = 600,
) {
    private var count = 0      // events towards the next move, in [dir]
    private var dir = 0
    private var lastAt = Long.MIN_VALUE
    private var moved = false  // already moved in this turn of the wheel

    /** One wheel event, +1 or -1, at [now]. Returns +1 or -1 when it's a move, else null. */
    fun step(direction: Int, now: Long): Int? {
        if (now - lastAt > idleResetMs || direction != dir) { count = 0; moved = false; dir = direction }
        lastAt = now
        count++
        val needed = if (moved) eventsPerMove else firstMoveAfter
        if (count < needed) return null
        // A whole step is spent, even on the early first move, so the rest of that
        // short turn doesn't count towards the next one.
        count -= eventsPerMove
        moved = true
        return direction
    }

    companion object {
        /** The Channel [by] places after [current] in [channels], wrapping round. */
        fun next(channels: List<String>, current: String, by: Int): String {
            val at = channels.indexOf(current)
            if (at < 0) return channels.first()
            return channels[Math.floorMod(at + by, channels.size)]
        }
    }
}
