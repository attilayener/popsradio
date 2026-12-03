package nz.chrisbarlow.popsradio

/**
 * A touch that begins on a dimmed screen (#96) only brightens it (#111). From that finger
 * going down until it lifts, nothing on the screen sees it: not HOLD TO TALK, not the
 * Private chip, not the strip or the who's-on panel, and a drag doesn't scroll. The next
 * touch works as normal. The side button isn't a touch: it always talks.
 * Plain Kotlin, so the JVM tests can check it.
 */
class WakeTouch {
    enum class Phase { DOWN, MOVE, UP }

    private var waking = false

    /** Whether this part of a touch only wakes the screen, and goes no further. */
    fun swallows(phase: Phase, dimmed: Boolean): Boolean {
        if (phase == Phase.DOWN) waking = dimmed
        val swallow = waking
        if (phase == Phase.UP) waking = false
        return swallow
    }
}
