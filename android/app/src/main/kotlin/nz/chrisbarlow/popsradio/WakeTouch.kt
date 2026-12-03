package nz.chrisbarlow.popsradio

/**
 * A touch that begins on a dimmed screen (#96) only brightens it (#111). From that finger
 * going down until it lifts, nothing on the screen acts on it: not HOLD TO TALK, not the
 * Private chip, not the strip, and a drag doesn't scroll. The next touch works as normal.
 * The side button isn't a touch: it always talks.
 * Plain Kotlin, so the JVM tests can check it.
 */
class WakeTouch {
    /** The touch going on now began on a dimmed screen. */
    var onlyWakes = false
        private set

    /** A finger went down, on a screen that was [dimmed] or not. */
    fun down(dimmed: Boolean) { onlyWakes = dimmed }
}
