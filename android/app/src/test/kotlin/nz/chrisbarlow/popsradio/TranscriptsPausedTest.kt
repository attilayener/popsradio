package nz.chrisbarlow.popsradio

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.LocalDateTime
import java.time.ZoneId

/** The Account's Transcripts paused (#371, docs/protocol.md "Transcripts Paused", docs/client-behaviour.md). */
class TranscriptsPausedTest {
    private val nz = ZoneId.of("Pacific/Auckland")
    private val la = ZoneId.of("America/Los_Angeles")
    private fun at(zone: ZoneId, y: Int, mo: Int, d: Int, h: Int, mi: Int) =
        LocalDateTime.of(y, mo, d, h, mi).atZone(zone).toInstant().toEpochMilli()

    /** 00:00 UTC on Sun 6 Dec 2026: 13:00 that day in New Zealand, 16:00 on Sat 5 Dec in California. */
    private val resumes = 1796515200000L
    private val before = resumes - 3 * 60 * 60 * 1000L

    private fun message(s: String) = TranscriptsPaused.message(JSONObject(s))
    private fun pausedUntil(resumes: Long) = TranscriptsPaused().apply { update(TranscriptsPaused.Update(resumes)) }

    // Reading `paused`.

    @Test fun aPausedMessageIsRead() {
        assertEquals(TranscriptsPaused.Update(resumes), message("""{"t":"paused","on":true,"resumes":$resumes}"""))
        assertEquals(TranscriptsPaused.Update(null), message("""{"t":"paused","on":false}"""))
    }

    @Test fun oneThatIsntAGoodPausedMessageIsIgnored() {
        assertNull(message("""{"t":"private","on":true}"""))
        assertNull(message("""{"t":"paused","on":"yes","resumes":$resumes}"""))
        assertNull(message("""{"t":"paused","resumes":$resumes}"""))
        assertNull(message("""{"t":"paused","on":true}""")) // paused, but until when?
        assertNull(message("""{"t":"paused","on":true,"resumes":"tomorrow"}"""))
    }

    // Reading /transcribe's 429.

    @Test fun the429GivesResumes() =
        assertEquals(resumes, TranscriptsPaused.refused(429, """{"error":"Transcripts paused","resumes":$resumes}"""))

    @Test fun transcriberPostsRefusalCarriesResumes() {
        val body = """{"error":"Transcripts paused","resumes":$resumes}"""
        assertEquals(resumes, Transcriber.Refused(429, body, null, body).resumes)
        assertNull(Transcriber.Refused(502, "Bad gateway", null, "Bad gateway").resumes)
    }

    @Test fun anotherRefusalIsNotPaused() {
        assertNull(TranscriptsPaused.refused(429, """{"error":"Too many requests"}"""))
        assertNull(TranscriptsPaused.refused(429, "Too many requests"))
        assertNull(TranscriptsPaused.refused(429, null))
        assertNull(TranscriptsPaused.refused(502, """{"error":"Transcripts paused","resumes":$resumes}"""))
    }

    // The state, by the service's clock.

    @Test fun notPausedUntilTold() {
        val p = TranscriptsPaused()
        assertFalse(p.paused(before))
        assertNull(p.line(before, nz))
    }

    @Test fun aPausedMessageSetsIt() = assertTrue(pausedUntil(resumes).paused(before))

    @Test fun onFalseClearsIt() {
        val p = pausedUntil(resumes)
        p.update(TranscriptsPaused.Update(null))
        assertFalse(p.paused(before))
    }

    @Test fun the429SetsIt() {
        val p = TranscriptsPaused()
        p.update(TranscriptsPaused.Update(TranscriptsPaused.refused(429, """{"error":"Transcripts paused","resumes":$resumes}""")!!))
        assertTrue(p.paused(before))
    }

    @Test fun itClearsByItselfAtResumes() {
        val p = pausedUntil(resumes)
        assertTrue(p.paused(resumes - 1))
        assertFalse(p.paused(resumes))
        assertNull(p.line(resumes, nz))
        assertFalse(p.paused(resumes - 1)) // cleared, not just hidden
    }

    @Test fun everyJoinedClearsIt() {
        val p = pausedUntil(resumes)
        p.joined()
        assertFalse(p.paused(before))
    }

    // The line where the newest Transcript sits, in the Radio's own time zone, in the
    // format the R1 shows Transcript times in.

    @Test fun theLineSaysUntilWhenInLocalTime() {
        val p = pausedUntil(resumes)
        assertEquals("Transcripts paused until 13:00", p.line(at(nz, 2026, 12, 6, 10, 0), nz))
        assertEquals("Transcripts paused until 16:00", p.line(at(la, 2026, 12, 5, 13, 0), la))
    }

    @Test fun theLineSaysTomorrowWhenItsTheNextDayThere() =
        assertEquals("Transcripts paused until 13:00 tomorrow", pausedUntil(resumes).line(at(nz, 2026, 12, 5, 22, 0), nz))
}
