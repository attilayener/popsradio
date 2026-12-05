import Foundation

/// When a Transcript's Turn ended, as the screen shows it (#304, docs/client-behaviour.md
/// "Transcripts"): "7:51" today, "Yesterday 7:51", then "Tue 3 Dec 7:51", in the phone's
/// time zone. The same words as the R1's SaidAt and talk.html's timeOf.
public enum SaidAt {
    /// `at` and `now` are milliseconds since 1970.
    public static func label(at: Int64, now: Int64, timeZone: TimeZone = .current) -> String {
        let cal = calendar(timeZone)
        let d = date(at)
        let time = clock(d, cal)
        switch days(from: date(now), to: d, cal) {
        case 0: return time
        case -1: return "Yesterday \(time)"
        default:
            let c = cal.dateComponents([.weekday, .day, .month], from: d)
            return "\(weekdays[c.weekday! - 1]) \(c.day!) \(months[c.month! - 1]) \(time)"
        }
    }

    /// The line where the newest Transcript sits while the Account's Transcripts are paused
    /// (docs/client-behaviour.md, "Transcripts paused"): "Transcripts paused until 13:00", with
    /// "tomorrow" when `resumes` is the next day in the phone's time zone, as talk.html's pausedLine.
    public static func pausedLine(resumes: Int64, now: Int64, timeZone: TimeZone = .current) -> String {
        let cal = calendar(timeZone)
        let d = date(resumes)
        let until: String
        switch days(from: date(now), to: d, cal) {
        case 0: until = clock(d, cal)
        case 1: until = "\(clock(d, cal)) tomorrow"
        default: until = label(at: resumes, now: now, timeZone: timeZone)
        }
        return "Transcripts paused until \(until)"
    }

    /// The time of day: "7:51", "13:00".
    static func clock(_ d: Date, _ cal: Calendar) -> String {
        let c = cal.dateComponents([.hour, .minute], from: d)
        return "\(c.hour!):" + (c.minute! < 10 ? "0" : "") + "\(c.minute!)"
    }

    /// Calendar days from `a`'s day to `b`'s, in the calendar's zone.
    private static func days(from a: Date, to b: Date, _ cal: Calendar) -> Int {
        cal.dateComponents([.day], from: cal.startOfDay(for: a), to: cal.startOfDay(for: b)).day!
    }

    private static func calendar(_ zone: TimeZone) -> Calendar {
        var cal = Calendar(identifier: .gregorian)
        cal.timeZone = zone
        return cal
    }

    private static func date(_ ms: Int64) -> Date { Date(timeIntervalSince1970: Double(ms) / 1000) }

    // Spelled out rather than from a Locale, whose short months vary ("Sep", "Sept").
    private static let weekdays = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"]
    private static let months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]
}
