package nz.chrisbarlow.popsradio

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** The words the Channel service's /transcribe answers with (#99). Its signed URL, by reference, is in RadioLinkTest (#208). */
class TranscriberTest {
    @Test fun theTextIsReadFromTheAnswer() =
        assertEquals("One, two, three.", Transcriber.text("""{"text":" One, two, three. "}"""))

    // RFC 0008: a Turn refused because the Account is closed is a wait of Retry-After.
    @Test fun a423IsAClosedAccountsWait() {
        assertEquals(120_000L, Transcriber.Refused(423, "Account closed", null, """{"error":"Account closed"}""", "120").closedMs)
        assertEquals(60_000L, Transcriber.Refused(423, "Account closed", null, null, null).closedMs)
        assertNull(Transcriber.Refused(429, "Transcripts paused", null, null, "60").closedMs)
    }
}
