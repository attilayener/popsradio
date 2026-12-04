package nz.chrisbarlow.popsradio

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
