package nz.chrisbarlow.popsradio

import org.junit.Assert.assertEquals
import org.junit.Test
import java.time.LocalDateTime
import java.time.ZoneId

/** When a Transcript's Turn ended, as the radio screen shows it (#120), like talk.html's timeOf. */
class SaidAtTest {
    private val zone = ZoneId.of("Pacific/Auckland")
    private fun at(y: Int, mo: Int, d: Int, h: Int, mi: Int) =
        LocalDateTime.of(y, mo, d, h, mi).atZone(zone).toInstant().toEpochMilli()
    private val now = at(2026, 12, 4, 9, 30) // Fri 4 Dec 2026, 9:30
    private fun said(at: Long, now: Long = this.now) = SaidAt.label(at, now, zone)

    @Test fun todayIsJustTheTime() {
        assertEquals("7:51", said(at(2026, 12, 4, 7, 51)))
        assertEquals("0:05", said(at(2026, 12, 4, 0, 5)))
        assertEquals("9:31", said(at(2026, 12, 4, 9, 31))) // a clock a little ahead, same day
    }

    @Test fun yesterdaySaysSo() {
        assertEquals("Yesterday 19:51", said(at(2026, 12, 3, 19, 51)))
        assertEquals("Yesterday 0:00", said(at(2026, 12, 3, 0, 0)))
    }

    @Test fun yesterdayIsTheCalendarDayBeforeNot24Hours() {
        assertEquals("Yesterday 23:58", said(at(2026, 12, 3, 23, 58), now = at(2026, 12, 4, 0, 1)))
        assertEquals("Yesterday 8:00", said(at(2026, 11, 30, 8, 0), now = at(2026, 12, 1, 8, 0)))
    }

    @Test fun olderHasTheDayAndDate() {
        assertEquals("Wed 2 Dec 23:59", said(at(2026, 12, 2, 23, 59)))
        assertEquals("Thu 1 Jan 7:51", said(at(2026, 1, 1, 7, 51)))
        assertEquals("Tue 22 Sep 12:00", said(at(2026, 9, 22, 12, 0)))
    }

    @Test fun theRadiosOwnTimeZoneDecides() {
        // 18:51 on 3 Dec in UTC is 7:51 on 4 Dec in Auckland.
        val utc = LocalDateTime.of(2026, 12, 3, 18, 51).atZone(ZoneId.of("UTC")).toInstant().toEpochMilli()
        assertEquals("7:51", said(utc))
        // In UTC, now is 3 Dec 20:30, so the same moment is today there too, at its own time.
        assertEquals("18:51", SaidAt.label(utc, now, ZoneId.of("UTC")))
    }
}
