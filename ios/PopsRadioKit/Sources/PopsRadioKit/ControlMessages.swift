import Foundation

// Control messages (docs/protocol.md, "Control Messages"): JSON objects in WebSocket
// text messages, typed by `t`. Unknown fields and unknown types are ignored. A known
// type without the fields it needs is ignored too, and never crashes (as the R1 since
// #384): decoding always returns a value, and `.ignored` says why for the log.

/// A Member on the Channel: its sender id and name.
public struct Member: Hashable, Sendable, Codable {
    public var id: UInt16
    public var name: String

    public init(id: UInt16, name: String) {
        self.id = id
        self.name = name
    }
}

/// `joined`: sent straight after the Radio connects.
public struct Joined: Hashable, Sendable {
    /// The connection's version, or nil if it wasn't an integer.
    public var v: Int?
    /// This Radio's sender id, or nil if it wasn't one. `Subprotocol.check(joined:against:)` fails
    /// a `joined` with the wrong `v` or no `you`, so a bad `joined` is still seen and closed on.
    public var you: UInt16?
    /// The Members on the Channel now, this Radio included. Entries that aren't a Member are skipped.
    public var members: [Member]
    /// Who holds the Floor, or nil for nobody.
    public var talking: UInt16?
    /// The Channel's mode: true for Private, false for Transcribe.
    public var isPrivate: Bool

    public init(v: Int?, you: UInt16?, members: [Member], talking: UInt16?, isPrivate: Bool) {
        self.v = v
        self.you = you
        self.members = members
        self.talking = talking
        self.isPrivate = isPrivate
    }
}

/// The words of one Turn: a `transcript` message, or an entry in `transcripts`.
public struct Transcript: Hashable, Sendable, Codable {
    /// The Talker's sender id.
    public var who: UInt16
    /// The Talker's name at the time, or nil if it came without one.
    public var name: String?
    /// The Turn's `spurt`.
    public var spurt: UInt16
    public var text: String
    /// When the Turn ended, in milliseconds since 1970 (unique within a Channel), or nil if it came without one.
    public var at: Int64?

    public init(who: UInt16, name: String?, spurt: UInt16, text: String, at: Int64?) {
        self.who = who
        self.name = name
        self.spurt = spurt
        self.text = text
        self.at = at
    }

    /// Needs `who`, `spurt` and `text`, as on the R1: a `name` or `at` that isn't one is none.
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.init(who: try c.decode(UInt16.self, forKey: .who), name: try? c.decode(String.self, forKey: .name),
                  spurt: try c.decode(UInt16.self, forKey: .spurt), text: try c.decode(String.self, forKey: .text),
                  at: try? c.decode(Int64.self, forKey: .at))
    }
}

/// `replay`: how many kept Frames of the Channel's last Turn follow straight after it, sent only
/// to a Radio that joined with `replay=1` (docs/protocol.md, "Hearing a Turn from Its Start").
public struct Replay: Hashable, Sendable {
    /// How many kept Frames follow. 0 when no Turn is kept, and then nothing else is sent.
    public var frames: Int
    /// The Talker's sender id and name, and the Turn's `spurt`, when a Turn is kept.
    public var who: UInt16?
    public var name: String?
    public var spurt: UInt16?
    /// The `end` reason of a Turn that has already ended, or nil for one in progress.
    public var ended: EndReason?

    public init(frames: Int, who: UInt16? = nil, name: String? = nil, spurt: UInt16? = nil, ended: EndReason? = nil) {
        self.frames = frames
        self.who = who
        self.name = name
        self.spurt = spurt
        self.ended = ended
    }
}

/// Why a Turn ended (docs/protocol.md, "Turn-Taking"). A reason this Radio doesn't know
/// still ends the Turn.
public enum EndReason: Hashable, Sendable {
    case end, silence, limit, left
    case other(String)

    public init(rawValue: String) {
        switch rawValue {
        case "end": self = .end
        case "silence": self = .silence
        case "limit": self = .limit
        case "left": self = .left
        default: self = .other(rawValue)
        }
    }

    public var rawValue: String {
        switch self {
        case .end: return "end"
        case .silence: return "silence"
        case .limit: return "limit"
        case .left: return "left"
        case .other(let r): return r
        }
    }
}

/// Why a text message from the service was ignored.
public enum Ignored: Hashable, Sendable, Error {
    /// Not a JSON object.
    case notJSON
    /// No `t`, or a `t` that isn't a string.
    case noType
    /// A `t` this Radio doesn't know: a later version's message.
    case unknownType(String)
    /// A known `t` without the fields it needs.
    case malformed(String)
}

/// A control message from the service.
public enum ServiceMessage: Hashable, Sendable {
    case joined(Joined)
    /// A Member came on the Channel (`present`) or went off it.
    case member(Member, present: Bool)
    /// The Floor is this Radio's.
    case granted
    /// Someone else, `who`, holds the Floor.
    case denied(who: UInt16)
    /// A Turn has started: `who` is the Talker.
    case talking(who: UInt16)
    /// `who`'s Turn has ended.
    case end(who: UInt16, reason: EndReason)
    case transcript(Transcript)
    /// The Channel's last Transcripts, oldest first. Entries that aren't a Transcript are skipped.
    case transcripts([Transcript])
    /// The Channel's mode changed: `on` is Private. `who` (`name`) flipped it, if it said.
    /// Only `on` is needed, as on the R1: a mode change is never lost for want of a name.
    case privateMode(on: Bool, who: UInt16?, name: String?)
    /// This Radio's Channel list changed: fetch it again.
    case channels
    /// The Account's Transcripts are paused until `resumes` (ms since 1970), or have resumed early (nil).
    case paused(resumes: Int64?)
    /// The kept Turn's Frames follow, after a join with `replay=1`.
    case replay(Replay)
    case pong
    /// Not a message this Radio acts on.
    case ignored(Ignored)

    /// The message in a WebSocket text message. Never throws: what can't be read is `.ignored`.
    public static func decode(_ text: String) -> ServiceMessage {
        decode(Data(text.utf8))
    }

    public static func decode(_ data: Data) -> ServiceMessage {
        guard let type = try? JSONDecoder().decode(TypeOnly.self, from: data) else { return .ignored(.notJSON) }
        guard let t = type.t else { return .ignored(.noType) }
        do {
            return try JSONDecoder().decode(ServiceMessage.self, from: data)
        } catch {
            return .ignored(.malformed(t))
        }
    }

    /// The message's `t`, or nil for `.ignored`.
    public var type: String? {
        switch self {
        case .joined: return "joined"
        case .member: return "member"
        case .granted: return "granted"
        case .denied: return "denied"
        case .talking: return "talking"
        case .end: return "end"
        case .transcript: return "transcript"
        case .transcripts: return "transcripts"
        case .privateMode: return "private"
        case .channels: return "channels"
        case .paused: return "paused"
        case .replay: return "replay"
        case .pong: return "pong"
        case .ignored: return nil
        }
    }

    /// The message as JSON, as the service sends it. Throws for `.ignored`.
    public func encoded() throws -> Data {
        let encoder = JSONEncoder()
        encoder.outputFormatting = .sortedKeys
        return try encoder.encode(self)
    }
}

/// A control message from this Radio.
public enum RadioMessage: Hashable, Sendable {
    /// The talk button went down.
    case floor
    /// The talk button came up, after the last audio Frame has been sent.
    case end
    /// The Member flipped the Channel's mode: `on` is Private, off is Transcribe.
    case privateMode(on: Bool)
    /// Every 30 seconds.
    case ping

    /// The WebSocket text message to send.
    public var text: String {
        switch self {
        case .floor: return #"{"t":"floor"}"#
        case .end: return #"{"t":"end"}"#
        case .privateMode(let on): return #"{"t":"private","on":\#(on)}"#
        case .ping: return #"{"t":"ping"}"#
        }
    }

    /// The Radio message in `text`, or nil if it isn't one: for a fake service in tests.
    public static func decode(_ text: String) -> RadioMessage? {
        try? JSONDecoder().decode(RadioMessage.self, from: Data(text.utf8))
    }
}

// MARK: - Codable

private struct TypeOnly: Decodable {
    let t: String?

    init(from decoder: Decoder) throws {
        // Throws only if the text isn't a JSON object; a `t` that isn't a string is nil.
        let c = try decoder.container(keyedBy: Key.self)
        t = try? c.decodeIfPresent(String.self, forKey: .t)
    }
}

private enum Key: String, CodingKey {
    case t, v, you, members, talking, `private`, id, name, present, who, reason, spurt, text, at, list, on, resumes,
         frames, ended
}

/// One array entry, or nil if it isn't a `T`: so one bad entry doesn't lose the rest.
private struct Lossy<T: Decodable>: Decodable {
    let value: T?
    init(from decoder: Decoder) { value = try? T(from: decoder) }
}

extension ServiceMessage: Codable {
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: Key.self)
        let t = try c.decode(String.self, forKey: .t)
        func who() throws -> UInt16 { try c.decode(UInt16.self, forKey: .who) }
        switch t {
        case "joined":
            self = .joined(Joined(
                v: try? c.decode(Int.self, forKey: .v),
                you: try? c.decode(UInt16.self, forKey: .you),
                members: (try? c.decode([Lossy<Member>].self, forKey: .members))?.compactMap(\.value) ?? [],
                talking: try? c.decode(UInt16.self, forKey: .talking),
                isPrivate: (try? c.decode(Bool.self, forKey: .private)) ?? false))
        case "member":
            self = .member(try Member(from: decoder), present: try c.decode(Bool.self, forKey: .present))
        case "granted":
            self = .granted
        case "denied":
            self = .denied(who: try who())
        case "talking":
            self = .talking(who: try who())
        case "end":
            // An end that can't say why still ends the Turn.
            let reason = (try? c.decode(String.self, forKey: .reason)) ?? ""
            self = .end(who: try who(), reason: EndReason(rawValue: reason))
        case "transcript":
            self = .transcript(try Transcript(from: decoder))
        case "transcripts":
            self = .transcripts(try c.decode([Lossy<Transcript>].self, forKey: .list).compactMap(\.value))
        case "private":
            self = .privateMode(on: try c.decode(Bool.self, forKey: .on), who: try? who(),
                                name: try? c.decode(String.self, forKey: .name))
        case "channels":
            self = .channels
        case "paused":
            let on = try c.decode(Bool.self, forKey: .on)
            self = .paused(resumes: on ? try c.decode(Int64.self, forKey: .resumes) : nil)
        case "replay":
            // Only `frames` is needed: it says how many kept Frames to expect.
            self = .replay(Replay(
                frames: try c.decode(Int.self, forKey: .frames),
                who: try? who(),
                name: try? c.decode(String.self, forKey: .name),
                spurt: try? c.decode(UInt16.self, forKey: .spurt),
                ended: (try? c.decode(String.self, forKey: .ended)).map(EndReason.init(rawValue:))))
        case "pong":
            self = .pong
        default:
            self = .ignored(.unknownType(t))
        }
    }

    public func encode(to encoder: Encoder) throws {
        guard let t = type else {
            throw EncodingError.invalidValue(self, .init(codingPath: [], debugDescription: "an ignored message isn't sent"))
        }
        var c = encoder.container(keyedBy: Key.self)
        try c.encode(t, forKey: .t)
        switch self {
        case .joined(let j):
            try c.encodeIfPresent(j.v, forKey: .v)
            try c.encodeIfPresent(j.you, forKey: .you)
            try c.encode(j.members, forKey: .members)
            try c.encode(j.talking, forKey: .talking) // null for nobody, as the spec shows
            try c.encode(j.isPrivate, forKey: .private)
        case .member(let m, let present):
            try m.encode(to: encoder)
            try c.encode(present, forKey: .present)
        case .denied(let who), .talking(let who):
            try c.encode(who, forKey: .who)
        case .end(let who, let reason):
            try c.encode(who, forKey: .who)
            try c.encode(reason.rawValue, forKey: .reason)
        case .transcript(let tr):
            try tr.encode(to: encoder)
        case .transcripts(let list):
            try c.encode(list, forKey: .list)
        case .privateMode(let on, let who, let name):
            try c.encode(on, forKey: .on)
            try c.encodeIfPresent(who, forKey: .who)
            try c.encodeIfPresent(name, forKey: .name)
        case .paused(let resumes):
            try c.encode(resumes != nil, forKey: .on)
            try c.encodeIfPresent(resumes, forKey: .resumes)
        case .replay(let r):
            try c.encode(r.frames, forKey: .frames)
            try c.encodeIfPresent(r.who, forKey: .who)
            try c.encodeIfPresent(r.name, forKey: .name)
            try c.encodeIfPresent(r.spurt, forKey: .spurt)
            try c.encodeIfPresent(r.ended?.rawValue, forKey: .ended)
        case .granted, .channels, .pong, .ignored:
            break
        }
    }
}

/// Decoding only, for tests: `text` is how a Radio message is written.
extension RadioMessage: Decodable {
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: Key.self)
        switch try c.decode(String.self, forKey: .t) {
        case "floor": self = .floor
        case "end": self = .end
        case "private": self = .privateMode(on: try c.decode(Bool.self, forKey: .on))
        case "ping": self = .ping
        case let t:
            throw DecodingError.dataCorruptedError(forKey: .t, in: c, debugDescription: "not a Radio message: \(t)")
        }
    }
}
