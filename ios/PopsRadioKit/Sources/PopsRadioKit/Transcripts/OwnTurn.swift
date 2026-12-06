import Foundation

/// This Radio's own Turn as it was captured and sent, the Pre-roll included, handed over
/// when the Turn ends for its Transcript (#304, docs/protocol.md "Sending a Turn for
/// Transcription"). `TalkController.onTurn` gives it.
public struct OwnTurn: Equatable, Sendable {
    /// The longest WAV `/transcribe` takes: 60 s from the grant, up to 1 s of Pre-roll, and a second spare.
    public static let maxSeconds = 62
    public static let sampleRate = 16_000

    /// The sender id the Turn went out with.
    public var who: UInt16
    public var spurt: UInt16
    /// 16 kHz mono 16-bit, at most 62 s.
    public var samples: [Int16]

    public init(who: UInt16, spurt: UInt16, samples: [Int16]) {
        self.who = who
        self.spurt = spurt
        self.samples = Array(samples.prefix(Self.maxSeconds * Self.sampleRate))
    }

    public var seconds: Double { Double(samples.count) / Double(Self.sampleRate) }

    /// The body for `/transcribe`: a 16 kHz mono 16-bit PCM WAV.
    public var wav: Data {
        let bytes = UInt32(samples.count * 2)
        var d = Data(capacity: 44 + samples.count * 2)
        func u32(_ v: UInt32) { withUnsafeBytes(of: v.littleEndian) { d.append(contentsOf: $0) } }
        func u16(_ v: UInt16) { withUnsafeBytes(of: v.littleEndian) { d.append(contentsOf: $0) } }
        d.append(contentsOf: Array("RIFF".utf8)); u32(36 + bytes); d.append(contentsOf: Array("WAVEfmt ".utf8))
        u32(16); u16(1); u16(1) // PCM, mono
        u32(UInt32(Self.sampleRate)); u32(UInt32(Self.sampleRate * 2)); u16(2); u16(16)
        d.append(contentsOf: Array("data".utf8)); u32(bytes)
        for s in samples { u16(UInt16(bitPattern: s)) }
        return d
    }
}
