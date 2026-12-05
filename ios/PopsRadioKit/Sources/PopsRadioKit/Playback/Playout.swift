import Foundation

/// What one 20 ms step of playout gives.
public enum PlayoutStep: Equatable, Sendable {
    /// No Turn: silence.
    case idle
    /// A Turn's first 80 ms, absorbing uneven delivery: silence.
    case waiting
    /// A Frame's audio: 640 bytes of codec 0 PCM, 16-bit little-endian.
    case frame(Data)
    /// A missing `seq`, with a later Frame already here: silence in its place.
    case gap
    /// Nothing here yet: silence, still waiting for the late Frame.
    case stall
}

/// How one Turn played, logged as the R1 logs it.
public struct TurnReport: Equatable, Sendable {
    public var sender: UInt16
    public var spurt: UInt16
    /// Frames played, gaps filled with silence, stalls waited out, and Frames skipped to catch up.
    public var frames: Int
    public var gaps: Int
    public var stalls: Int
    public var skipped: Int
    /// Steps the audio output asked for while playout was busy, given silence instead.
    public var underruns: Int
    /// The codec of the Turn's first Frame.
    public var codec: Codec
    /// Of `frames`, those that were codec 1 concealment for a missing Frame.
    public var concealed: Int

    public init(sender: UInt16, spurt: UInt16, frames: Int, gaps: Int, stalls: Int, skipped: Int, underruns: Int = 0,
                codec: Codec = .pcm16, concealed: Int = 0) {
        self.sender = sender
        self.spurt = spurt
        self.frames = frames
        self.gaps = gaps
        self.stalls = stalls
        self.skipped = skipped
        self.underruns = underruns
        self.codec = codec
        self.concealed = concealed
    }

    /// The R1's line (PlaybackSink.kt), so logs from either Radio read the same, with how
    /// many Frames concealment filled for a codec 1 Turn.
    public var logLine: String {
        let line = "Turn played: \(frames) Frames, \(gaps) gaps, \(stalls) stalls, \(skipped) skipped, \(underruns) underruns"
        return codec == .pcm16 ? line : line + ", codec \(codec.rawValue), \(concealed) concealed"
    }
}

/// Puts heard Frames in playing order (docs/protocol.md, "Receiving Frames";
/// docs/client-behaviour.md, "Playback"). Ported from the R1's Playout.kt, with
/// core/playout.c's step clock: one `step()` is one 20 ms ask, so no wall clock is needed
/// and the audio output's pull is what paces it. Not thread-safe: `Playback` locks around it.
///
/// - A Turn starts playing on the 4th step after its first Frame arrived: 80 ms.
/// - A gap in `seq` (a later Frame is here, the next isn't) plays as silence.
/// - If nothing has arrived yet (the network stalled), it plays silence and keeps waiting
///   for the late Frame: Frames come in order over one WebSocket, so late isn't lost.
/// - After a stall, once more than 200 ms is buffered beyond the 80 ms, it skips the oldest
///   Frames to win back the delay the stall added, and no more. So a Pre-roll burst at the
///   start of a Turn is never skipped: it's the first word.
/// - A new `sender` or `spurt` is a new Turn. It plays once the one before has drained.
/// - After `end`, the Turn plays out what's left and finishes.
/// - A Frame whose `seq` has gone by, a duplicate, a Frame of a Turn that has finished,
///   and anything but 640 bytes of PCM are dropped. `HeardFrames` makes codec 1 into PCM.
public final class Playout {
    /// 80 ms of 20 ms steps before a Turn starts.
    public static let startSteps = 4
    /// 200 ms of extra buffering, beyond the 80 ms, before a stall's delay is won back.
    public static let catchUpSteps = 10
    /// The most Frames one Turn holds: 60 s, the longest Turn.
    public static let maxFrames = 3_000

    public struct Totals: Equatable, Sendable {
        public var played = 0, gaps = 0, stalls = 0, skipped = 0, dropped = 0
        public var turnsStarted = 0, turnsFinished = 0
    }

    private final class Turn {
        let sender: UInt16, spurt: UInt16
        let firstStep: Int
        var frames: [Int: HeardAudio] = [:] // seq -> audio
        var newest = -1               // the highest seq held
        var next: Int                 // the seq to play next
        var started = false, ended = false
        var stallDebt = 0             // steps of delay stalls have added
        var report: TurnReport

        init(sender: UInt16, spurt: UInt16, seq: Int, codec: Codec, at step: Int) {
            self.sender = sender
            self.spurt = spurt
            self.firstStep = step
            self.next = seq // Frames before the first one heard can't arrive later
            report = TurnReport(sender: sender, spurt: spurt, frames: 0, gaps: 0, stalls: 0, skipped: 0, codec: codec)
        }
    }

    private var turns: [Turn] = []
    private var steps = 0
    private var lastFinished: (sender: UInt16, spurt: UInt16)?

    public private(set) var totals = Totals()
    /// Called from `step()` when a Turn starts playing, with its Talker's sender id.
    public var onTurnStarted: ((UInt16) -> Void)?
    /// Called from `step()` when an ended Turn has played out. The roger beep goes here.
    public var onTurnFinished: ((TurnReport) -> Void)?

    public init() {}

    /// True while a Turn is playing or waiting to play.
    public var busy: Bool { !turns.isEmpty }

    /// Takes one heard codec 0 Frame, in the order it arrived. False if it was dropped.
    @discardableResult
    public func push(_ frame: Frame) -> Bool {
        guard frame.header.codec == .pcm16 else { return false }
        return push(HeardAudio(header: frame.header, pcm: frame.payload, concealed: false))
    }

    /// Takes 20 ms of heard audio, in the order it arrived. False if it was dropped.
    @discardableResult
    public func push(_ audio: HeardAudio) -> Bool {
        let h = audio.header
        guard audio.pcm.count == FrameHeader.pcm16PayloadBytes else { return false }
        let seq = Int(h.seq)
        let turn: Turn
        if let last = turns.last, last.sender == h.sender, last.spurt == h.spurt {
            turn = last
        } else {
            if let f = lastFinished, f.sender == h.sender, f.spurt == h.spurt {
                totals.dropped += 1 // a Frame of a Turn that has played out
                return false
            }
            turns.last?.ended = true // a new Turn means the last one is over, `end` or not
            turn = Turn(sender: h.sender, spurt: h.spurt, seq: seq, codec: h.codec, at: steps)
            turns.append(turn)
        }
        guard seq >= turn.next, turn.frames[seq] == nil, turn.frames.count < Self.maxFrames else {
            totals.dropped += 1
            return false
        }
        turn.frames[seq] = audio
        turn.newest = max(turn.newest, seq)
        return true
    }

    /// `end` for `sender`'s Turn: play out what's here, then finish.
    public func end(sender: UInt16) {
        turns.last { $0.sender == sender }?.ended = true
    }

    /// `talking` for `sender`: a new Turn of theirs is starting. Sender ids are reused once a
    /// Member leaves, and a new connection's first Turn is spurt 0 again, so a finished Turn
    /// with the same `sender` and `spurt` is no reason to drop this one's Frames.
    public func talking(sender: UInt16) {
        if lastFinished?.sender == sender { lastFinished = nil }
    }

    /// Forgets every Turn, with no report for them: off the Channel, or the app leaving.
    public func reset() {
        turns.removeAll()
        lastFinished = nil
    }

    /// The next 20 ms. Call once a step.
    public func step() -> PlayoutStep {
        steps += 1
        while let turn = turns.first {
            if !turn.started {
                guard steps - turn.firstStep >= Self.startSteps else { return .waiting }
                turn.started = true
                totals.turnsStarted += 1
                onTurnStarted?(turn.sender)
            }
            catchUp(turn)
            if let audio = turn.frames.removeValue(forKey: turn.next) {
                turn.next += 1
                turn.report.frames += 1
                if audio.concealed { turn.report.concealed += 1 }
                totals.played += 1
                return .frame(audio.pcm)
            }
            if !turn.frames.isEmpty {
                turn.next += 1
                turn.report.gaps += 1
                totals.gaps += 1
                return .gap
            }
            if !turn.ended {
                turn.stallDebt += 1
                turn.report.stalls += 1
                totals.stalls += 1
                return .stall
            }
            turns.removeFirst() // drained: on to the next Turn, if one is waiting
            lastFinished = (turn.sender, turn.spurt)
            totals.turnsFinished += 1
            onTurnFinished?(turn.report)
        }
        return .idle
    }

    private func catchUp(_ turn: Turn) {
        guard turn.stallDebt > 0, !turn.frames.isEmpty else { return }
        let buffered = turn.newest - turn.next + 1
        guard buffered > Self.startSteps + Self.catchUpSteps else { return }
        let skip = min(turn.stallDebt, buffered - Self.startSteps)
        for _ in 0..<skip {
            turn.frames.removeValue(forKey: turn.next)
            turn.next += 1
        }
        turn.stallDebt -= skip
        turn.report.skipped += skip
        totals.skipped += skip
    }
}
