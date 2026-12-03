package nz.chrisbarlow.popsradio

/**
 * The captured Frames waiting to be sent, protocol v0.1 ("Pre-roll"). Before
 * `granted` it holds up to [maxFrames] (1 s), dropping the oldest. Once the Turn is
 * live it's drained every 20 ms, so Frames pass straight through. Thread-safe: the
 * capture thread adds, the main thread drains.
 */
class PreRollBuffer(private val maxFrames: Int = 50) {
    private val frames = ArrayDeque<ByteArray>()

    /** Frames dropped because the buffer was full, since it was made. */
    var dropped = 0; private set

    @Synchronized fun add(frame: ByteArray) {
        if (frames.size >= maxFrames) { frames.removeFirst(); dropped++ }
        frames.addLast(frame)
    }

    @Synchronized fun drain(): List<ByteArray> = frames.toList().also { frames.clear() }

    @Synchronized fun discard() = frames.clear()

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
