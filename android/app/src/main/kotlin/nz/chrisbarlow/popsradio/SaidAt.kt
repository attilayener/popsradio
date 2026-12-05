package nz.chrisbarlow.popsradio

import java.time.Instant
import java.time.ZoneId
import java.time.ZonedDateTime

/**
 * When a Transcript's Turn ended, as the radio screen shows it (#120, docs/protocol.md "What
 * clients show and play"): "7:51" today, "Yesterday 7:51", then "Tue 3 Dec 7:51", in the
 * Radio's own time zone. The same words as talk.html's timeOf.
 */
object SaidAt {
    /** [at] and [now] are ms since 1970. */
    fun label(at: Long, now: Long, zone: ZoneId = ZoneId.systemDefault()): String {
        val d = Instant.ofEpochMilli(at).atZone(zone)
        val today = Instant.ofEpochMilli(now).atZone(zone).toLocalDate()
        val time = clock(d)
        return when (d.toLocalDate()) {
            today -> time
            today.minusDays(1) -> "Yesterday $time"
            else -> "${DAYS[d.dayOfWeek.value - 1]} ${d.dayOfMonth} ${MONTHS[d.monthValue - 1]} $time"
        }
    }

    /** The time of day as the R1 shows it: "7:51", "13:00". */
    fun clock(d: ZonedDateTime) = "${d.hour}:${d.minute.toString().padStart(2, '0')}"

    // Spelled out rather than from a Locale, whose short months vary ("Sep", "Sept").
    private val DAYS = listOf("Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun")
    private val MONTHS = listOf("Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec")
}
