/// The Floor as this Radio sees it (docs/protocol.md, "Turn-Taking"): events in, actions
/// out, nothing else. A port of core/ptt.c, so the iPhone keeps the Floor exactly as the
/// ESP32 Radio does (#300). `TalkController` carries the actions out.
public struct Floor: Equatable, Sendable {
    public enum State: Equatable, Sendable {
        /// Not on the Channel.
        case noLink
        case ready
        /// Button down (or just up), `floor` sent, waiting for `granted` or `denied`: "…".
        case requesting
        case talking
        /// Denied while held: WAIT until the button comes up.
        case wait
        /// Someone else's Turn.
        case listening
    }

    public enum Event: Equatable, Sendable {
        case linkUp, linkDown
        /// The talk button went down, or came up.
        case down, up
        case granted, denied
        /// `talking` for another Member.
        case otherTalking
        /// `end` for this Radio's own Turn (the service ended it, or echoes ours).
        case endMine
        /// `end` for another Member's Turn.
        case endOther
    }

    /// What to do. Carry them out in `inOrder`'s order: the bits are numbered so that ascending
    /// is right (stop capture before sending `end`, flush the Pre-roll before `end` or the chirp).
    public struct Actions: OptionSet, Hashable, Sendable {
        public let rawValue: UInt16
        public init(rawValue: UInt16) { self.rawValue = rawValue }

        public static let sendFloor = Actions(rawValue: 1 << 0)
        public static let startCapture = Actions(rawValue: 1 << 1)
        public static let stopCapture = Actions(rawValue: 1 << 2)
        public static let flushPreRoll = Actions(rawValue: 1 << 3)
        public static let discardPreRoll = Actions(rawValue: 1 << 4)
        public static let sendEnd = Actions(rawValue: 1 << 5)
        /// Sounds (not yet played, #300 has none): the squelch chirp on `granted`, the busy tone
        /// on `denied`, the low double buzz for a press with no connection, the roger beep.
        public static let chirp = Actions(rawValue: 1 << 6)
        public static let busy = Actions(rawValue: 1 << 7)
        public static let noLink = Actions(rawValue: 1 << 8)
        public static let roger = Actions(rawValue: 1 << 9)

        /// Each action on its own, lowest bit first.
        public var inOrder: [Actions] {
            (0..<16).map { Actions(rawValue: 1 << $0) }.filter { contains($0) }
        }
    }

    public private(set) var state: State = .noLink
    /// The talk button is down.
    public private(set) var held = false
    public private(set) var otherTalking = false

    public init() {}

    private var idle: State { otherTalking ? .listening : .ready }

    /// One event: the new state, and the actions to carry out.
    public mutating func handle(_ event: Event) -> Actions {
        let s = state
        switch event {
        case .linkUp:
            guard s == .noLink else { return [] }
            otherTalking = false
            state = .ready
            return []

        case .linkDown:
            guard s != .noLink else { return [] }
            var acts: Actions = []
            if (s == .requesting || s == .talking) && held { acts.insert(.stopCapture) }
            if s == .requesting { acts.insert(.discardPreRoll) }
            otherTalking = false
            state = .noLink
            return acts

        case .down:
            guard !held else { return [] }
            held = true
            switch s {
            case .noLink: return .noLink
            case .ready, .listening, .wait:
                state = .requesting
                return [.sendFloor, .startCapture]
            // Pressed again before the answer to the last press: the same Turn carries on.
            case .requesting: return .startCapture
            case .talking: return []
            }

        case .up:
            guard held else { return [] }
            held = false
            switch s {
            case .talking:
                state = .ready
                return [.stopCapture, .sendEnd]
            case .requesting: return .stopCapture // keep the Pre-roll; send it if granted
            case .wait:
                state = idle
                return []
            default: return []
            }

        case .granted:
            guard s == .requesting else { return [] }
            if held {
                state = .talking
                return [.flushPreRoll, .chirp]
            }
            state = .ready
            return [.flushPreRoll, .sendEnd]

        case .denied:
            guard s == .requesting else { return [] }
            if held {
                state = .wait
                return [.stopCapture, .discardPreRoll, .busy]
            }
            state = idle
            return [.discardPreRoll, .busy]

        case .otherTalking:
            otherTalking = true
            if s == .ready { state = .listening }
            return []

        case .endOther:
            otherTalking = false
            if s == .listening {
                state = .ready
                return .roger
            }
            return s == .wait ? .roger : []

        case .endMine:
            guard s == .talking else { return [] }
            state = .ready
            return .stopCapture // the service cut the Turn; no roger for your own Turn
        }
    }
}
