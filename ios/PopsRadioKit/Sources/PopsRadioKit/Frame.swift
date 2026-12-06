import Foundation

/// Overline, the wire between a Radio and the Channel service (docs/protocol.md).
public enum Overline {
    /// The version this Radio speaks: the N of `overline.v<N>`, `joined`'s `v` and every Frame's first byte.
    public static let version: UInt8 = 1
}

/// A Frame's codec byte (docs/protocol.md, "Codecs"). Any value decodes, so a receiver
/// can choose to drop a codec it can't play.
public struct Codec: RawRepresentable, Hashable, Sendable {
    public let rawValue: UInt8
    public init(rawValue: UInt8) { self.rawValue = rawValue }

    /// Codec 0: raw 16 kHz mono PCM, 20 ms a Frame.
    /// TEMPORARY(hack day): every Radio decodes it until the hack day shortcuts retire.
    public static let pcm16 = Codec(rawValue: 0)
    /// Codec 1: one 20 ms Opus packet.
    public static let opus = Codec(rawValue: 1)
}

/// The 8-byte big-endian header on every Frame (docs/protocol.md, "Audio Frames").
/// The `version` byte isn't kept: it is always the connection's version.
public struct FrameHeader: Hashable, Sendable {
    public var codec: Codec
    /// The sender's id from `joined`.
    public var sender: UInt16
    /// The sender's Turn number, one more at each `floor`, wrapping from 65535 to 0.
    public var spurt: UInt16
    /// The Frame's number within the Turn, from 0.
    public var seq: UInt16

    public init(codec: Codec, sender: UInt16, spurt: UInt16, seq: UInt16) {
        self.codec = codec
        self.sender = sender
        self.spurt = spurt
        self.seq = seq
    }

    public static let byteCount = 8
    /// No Frame, header included, may be larger than this.
    public static let maxFrameBytes = 1500
    /// Codec 0's payload: 320 samples of 16-bit audio.
    public static let pcm16PayloadBytes = 640

    /// The `spurt` for the next Turn: one more, wrapping from 65535 to 0.
    public static func spurt(after spurt: UInt16) -> UInt16 { spurt &+ 1 }

    /// The 8 header bytes, carrying `version`.
    public func bytes(version: UInt8 = Overline.version) -> [UInt8] {
        [version, codec.rawValue,
         UInt8(sender >> 8), UInt8(sender & 0xff),
         UInt8(spurt >> 8), UInt8(spurt & 0xff),
         UInt8(seq >> 8), UInt8(seq & 0xff)]
    }

    /// The 8 header bytes for this version of Overline.
    public var bytes: [UInt8] { bytes() }
}

/// One audio Frame: a binary WebSocket message of header then audio.
public struct Frame: Hashable, Sendable {
    public var header: FrameHeader
    /// The audio: 640 bytes of PCM for codec 0, one Opus packet for codec 1.
    public var payload: Data

    public init(header: FrameHeader, payload: Data) {
        self.header = header
        self.payload = payload
    }

    /// The Frame as it goes on the wire, or nil if it would be over 1,500 bytes.
    public func encoded(version: UInt8 = Overline.version) -> Data? {
        guard FrameHeader.byteCount + payload.count <= FrameHeader.maxFrameBytes else { return nil }
        var out = Data(header.bytes(version: version))
        out.append(payload)
        return out
    }

    /// The Frame in `message`, or nil for one a decoder must reject: shorter than the
    /// header, over 1,500 bytes, or whose first byte isn't the connection's `version`.
    public static func decode(_ message: Data, version: UInt8 = Overline.version) -> Frame? {
        guard message.count >= FrameHeader.byteCount, message.count <= FrameHeader.maxFrameBytes else { return nil }
        let b = Array(message.prefix(FrameHeader.byteCount))
        guard b[0] == version else { return nil }
        func u16(_ i: Int) -> UInt16 { UInt16(b[i]) << 8 | UInt16(b[i + 1]) }
        let header = FrameHeader(codec: Codec(rawValue: b[1]), sender: u16(2), spurt: u16(4), seq: u16(6))
        return Frame(header: header, payload: Data(message.dropFirst(FrameHeader.byteCount)))
    }
}
