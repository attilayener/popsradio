/// Where the Transcripts list scrolls when its lines change (#408), so the newest, at the
/// bottom, is in view as it arrives:
///
/// - **A new list** (the first, or one with none of the lines before, as after a join) starts
///   at the bottom.
/// - **A new Transcript, or the paused line,** at the bottom is followed while the person is at
///   the bottom; someone who has scrolled up to read is left where they are.
/// - **Older ones fetched in at the top** keep the line that was first where it was, so what the
///   person is reading doesn't jump; at the bottom (a short list) it stays at the bottom.
public enum TranscriptsScroll {
    public enum Target: Equatable, Sendable {
        /// Show the last line.
        case bottom
        /// Keep this line where it was on the screen.
        case keep(String)
    }

    /// - Parameters:
    ///   - ids: the lines' ids now, top to bottom.
    ///   - were: the lines' ids before the change.
    ///   - atBottom: the last line was in view before the change.
    public static func after(_ ids: [String], were: [String], atBottom: Bool) -> Target? {
        guard !ids.isEmpty else { return nil }
        let pausedID = TranscriptsLine.pausedID
        // A list with none of the Transcripts before is a new one, whether or not it's paused.
        let before = Set(were).subtracting([pausedID])
        guard ids.contains(where: before.contains) else { return .bottom }
        let newest = { (lines: [String]) in lines.last(where: { $0 != pausedID }) }
        let grewAtBottom = newest(ids) != newest(were) || (ids.last == pausedID && were.last != pausedID)
        let oldTop = were.first(where: { $0 != pausedID })
        let grewAtTop = oldTop.map { ids.firstIndex(of: $0) ?? 0 > 0 } ?? false
        guard grewAtBottom || grewAtTop else { return nil }
        if atBottom { return .bottom }
        if grewAtTop, let oldTop { return .keep(oldTop) }
        return nil
    }
}
