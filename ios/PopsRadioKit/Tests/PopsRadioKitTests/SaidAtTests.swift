import XCTest
@testable import PopsRadioKit

/// When a Transcript's Turn ended, as the screen shows it (#304, docs/client-behaviour.md
/// "Transcripts"), and the paused line's time: the same words as the R1's SaidAt and
/// talk.html's timeOf and pausedLine.
final class SaidAtTests: XCTestCase {
    let auckland = TimeZone(identifier: "Pacific/Auckland")!
    let utc = TimeZone(identifier: "UTC")!

    /// Milliseconds since 1970 for a wall-clock time in `zone`.
    func at(_ y: Int, _ mo: Int, _ d: Int, _ h: Int, _ mi: Int, in zone: TimeZone? = nil) -> Int64 {
        var cal = Calendar(identifier: .gregorian)
        cal.timeZone = zone ?? auckland
        let date = cal.date(from: DateComponents(year: y, month: mo, day: d, hour: h, minute: mi))!
        return Int64(date.timeIntervalSince1970 * 1000)
    }

    /// Fri 4 Dec 2026, 9:30 in Auckland.
    var now: Int64 { at(2026, 12, 4, 9, 30) }

    func said(_ at: Int64, now: Int64? = nil) -> String {
        SaidAt.label(at: at, now: now ?? self.now, timeZone: auckland)
    }

    func testTodayIsJustTheTime() {
        XCTAssertEqual(said(at(2026, 12, 4, 7, 51)), "7:51")
        XCTAssertEqual(said(at(2026, 12, 4, 0, 5)), "0:05")
        XCTAssertEqual(said(at(2026, 12, 4, 9, 31)), "9:31", "a clock a little ahead, same day")
    }

    func testYesterdaySaysSo() {
        XCTAssertEqual(said(at(2026, 12, 3, 19, 51)), "Yesterday 19:51")
        XCTAssertEqual(said(at(2026, 12, 3, 0, 0)), "Yesterday 0:00")
    }

    func testYesterdayIsTheCalendarDayBeforeNot24Hours() {
        XCTAssertEqual(said(at(2026, 12, 3, 23, 58), now: at(2026, 12, 4, 0, 1)), "Yesterday 23:58")
        XCTAssertEqual(said(at(2026, 11, 30, 8, 0), now: at(2026, 12, 1, 8, 0)), "Yesterday 8:00")
    }

    func testOlderHasTheDayAndDate() {
        XCTAssertEqual(said(at(2026, 12, 2, 23, 59)), "Wed 2 Dec 23:59")
        XCTAssertEqual(said(at(2026, 1, 1, 7, 51)), "Thu 1 Jan 7:51")
        XCTAssertEqual(said(at(2026, 9, 22, 12, 0)), "Tue 22 Sep 12:00")
    }

    func testThePhonesOwnTimeZoneDecides() {
        // 18:51 on 3 Dec in UTC is 7:51 on 4 Dec in Auckland.
        let moment = at(2026, 12, 3, 18, 51, in: utc)
        XCTAssertEqual(said(moment), "7:51")
        // In UTC, now is 3 Dec 20:30, so the same moment is today there too, at its own time.
        XCTAssertEqual(SaidAt.label(at: moment, now: now, timeZone: utc), "18:51")
    }

    // MARK: - The paused line

    func testThePausedLineSaysTheTimeTodayInThePhonesZone() {
        // 00:00 UTC on 5 Dec is 13:00 on 5 Dec in Auckland, in summer.
        let resumes = at(2026, 12, 5, 0, 0, in: utc)
        XCTAssertEqual(SaidAt.pausedLine(resumes: resumes, now: at(2026, 12, 5, 9, 0), timeZone: auckland),
                       "Transcripts paused until 13:00")
    }

    func testThePausedLineSaysTomorrowWhenItIsTheNextDayThere() {
        let resumes = at(2026, 12, 5, 0, 0, in: utc)
        XCTAssertEqual(SaidAt.pausedLine(resumes: resumes, now: at(2026, 12, 4, 20, 0), timeZone: auckland),
                       "Transcripts paused until 13:00 tomorrow")
        // In California the same 00:00 UTC is 16:00 the day before: today there, not tomorrow.
        let la = TimeZone(identifier: "America/Los_Angeles")!
        XCTAssertEqual(SaidAt.pausedLine(resumes: resumes, now: at(2026, 12, 4, 10, 0, in: la), timeZone: la),
                       "Transcripts paused until 16:00")
    }

    func testThePausedLineFartherAwayHasTheDayAndDate() {
        let resumes = at(2026, 12, 8, 0, 0, in: utc)
        XCTAssertEqual(SaidAt.pausedLine(resumes: resumes, now: at(2026, 12, 5, 9, 0), timeZone: auckland),
                       "Transcripts paused until Tue 8 Dec 13:00")
    }
}
