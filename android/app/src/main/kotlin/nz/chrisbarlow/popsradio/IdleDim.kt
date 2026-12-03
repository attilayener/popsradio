package nz.chrisbarlow.popsradio

/**
 * When to dim the radio screen (#96). The screen stays on so the R1 stays on the Channel
 * (it disconnects when the screen turns off, until #97), which keeps the backlight burning.
 * So after [idleMs] with nothing happening the screen dims, and any activity brightens it
 * at once. It never dims while [busy]: a Turn is going on, or the button is down.
 * Plain Kotlin, so the JVM tests can check it; the caller gives the time.
 */
class IdleDim(private val idleMs: Long = 30_000) {
    @Volatile private var last = 0L

    /** Something happened: a key, a touch, or anything on the Channel. */
    fun active(now: Long) { last = now }

    fun dim(now: Long, busy: Boolean) = !busy && now - last >= idleMs
}
