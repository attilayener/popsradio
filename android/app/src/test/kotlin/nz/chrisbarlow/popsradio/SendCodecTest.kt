package nz.chrisbarlow.popsradio

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** The send-codec switch (#55): `--es codec 0|1`, remembered, codec 0 unless set. */
class SendCodecTest {
    @Test fun defaultsToCodec0() = assertEquals(0, SendCodec.DEFAULT)

    @Test fun parses0And1() {
        assertEquals(0, SendCodec.parse("0"))
        assertEquals(1, SendCodec.parse("1"))
        assertEquals(1, SendCodec.parse(" 1 "))
    }

    @Test fun parsesNames() {
        assertEquals(0, SendCodec.parse("pcm"))
        assertEquals(1, SendCodec.parse("opus"))
        assertEquals(1, SendCodec.parse("OPUS"))
    }

    @Test fun anythingElseIsIgnored() {
        assertNull(SendCodec.parse("2"))
        assertNull(SendCodec.parse(""))
        assertNull(SendCodec.parse(null))
    }

    @Test fun aRememberedValueThatIsntACodecIsCodec0() {
        assertEquals(0, SendCodec.remembered(7))
        assertEquals(1, SendCodec.remembered(1))
    }

    @Test fun names() {
        assertEquals("codec 0 (raw PCM)", SendCodec.describe(0))
        assertEquals("codec 1 (Opus)", SendCodec.describe(1))
    }
}

/** The plain-Kotlin parts of the platform Opus codec (MediaCodecOpus.kt). */
class OpusFormatTest {
    /** RFC 7845 5.1, which Android's Opus decoder takes as csd-0. */
    @Test fun opusHeadForMono16kWithNoPreSkip() {
        val head = OpusFormat.opusHead(channels = 1, preSkip = 0, inputRate = 16_000)
        assertEquals("OpusHead", String(head, 0, 8))
        assertArrayEquals(
            byteArrayOf(1, 1, 0, 0, 0x80.toByte(), 0x3e, 0, 0, 0, 0, 0),
            head.copyOfRange(8, 19),
        )
    }

    private fun tone(freq: Double, rate: Int, n: Int, from: Int = 0) =
        ShortArray(n) { (10_000 * kotlin.math.sin(2 * Math.PI * freq * (from + it) / rate)).toInt().toShort() }
    private fun rms(s: ShortArray) = kotlin.math.sqrt(s.sumOf { it.toDouble() * it } / s.size)

    @Test fun fortyEightKBecomes320SamplesPerFrame() =
        assertEquals(320, OpusFormat.downsampler(48_000)!!.process(ShortArray(960)).size)

    @Test fun speechBandPassesAt48k() {
        val d = OpusFormat.downsampler(48_000)!!
        d.process(tone(440.0, 48_000, 960)) // let the filter fill
        val out = d.process(tone(440.0, 48_000, 960, from = 960))
        assertEquals(rms(tone(440.0, 16_000, 320)), rms(out), 150.0)
    }

    /** What a 48 kHz sender put above 8 kHz mustn't fold back into the speech. */
    @Test fun audioAbove8kIsFilteredOut() {
        val d = OpusFormat.downsampler(48_000)!!
        d.process(tone(12_000.0, 48_000, 960))
        assertTrue(rms(d.process(tone(12_000.0, 48_000, 960, from = 960))) < 7_071 * 0.05) // under -26 dB
    }

    @Test fun framesJoinWithoutAClick() {
        val one = OpusFormat.downsampler(48_000)!!
        val two = OpusFormat.downsampler(48_000)!!
        val whole = one.process(tone(300.0, 48_000, 1920))
        val parts = two.process(tone(300.0, 48_000, 960)) + two.process(tone(300.0, 48_000, 960, from = 960))
        assertArrayEquals(whole, parts)
    }

    @Test fun sixteenKIsLeftAlone() {
        val s = ShortArray(320) { 1 }
        assertArrayEquals(s, OpusFormat.downsampler(16_000)!!.process(s))
    }

    @Test fun aRateThatIsntAMultipleOf16kCantBeUsed() = assertNull(OpusFormat.downsampler(44_100))

    @Test fun littleEndianBytesToSamples() =
        assertArrayEquals(shortArrayOf(0x0102, -2), OpusFormat.samples(byteArrayOf(2, 1, 0xfe.toByte(), 0xff.toByte())))
}
