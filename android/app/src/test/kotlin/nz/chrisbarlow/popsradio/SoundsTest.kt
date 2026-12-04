package nz.chrisbarlow.popsradio

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.sqrt

/** The radio's sounds, protocol v0.1 ("What clients show and play"), made in code. */
class SoundsTest {
    private val all = mapOf(
        "chirp" to Sounds.chirp(), "buzz" to Sounds.buzz(), "busy" to Sounds.busy(),
        "kerchunk" to Sounds.kerchunk(), "roger" to Sounds.roger(), "tick" to Sounds.tick(),
        "chime private" to Sounds.chime(private = true), "chime transcribe" to Sounds.chime(private = false),
    )

    private fun ms(s: ShortArray) = s.size * 1000 / Sounds.RATE
    private fun peak(s: ShortArray) = s.maxOf { abs(it.toInt()) }

    /** Goertzel power at [freq] over [from]..[to] ms, relative to the window's total power. */
    private fun share(s: ShortArray, freq: Double, from: Int, to: Int): Double {
        val a = from * Sounds.RATE / 1000; val b = to * Sounds.RATE / 1000
        val k = 2 * cos(2 * PI * freq / Sounds.RATE)
        var p1 = 0.0; var p2 = 0.0; var total = 0.0
        for (i in a until b) { val x = s[i].toDouble(); total += x * x; val p = x + k * p1 - p2; p2 = p1; p1 = p }
        val n = b - a
        val power = (p1 * p1 + p2 * p2 - k * p1 * p2) * 2 / n
        return power / (total + 1e-9)
    }

    /** RMS over [from]..[to] ms. */
    private fun rms(s: ShortArray, from: Int, to: Int): Double {
        val a = from * Sounds.RATE / 1000; val b = minOf(s.size, to * Sounds.RATE / 1000)
        return sqrt((a until b).sumOf { s[it].toDouble() * s[it] } / (b - a))
    }

    @Test fun everySoundIsShortAndNeverClips() = all.forEach { (name, s) ->
        assertTrue("$name is ${ms(s)} ms", ms(s) in 40..700)
        // Loud enough to hear, except the kerchunk, which is meant to be faint (#92).
        val floor = if (name == "kerchunk") 1500 else 3000
        assertTrue("$name peaks at ${peak(s)}", peak(s) in floor..Sounds.PEAK)
    }

    @Test fun everySoundStartsAndEndsQuietly() = all.forEach { (name, s) ->
        assertTrue("$name starts with a click", abs(s.first().toInt()) < 500)
        assertTrue("$name ends with a click", abs(s.last().toInt()) < 500)
    }

    @Test fun theKerchunkFitsInsideThe80msBeforeSpeech() = assertTrue(ms(Sounds.kerchunk()) <= 80)

    /**
     * A faint click, like a classic radio's squelch opening (#92): a loud kerchunk reached
     * the Talker's open microphone from a listening R1 nearby and went round and round.
     */
    @Test fun theKerchunkIsAFaintClick() {
        val s = Sounds.kerchunk()
        assertTrue("short: ${ms(s)} ms", ms(s) <= 50)
        assertTrue("a click, over in about 10 ms", rms(s, 10, ms(s)) < rms(s, 0, 4) / 10)
        val click = rms(s, 0, ms(s)); val chirp = rms(Sounds.chirp(), 0, ms(Sounds.chirp()))
        assertTrue("faint: $click vs the chirp's $chirp", click < chirp / 4)
    }

    @Test fun theBuzzIsLowAndDouble() {
        val s = Sounds.buzz()
        assertTrue("low", share(s, Sounds.BUZZ_HZ, 0, 120) > 0.3)
        assertTrue("first buzz", rms(s, 20, 120) > 2000)
        assertTrue("a gap", rms(s, 160, 220) < 100)
        assertTrue("second buzz", rms(s, 240, 340) > 2000)
    }

    @Test fun theBusyToneHasThreePulses() {
        val s = Sounds.busy()
        val on = (0 until ms(s) / 10).map { rms(s, it * 10, it * 10 + 10) > 1000 }
        val pulses = on.zipWithNext().count { (a, b) -> !a && b } + if (on.first()) 1 else 0
        assertEquals(3, pulses)
    }

    /**
     * A short beep on `granted`, the "go ahead" of a police radio or Zello's talk permit
     * tone (#92): Chris chose it over the static, which no classic radio plays on press.
     */
    @Test fun theChirpIsAShortBeep() {
        val s = Sounds.chirp()
        assertTrue("short enough for the capture mute: ${ms(s)} ms", ms(s) <= 100)
        assertTrue("one clear pitch", share(s, Sounds.CHIRP_HZ, 10, 70) > 0.5)
        assertTrue("not the roger beep's pitch", share(s, Sounds.ROGER_HZ, 10, 70) < 0.1)
    }

    @Test fun theRogerBeepIsATonePlusASquelchTail() {
        val s = Sounds.roger()
        assertTrue("the beep is the roger tone", share(s, Sounds.ROGER_HZ, 10, 90) > 0.5)
        val tail = ms(s) - 80
        assertTrue("the tail is noise, not the tone", share(s, Sounds.ROGER_HZ, tail, ms(s)) < 0.1)
        assertTrue("the tail is heard", rms(s, tail, tail + 40) > 500)
    }

    @Test fun theTickIsAClickNotABeep() {
        val s = Sounds.tick()
        assertTrue("short: ${ms(s)} ms", ms(s) <= 50)
        assertTrue("all over in a few ms", rms(s, 8, ms(s)) < rms(s, 0, 4) / 20)
        // A beep puts its power in one pitch; a click spreads it across many.
        for (f in listOf(500.0, 1_000.0, 2_000.0, 2_500.0, 3_000.0, 4_000.0))
            assertTrue("no pitch at $f Hz", share(s, f, 0, 8) < 0.3)
    }

    /**
     * The mode chime (#124, docs/protocol.md "Private"): two short notes, falling for
     * Private, rising for Transcribe, quieter than the chirp.
     */
    @Test fun theChimeFallsForPrivateAndRisesForTranscribe() {
        val hi = Sounds.CHIME_HIGH_HZ; val lo = Sounds.CHIME_LOW_HZ
        val down = Sounds.chime(private = true)
        val n = Sounds.CHIME_NOTE_MS; val second = n + Sounds.CHIME_GAP_MS
        assertTrue("Private starts high", share(down, hi, 20, n - 20) > 0.5)
        assertTrue("and ends low", share(down, lo, second + 20, second + n - 20) > 0.5)
        val up = Sounds.chime(private = false)
        assertTrue("Transcribe starts low", share(up, lo, 20, n - 20) > 0.5)
        assertTrue("and ends high", share(up, hi, second + 20, second + n - 20) > 0.5)
        assertTrue("a gap between the notes", rms(down, n + 5, second - 5) < 100)
    }

    @Test fun theChimeIsShortAndQuiet() {
        val s = Sounds.chime(private = true)
        assertTrue("short: ${ms(s)} ms", ms(s) <= 400)
        val chime = rms(s, 0, ms(s)); val chirp = rms(Sounds.chirp(), 0, ms(Sounds.chirp()))
        assertTrue("quieter than the chirp: $chime vs $chirp", chime < chirp)
        assertTrue("not the roger beep's pitch", share(s, Sounds.ROGER_HZ, 20, Sounds.CHIME_NOTE_MS - 20) < 0.1)
    }

    @Test fun pcmBytesAreLittleEndian() {
        val b = Sounds.toBytes(shortArrayOf(0x0102, -2))
        assertEquals(listOf(0x02, 0x01, 0xfe, 0xff), b.map { it.toInt() and 0xff })
    }
}
