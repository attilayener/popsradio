import Foundation

/// The Channel's mode (#305; docs/protocol.md "Private"; docs/client-behaviour.md "Private"):
/// **Transcribe** (the default) or **Private**, kept by the service. It comes in `joined`'s
/// `private`, and changes with each `private` the service sends when a Member flips it.
///
/// It also keeps the rule for this Radio's own Turns: a Turn is Private if the Channel was
/// Private at any moment from the press to the Turn's end, and is never sent for its
/// Transcript, even if the Channel is back in Transcribe when it ends. The R1's `ChannelMode`
/// is the model.
public struct ChannelMode: Equatable, Sendable {
    /// How long "Bob turned Private on" shows after a flip.
    public static let lineSeconds = 5.0

    /// A `private` from the service: the mode is now `on` (Private), flipped by `name`.
    public struct Flip: Equatable, Sendable {
        public var on: Bool
        public var who: UInt16?
        public var name: String?

        public init(on: Bool, who: UInt16?, name: String?) {
            self.on = on
            self.who = who
            self.name = name
        }

        /// What the screen says for 5 s.
        public var line: String {
            let n = name.flatMap { $0.isEmpty ? nil : $0 } ?? "Someone"
            return on ? "\(n) turned Private on" : "\(n) turned transcripts back on"
        }
    }

    public private(set) var isPrivate = false
    private var lastFlip: Flip?
    private var flippedAt: Date?
    /// While our Turn is going on: whether the Channel has been Private at any moment of it.
    /// Nil between Turns.
    private var turnSawPrivate: Bool?

    public init() {}

    /// Joined (or joined again): the Channel's mode now. Joining is not a flip, so it brings
    /// no line of its own.
    public mutating func joined(isPrivate: Bool) {
        set(isPrivate)
    }

    /// A Member flipped it: the new mode, and a line saying who.
    public mutating func flipped(_ flip: Flip, at now: Date) {
        set(flip.on)
        lastFlip = flip
        flippedAt = now
    }

    /// "Bob turned Private on" for 5 s after a flip, else nil.
    public func banner(now: Date) -> String? {
        guard let lastFlip, let flippedAt, now.timeIntervalSince(flippedAt) < Self.lineSeconds else { return nil }
        return lastFlip.line
    }

    /// The chip's words: it always names Private, as the R1's and talk.html's do.
    public var chip: String { isPrivate ? "Private: on" : "Private: off" }

    /// What a tap on the chip sends: the other mode. The mode itself changes only when the
    /// service's `private` comes back.
    public var tap: RadioMessage { .privateMode(on: !isPrivate) }

    /// Our Turn began: `floor` went out at the press.
    public mutating func turnStarted() {
        turnSawPrivate = isPrivate
    }

    /// Our Turn ended: true if it may go for its Transcript, which it may only if the Channel
    /// was never Private from its press to now. Forgets the Turn.
    public mutating func turnEnded() -> Bool {
        defer { turnSawPrivate = nil }
        return !isPrivate && turnSawPrivate != true
    }

    private mutating func set(_ on: Bool) {
        isPrivate = on
        if on, turnSawPrivate != nil { turnSawPrivate = true }
    }
}
