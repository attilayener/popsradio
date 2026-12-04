package nz.chrisbarlow.popsradio

import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.sin

/** The plain-Kotlin parts of the platform Opus codec (MediaCodecOpus.kt), for the JVM tests. */
object OpusFormat {
    /**
     * The identification header (RFC 7845 Section 5.1) Android's Opus decoder takes as
     * csd-0. Overline sends no header on the wire, so the R1 makes one for each Turn.
     */
    fun opusHead(channels: Int, preSkip: Int, inputRate: Int): ByteArray =
        ByteBuffer.allocate(19).order(ByteOrder.LITTLE_ENDIAN)
            .put("OpusHead".toByteArray())
            .put(1) // version
            .put(channels.toByte())
            .putShort(preSkip.toShort())
            .putInt(inputRate)
            .putShort(0) // output gain
            .put(0) // channel mapping family 0: mono or stereo
            .array()

    /** A [Downsampler] from [rate] to 16 kHz, or null if [rate] isn't a multiple of 16 kHz. */
    fun downsampler(rate: Int): Downsampler? = if (rate % 16_000 == 0) Downsampler(rate / 16_000) else null

    /**
     * Brings one Turn's decoded audio down to 16 kHz. Android's Opus decoder gives
     * 48 kHz whatever it's asked for. A low-pass filter (windowed sinc, 63 taps at
     * 6.5 kHz) comes before keeping every [factor]th sample, so anything a sender put
     * above 8 kHz doesn't fold back into the speech. It keeps its history between
     * calls, so 20 ms Frames join without a click. One per Turn, like the decoder.
     */
    class Downsampler internal constructor(private val factor: Int) {
        private val taps: DoubleArray = if (factor == 1) doubleArrayOf(1.0) else lowPass(63, 6_500.0 / (16_000.0 * factor))
        private val history = DoubleArray(taps.size - 1)
        private var phase = 0 // input samples seen, modulo factor

        fun process(input: ShortArray): ShortArray {
            if (factor == 1) return input
            val buf = history + DoubleArray(input.size) { input[it].toDouble() }
            val out = ArrayList<Short>(input.size / factor + 1)
            for (i in input.indices) {
                if ((phase + i) % factor != 0) continue
                val at = history.size + i
                var acc = 0.0
                for (k in taps.indices) acc += taps[k] * buf[at - k]
                out += acc.toInt().coerceIn(-32768, 32767).toShort()
            }
            phase = (phase + input.size) % factor
            System.arraycopy(buf, buf.size - history.size, history, 0, history.size)
            return out.toShortArray()
        }

        private companion object {
            /** A Blackman-windowed sinc low-pass of [n] taps, cutoff [fc] as a fraction of the rate, unity at DC. */
            fun lowPass(n: Int, fc: Double): DoubleArray {
                val m = n - 1
                val h = DoubleArray(n) { i ->
                    val x = i - m / 2.0
                    val sinc = if (x == 0.0) 2 * fc else sin(2 * PI * fc * x) / (PI * x)
                    sinc * (0.42 - 0.5 * cos(2 * PI * i / m) + 0.08 * cos(4 * PI * i / m))
                }
                val sum = h.sum()
                return DoubleArray(n) { h[it] / sum }
            }
        }
    }

    /** Little-endian 16-bit bytes to samples. */
    fun samples(bytes: ByteArray): ShortArray {
        val b = ByteBuffer.wrap(bytes).order(ByteOrder.LITTLE_ENDIAN).asShortBuffer()
        return ShortArray(b.remaining()).also { b.get(it) }
    }
}
