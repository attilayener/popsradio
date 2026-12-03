package nz.chrisbarlow.popsradio

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** The test vectors from docs/protocol.md, "Test vectors". */
class FrameHeaderTest {
    private fun hex(b: ByteArray) = b.joinToString(" ") { "%02x".format(it) }

    @Test fun firstVector() =
        assertEquals("01 00 00 01 00 00 00 00", hex(FrameHeader(codec = 0, sender = 1, spurt = 0, seq = 0).toBytes()))

    @Test fun secondVector() =
        assertEquals("01 00 00 03 ff ff 00 31", hex(FrameHeader(codec = 0, sender = 3, spurt = 65535, seq = 49).toBytes()))

    @Test fun aCodec0FrameIs648Bytes() =
        assertEquals(648, FrameHeader(0, 1, 0, 0).frame(ByteArray(640)).size)

    @Test fun frameIsHeaderThenAudio() {
        val f = FrameHeader(0, 2, 7, 9).frame(byteArrayOf(5, 6))
        assertArrayEquals(byteArrayOf(1, 0, 0, 2, 0, 7, 0, 9, 5, 6), f)
    }

    @Test fun readsBack() {
        val h = FrameHeader.read(FrameHeader(0, 3, 65535, 49).frame(ByteArray(640)))
        assertEquals(FrameHeader(0, 3, 65535, 49), h)
    }

    @Test fun rejects7Bytes() = assertNull(FrameHeader.read(ByteArray(7)))
    @Test fun rejects1501Bytes() = assertNull(FrameHeader.read(ByteArray(1501) { 1 }))
    @Test fun rejectsWrongVersion() = assertNull(FrameHeader.read(byteArrayOf(2, 0, 0, 1, 0, 0, 0, 0)))
}
