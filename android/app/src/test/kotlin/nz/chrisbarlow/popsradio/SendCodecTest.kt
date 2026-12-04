package nz.chrisbarlow.popsradio

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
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

    @Test fun downTo16kTakesEveryThirdSampleOf48k() {
        val s48 = ShortArray(960) { it.toShort() }
        val s16 = OpusFormat.to16k(s48, 48_000)!!
        assertEquals(320, s16.size)
        assertEquals(listOf<Short>(0, 3, 6), s16.take(3))
    }

    @Test fun sixteenKIsLeftAlone() {
        val s = ShortArray(320) { 1 }
        assertArrayEquals(s, OpusFormat.to16k(s, 16_000))
    }

    @Test fun aRateThatIsntAMultipleOf16kCantBeUsed() = assertNull(OpusFormat.to16k(ShortArray(441), 44_100))

    @Test fun littleEndianBytesToSamples() =
        assertArrayEquals(shortArrayOf(0x0102, -2), OpusFormat.samples(byteArrayOf(2, 1, 0xfe.toByte(), 0xff.toByte())))
}
