package nz.chrisbarlow.popsradio

import android.util.Log

/**
 * The side button, read straight from its input device as root while the screen sleeps (#97).
 *
 * Our Magisk module maps the side button (mtk-kpd, key 116) to `F9 WAKE`. With the screen
 * on, the radio screen gets F9 as an ordinary key. With it asleep, Android wakes the screen
 * but swallows the press (seen on R1 A, 4 December), so Pop would have to press twice. So
 * while it sleeps we read the device's raw events as root: a press that finds the screen asleep
 * is ours and starts a Turn, and so is its release. The reader runs while the radio is on the
 * Channel, and [Gate] passes on only those presses. The R1s are rooted, and install-app.sh
 * grants this app root. Without root the press only wakes the screen.
 */
class SideButton(
    /** Whether the screen was asleep at this wall-clock time (ms): see [ScreenClock]. */
    private val asleepAt: (Long) -> Boolean,
    private val onButton: (down: Boolean) -> Unit,
) {
    @Volatile private var proc: Process? = null
    @Volatile private var pid: String? = null // the root reader's, which killing su leaves running
    @Volatile private var stopped = false
    private var thread: Thread? = null

    fun start() {
        if (thread != null) return
        thread = Thread({ run() }, "side-button").also { it.isDaemon = true; it.start() }
    }

    /** Ends the reader. Safe at any moment: if the reader is still starting, it ends itself. */
    fun stop() {
        stopped = true
        end()
    }

    @Synchronized private fun end() {
        pid?.let { p -> Thread { runCatching { su("kill $p").waitFor() } }.start() }
        pid = null
        proc?.destroy()
        proc = null
    }

    private fun run() {
        try {
            val path = su("getevent -p").let { p -> p.inputStream.bufferedReader().readText().also { p.waitFor() } }
                .let(::devicePath)
            if (path == null) { Log.w(TAG, "Side button: no $DEVICE input device (or no root)"); return }
            // cat, not getevent: getevent's output sits in its buffer when it isn't a terminal.
            // It says its pid first, so stop() can kill it; and any left from before go first.
            val p = su("pkill -f '^cat $path$'; echo \$\$; exec cat $path").also { proc = it }
            val input = java.io.DataInputStream(p.inputStream)
            pid = generateSequence { input.read().takeIf { it >= 0 && it != '\n'.code } }
                .map { it.toChar() }.joinToString("").trim().takeIf { it.all(Char::isDigit) && it.isNotEmpty() }
            if (stopped) { end(); return } // stop() came while it started: nothing to read for
            Log.i(TAG, "Side button: reading $path (pid $pid)")
            val gate = Gate()
            val event = ByteArray(EVENT_BYTES)
            while (true) {
                input.readFully(event) // throws at the end, when stop() kills it
                val down = parse(event) ?: continue
                gate.on(down, asleepAt(timeMs(event)))?.let { onButton(it) }
            }
        } catch (e: Exception) {
            if (!stopped) Log.w(TAG, "Side button: ${e.message}")
        } finally {
            if (stopped) end()
        }
    }

    private fun su(cmd: String): Process = ProcessBuilder("su", "-c", cmd).redirectErrorStream(true).start()

    /** Decides which presses are ours: only those that find the screen asleep, and their releases. */
    class Gate {
        private var ours = false

        /** true: start talking; false: stop; null: not ours. */
        fun on(down: Boolean, asleep: Boolean): Boolean? = when {
            down && asleep && !ours -> { ours = true; true }
            !down && ours -> { ours = false; false }
            else -> null
        }
    }

    /**
     * When the screen went off and on, so a press can be judged by its own time. The press
     * wakes the screen (the button's `WAKE` flag) a few ms before we read it, so asking
     * "is it on?" when we read it can wrongly say yes (seen on R1 A, 4 December).
     */
    class ScreenClock(asleepNow: Boolean, now: Long) {
        @Volatile private var offAt: Long = if (asleepNow) now else Long.MIN_VALUE
        @Volatile private var onAt: Long = if (asleepNow) Long.MIN_VALUE else now

        fun off(at: Long) { offAt = at }
        fun on(at: Long) { onAt = at }

        /** Asleep at [t]: it last went off before [t], and hadn't come on again by [t]. */
        fun asleepAt(t: Long) = offAt <= t && (onAt < offAt || onAt > t)
    }

    companion object {
        const val TAG = "PopsSideButton"
        /** The input device the side button is on, and its scancode. */
        const val DEVICE = "mtk-kpd"
        private const val KEY = 116

        /** The `/dev/input/eventN` of [DEVICE] in `getevent -p` output, or null. */
        fun devicePath(getEventP: String): String? {
            var path: String? = null
            for (line in getEventP.lineSequence()) {
                Regex("^add device \\d+: (\\S+)").find(line)?.let { path = it.groupValues[1] }
                if (Regex("^\\s*name:\\s+\"$DEVICE\"$").matches(line)) return path
            }
            return null
        }

        /** The size of a `struct input_event` on the R1 (arm64): a 16-byte time, then u16 type, u16 code, s32 value. */
        const val EVENT_BYTES = 24

        /** An input event's own time, wall clock in ms (the device's default clock is CLOCK_REALTIME). */
        fun timeMs(event: ByteArray): Long {
            val b = bytes(event)
            return b.getLong(0) * 1000 + b.getLong(8) / 1000
        }

        private fun bytes(event: ByteArray) = java.nio.ByteBuffer.wrap(event).order(java.nio.ByteOrder.LITTLE_ENDIAN)

        /** One raw input event: true for the key's press, false for its release, else null. */
        fun parse(event: ByteArray): Boolean? {
            if (event.size < EVENT_BYTES) return null
            val b = bytes(event)
            val type = b.getShort(16).toInt(); val code = b.getShort(18).toInt(); val value = b.getInt(20)
            if (type != 1 || code != KEY) return null
            return when (value) { 1 -> true; 0 -> false; else -> null }
        }
    }
}
