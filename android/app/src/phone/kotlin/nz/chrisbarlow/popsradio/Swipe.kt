package nz.chrisbarlow.popsradio

import kotlin.math.abs

/**
 * The phone's swipe between Channels (#429), its stand-in for the R1's wheel: a swipe left is
 * the next Channel on the Channel list, a swipe right the one before. Only a clearly sideways
 * swipe of at least [minPx] counts, so scrolling the Transcripts never changes Channel.
 */
class Swipe(private val minPx: Float) {
    /** +1, -1, or null for a finger that moved [dx], [dy] px from where it went down. */
    fun step(dx: Float, dy: Float): Int? = when {
        abs(dx) < minPx || abs(dx) < 2 * abs(dy) -> null
        dx < 0 -> 1
        else -> -1
    }
}
