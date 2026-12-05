/// One line of the Transcripts list as the screen shows it, top to bottom (#408): the
/// Transcripts oldest first, then, while the Account's Transcripts are paused, the paused line
/// below the newest (docs/client-behaviour.md "Transcripts paused": older ones stay above it).
public enum TranscriptsLine: Equatable, Sendable {
    case transcript(Transcript)
    /// "Transcripts paused until 13:00".
    case paused(String)

    /// The paused line's id.
    public static let pausedID = "paused"

    /// A Transcript's `at`, or its sender and `spurt` without one; `pausedID` for the paused line.
    public var id: String {
        switch self {
        case .transcript(let t): return t.at.map { "\($0)" } ?? "\(t.who)-\(t.spurt)"
        case .paused: return Self.pausedID
        }
    }

    /// The Transcript's words, or the paused line's.
    public var words: String {
        switch self {
        case .transcript(let t): return t.text
        case .paused(let line): return line
        }
    }
}
