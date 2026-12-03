package nz.chrisbarlow.popsradio

import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.exp
import kotlin.math.sin
import kotlin.random.Random

/**
 * The radio's sounds (#46), from protocol v0.1's "What clients show and play" table,
 * made in code as 16 kHz mono 16-bit samples. Plain Kotlin, so the JVM tests can
 * check their shape.
 *
 * | Moment                               | Sound                       |
 * |--------------------------------------|-----------------------------|
 * | `granted`                            | [chirp] (a burst of static) |
 * | Button down with no connection       | [buzz]                      |
 * | `denied`                             | [busy]                      |
 * | First Frame of someone else's Turn   | [kerchunk], then speech     |
 * | `end` of someone else's Turn         | [roger] (beep, squelch tail)|
 *
 * Not in the protocol's table: [tick], played when the wheel changes Channel (#57),
 * because the R1's wheel turns smoothly with nothing to feel.
 */
object Sounds {
    const val RATE = 16_000
    /** The loudest any sound gets: about -8.7 dBFS, well short of clipping. */
    const val PEAK = 12_000

    const val BUZZ_HZ = 150.0
    /** The static's peak, as a share of [PEAK]. */
    const val CHIRP_LEVEL = 0.28
    const val ROGER_HZ = 1_000.0
    private const val FADE_MS = 4

    /**
     * Squelch chirp: a short burst of walkie-talkie static, 100 ms. White noise kept to
     * the voice band (about 300 Hz to 3.4 kHz, like a radio's speaker) with a little
     * crackle in its loudness, so it sounds like a radio keying up, not a whistle.
     */
    fun chirp(): ShortArray {
        val rnd = Random(4)
        val hp = onePole(300.0); val lp = onePole(3_400.0)
        var low = 0.0; var band = 0.0; var crackle = 1.0
        val x = DoubleArray(samples(100)) { i ->
            val white = rnd.nextDouble() * 2 - 1
            low += hp * (white - low)            // what's below 300 Hz, taken off next
            band += lp * ((white - low) - band)  // then smoothed above 3.4 kHz
            if (i % samples(5) == 0) crackle = 0.75 + 0.25 * rnd.nextDouble()
            band * crackle
        }
        // Static sounds far louder than a tone at the same level: peak at 0.28 of the rest (-11 dB).
        val loudest = x.maxOf { kotlin.math.abs(it) }
        return render(DoubleArray(x.size) { CHIRP_LEVEL * x[it] / loudest })
    }

    /** The smoothing factor of a one-pole filter with its corner at [hz]. */
    private fun onePole(hz: Double) = 1 - exp(-2 * PI * hz / RATE)

    /** Low double buzz: two 120 ms buzzes at 150 Hz, 100 ms apart. */
    fun buzz(): ShortArray = join(buzzOnce(), silence(100), buzzOnce())

    private fun buzzOnce() = render(DoubleArray(samples(120)) { i ->
        val t = 2 * PI * BUZZ_HZ * i / RATE
        0.75 * (sin(t) + sin(3 * t) / 3) // a little buzzy, not a pure hum
    })

    /** Busy tone: three 120 ms pulses of 480 + 620 Hz, 80 ms apart. */
    fun busy(): ShortArray = join(busyPulse(), silence(80), busyPulse(), silence(80), busyPulse())

    private fun busyPulse() = render(DoubleArray(samples(120)) { i ->
        0.45 * (sin(2 * PI * 480 * i / RATE) + sin(2 * PI * 620 * i / RATE))
    })

    /** Kerchunk: a 70 ms thump of noise and a low knock, as a radio's squelch opens. */
    fun kerchunk(): ShortArray {
        val rnd = Random(1)
        return render(DoubleArray(samples(70)) { i ->
            val t = i.toDouble() / RATE
            val noise = (rnd.nextDouble() * 2 - 1) * exp(-t / 0.012)
            val knock = sin(2 * PI * 110 * t) * exp(-t / 0.030)
            0.5 * noise + 0.6 * knock
        })
    }

    /** Roger beep, then a squelch tail: 100 ms at 1 kHz, 20 ms quiet, 150 ms of fading noise. */
    fun roger(): ShortArray {
        val beep = render(DoubleArray(samples(100)) { i -> 0.7 * sin(2 * PI * ROGER_HZ * i / RATE) })
        val rnd = Random(2)
        val tail = render(DoubleArray(samples(150)) { i ->
            (rnd.nextDouble() * 2 - 1) * 0.6 * exp(-(i.toDouble() / RATE) / 0.08)
        })
        return join(beep, silence(20), tail)
    }

    /**
     * Tick: a mechanical click for each Channel the wheel moves, like a detent. A burst
     * of noise that's over in about 3 ms, so it has no pitch, padded to 40 ms.
     */
    fun tick(): ShortArray {
        val rnd = Random(3)
        return render(DoubleArray(samples(40)) { i ->
            val t = i.toDouble() / RATE
            (rnd.nextDouble() * 2 - 1) * exp(-t / 0.0008)
        }, fadeMs = 0.25)
    }

    /** Samples as signed 16-bit little-endian bytes, for an AudioTrack or a Frame. */
    fun toBytes(s: ShortArray): ByteArray = PreRollBuffer.toLittleEndian(s, s.size)

    private fun samples(ms: Int) = RATE * ms / 1000

    private fun silence(ms: Int) = ShortArray(samples(ms))

    private fun join(vararg parts: ShortArray): ShortArray {
        val out = ShortArray(parts.sumOf { it.size })
        var at = 0
        for (p in parts) { p.copyInto(out, at); at += p.size }
        return out
    }

    /** -1..1 to 16-bit, with short raised-cosine fades so nothing clicks. */
    private fun render(x: DoubleArray, fadeMs: Double = FADE_MS.toDouble()): ShortArray {
        val fade = (RATE * fadeMs / 1000).toInt()
        return ShortArray(x.size) { i ->
            val edge = minOf(i, x.size - 1 - i)
            val gain = if (edge >= fade) 1.0 else 0.5 - 0.5 * cos(PI * edge / fade)
            (x[i].coerceIn(-1.0, 1.0) * gain * PEAK).toInt().toShort()
        }
    }
}
