package nz.chrisbarlow.popsradio

/**
 * The captured Frames waiting to be sent, protocol v0.1 ("Pre-roll"). Before
 * `granted` it holds up to [maxFrames] (1 s), dropping the oldest. The first drain is
 * `granted`: from then on the Turn is live, and nothing is dropped, because `seq` is
 * given as Frames are sent and a dropped Frame would leave no gap for the Listener to
 * hear. [discard] starts the next press with the cap again. Thread-safe: the capture
 * thread adds, the main thread drains.
 */
class PreRollBuffer(private val maxFrames: Int = 50) {
    private val frames = ArrayDeque<ByteArray>()

    /** Frames dropped because the buffer was full, since it was made. */
    var dropped = 0; private set

    private var live = false

    @Synchronized fun add(frame: ByteArray) {
        if (!live && frames.size >= maxFrames) { frames.removeFirst(); dropped++ }
        frames.addLast(frame)
    }

    @Synchronized fun drain(): List<ByteArray> {
        live = true
        return frames.toList().also { frames.clear() }
    }

    @Synchronized fun discard() {
        frames.clear()
        live = false
    }

    companion object {
        /** The first [count] samples as signed 16-bit little-endian bytes (codec 0). */
        fun toLittleEndian(samples: ShortArray, count: Int): ByteArray {
            val out = ByteArray(count * 2)
            for (i in 0 until count) {
                val s = samples[i].toInt()
                out[2 * i] = s.toByte()
                out[2 * i + 1] = (s shr 8).toByte()
            }
            return out
        }
    }
}
