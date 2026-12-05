package nz.chrisbarlow.popsradio

import org.junit.Assert.assertEquals
import org.junit.Test

/** The words the Channel service's /transcribe answers with (#99). Its signed URL, by reference, is in RadioLinkTest (#208). */
class TranscriberTest {
    @Test fun theTextIsReadFromTheAnswer() =
        assertEquals("One, two, three.", Transcriber.text("""{"text":" One, two, three. "}"""))
}
