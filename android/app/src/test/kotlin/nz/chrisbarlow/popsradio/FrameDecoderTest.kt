package nz.chrisbarlow.popsradio

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Heard Frames to 16 kHz PCM for playback (#55, protocol.md "Codecs", "Codec 1",
 * "Receiving Frames"): codec 0 and codec 1 both play, whatever this R1 sends.
 */
class FrameDecoderTest {
    /** A fake Opus decoder: 320 samples of the packet's first byte, or null for an empty packet. */
    private class FakeDecoder(val id: Int) : OpusDecoder {
        val packets = mutableListOf<Int>()
        var released = false
        var samples = 320
        override fun decode(packet: ByteArray): ShortArray? {
            if (packet.isEmpty() || packet[0].toInt() == 0) return null
            packets += packet[0].toInt()
            return ShortArray(samples) { packet[0].toShort() }
        }
        override fun release() { released = true }
    }

    private val decoders = mutableListOf<FakeDecoder>()
    private var noDecoder = false
    private val d = FrameDecoder { if (noDecoder) null else FakeDecoder(decoders.size + 1).also { decoders += it } }

    private fun h(codec: Int, sender: Int = 1, spurt: Int = 0, seq: Int = 0) = FrameHeader(codec, sender, spurt, seq)
    private fun pcmOf(v: Int) = PreRollBuffer.toLittleEndian(ShortArray(320) { v.toShort() }, 320)

    @Test fun codec0PlaysAsItCame() {
        val audio = ByteArray(FrameHeader.PCM_BYTES) { 3 }
        assertArrayEquals(audio, d.decode(h(0), audio))
        assertTrue(decoders.isEmpty())
    }

    @Test fun codec0OfTheWrongSizeIsDropped() = assertNull(d.decode(h(0), ByteArray(100)))

    @Test fun codec1IsDecodedTo20msOf16kPcm() {
        assertArrayEquals(pcmOf(5), d.decode(h(1), byteArrayOf(5, 1, 2)))
        assertEquals(1, d.decoded)
    }

    @Test fun anUnknownCodecIsDropped() = assertNull(d.decode(h(2), ByteArray(60)))

    @Test fun aFrameTheDecoderRejectsIsDroppedAndCounted() {
        assertNull(d.decode(h(1), byteArrayOf(0)))
        assertEquals(1, d.rejected)
    }

    /** A packet that isn't 20 ms would put seq out of step: dropped (protocol.md "Codec 1": Duration). */
    @Test fun aPacketThatIsntTwentyMsIsDropped() {
        d.decode(h(1, seq = 0), byteArrayOf(5))
        decoders[0].samples = 640
        assertNull(d.decode(h(1, seq = 1), byteArrayOf(5)))
        assertEquals(1, d.rejected)
    }

    /** "A receiver resets its decoder whenever sender or spurt changes." */
    @Test fun aNewSpurtOrSenderGetsAFreshDecoder() {
        d.decode(h(1, sender = 1, spurt = 0, seq = 0), byteArrayOf(1))
        d.decode(h(1, sender = 1, spurt = 0, seq = 1), byteArrayOf(2))
        d.decode(h(1, sender = 1, spurt = 1, seq = 0), byteArrayOf(3))
        d.decode(h(1, sender = 2, spurt = 1, seq = 0), byteArrayOf(4))
        assertEquals(3, decoders.size)
        assertEquals(listOf(1, 2), decoders[0].packets)
        assertTrue(decoders[0].released)
        assertTrue(decoders[1].released)
    }

    @Test fun codec0AndCodec1TurnsCanFollowEachOther() {
        assertArrayEquals(pcmOf(7), d.decode(h(1, spurt = 0), byteArrayOf(7)))
        val raw = ByteArray(FrameHeader.PCM_BYTES) { 9 }
        assertArrayEquals(raw, d.decode(h(0, spurt = 1), raw))
        assertTrue(decoders[0].released)
        assertArrayEquals(pcmOf(8), d.decode(h(1, spurt = 2), byteArrayOf(8)))
    }

    @Test fun withNoOpusDecoderCodec1IsDroppedButCodec0StillPlays() {
        noDecoder = true
        assertNull(d.decode(h(1), byteArrayOf(5)))
        assertEquals(1, d.rejected)
        val raw = ByteArray(FrameHeader.PCM_BYTES)
        assertArrayEquals(raw, d.decode(h(0, spurt = 1), raw))
    }

    @Test fun resetReleasesTheDecoder() {
        d.decode(h(1), byteArrayOf(5))
        d.reset()
        assertTrue(decoders[0].released)
        d.decode(h(1), byteArrayOf(6)) // the same sender and spurt after a reset: a fresh stream
        assertEquals(2, decoders.size)
    }

    @Test fun takeCountsSaysWhatWasDecodedAndStartsAgain() {
        d.decode(h(1), byteArrayOf(64)); d.decode(h(1, seq = 1), byteArrayOf(0))
        assertEquals("codec 1: 1 Frames decoded (320 samples, RMS -54.2 dBFS), 1 rejected", d.takeCounts())
        assertEquals("codec 1: 0 Frames decoded (0 samples, RMS -inf dBFS), 0 rejected", d.takeCounts())
    }
}
