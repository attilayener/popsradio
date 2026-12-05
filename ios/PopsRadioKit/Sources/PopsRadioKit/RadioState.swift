/// What the Radio's screen shows (#302; docs/client-behaviour.md, "States and sounds" and "The
/// same on every Radio"): the one place every state gets its colour and word, from the
/// Channel's screen, the Floor's and who is being heard.
public enum RadioState: Equatable, Sendable {
    /// Not joined: starting up, or a drop of more than 2 s.
    case connecting
    case ready
    /// Button down, waiting for `granted`: "…".
    case asking
    case talking
    /// Someone else's Turn, with the last name this Radio saw for them.
    case listening(talker: String)
    /// Denied, until the button comes up.
    case wait
    /// The button is down with no connection, or the service refused this Radio for good (a
    /// wrong token, a Channel gone) and it won't join until a person acts.
    case notConnected
    /// The Radio's Account is closed (RFC 0008; docs/client-behaviour.md, "Account closed"):
    /// grey as CONNECTING, but no connection is coming until it opens again.
    case closed

    /// The state to show. The Floor's comes first; LISTENING only while on the Channel.
    /// A closed Account is CLOSED whatever the button does: its press buzzes, with no amber.
    public static func of(channel: ChannelSession.Screen, talk: TalkScreen?, listeningTo: String?) -> RadioState {
        if channel == .closed(.accountClosed) { return .closed }
        switch talk {
        case .waiting: return .asking
        case .talking: return .talking
        case .wait: return .wait
        case .notConnected: return .notConnected
        case nil: break
        }
        switch channel {
        case .ready: return listeningTo.map { .listening(talker: $0) } ?? .ready
        case .connecting: return .connecting
        case .closed: return .notConnected
        }
    }

    /// Its colour and word, as decided on #112.
    public var look: ScreenLook {
        switch self {
        case .connecting: return ScreenLook(word: "CONNECTING", background: 0x555555)
        case .ready: return ScreenLook(word: "READY", background: 0x4A4A4A)
        case .asking: return ScreenLook(word: "…", background: 0x6A6A6A)
        case .talking: return ScreenLook(word: "TALKING", background: 0xC62828)
        case .listening: return ScreenLook(word: "LISTENING", background: 0x2E7D32)
        // White on the amber is only about 3:1, so it takes dark text.
        case .wait: return ScreenLook(word: "WAIT", background: ScreenLook.amber, text: ScreenLook.darkText)
        case .notConnected: return ScreenLook(word: "NOT CONNECTED", background: ScreenLook.amber, text: ScreenLook.darkText)
        case .closed: return ScreenLook(word: "CLOSED", background: 0x555555)
        }
    }

    /// "Nana is talking", under LISTENING.
    public var talkerLine: String? {
        if case .listening(let talker) = self { return "\(talker) is talking" }
        return nil
    }

    /// A Turn is on, or the Floor has the button down: the screen doesn't dim or lock, and
    /// brightens if it had dimmed, as the R1's IdleDim keeps it bright while busy. Not NOT
    /// CONNECTED, which may be a refusal that lasts until a person acts.
    public var keepsScreenOn: Bool {
        switch self {
        case .connecting, .ready, .notConnected, .closed: return false
        case .asking, .talking, .listening, .wait: return true
        }
    }
}

/// A state's word and colours, as 0xRRGGBB.
public struct ScreenLook: Equatable, Sendable {
    public static let white: UInt32 = 0xFFFFFF
    public static let amber: UInt32 = 0xC77C02
    public static let darkText: UInt32 = 0x1C1C1C
    /// The talk button's orange, labelled HOLD TO TALK.
    public static let talkButton: UInt32 = 0xE86A1C

    public let word: String
    public let background: UInt32
    public let text: UInt32

    public init(word: String, background: UInt32, text: UInt32 = ScreenLook.white) {
        self.word = word
        self.background = background
        self.text = text
    }
}
