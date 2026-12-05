import Foundation

/// 20 ms of heard audio for the playout: 16 kHz 16-bit little-endian PCM, 640 bytes.
public struct HeardAudio: Equatable, Sendable {
    /// The Frame's header as heard, so `codec` says what it came as. For concealment, the
    /// missing Frame's `seq`.
    public var header: FrameHeader
    public var pcm: Data
    /// Packet loss concealment for a missing or rejected codec 1 Frame.
    public var concealed: Bool
}

/// Turns heard Frames into PCM for the playout, whatever their codec, so this Radio plays
/// codec 0 and codec 1 whichever it sends (docs/protocol.md "Codecs", "Codec 1", #303). The
/// R1's FrameDecoder, with concealment, which libopus offers and Android's MediaCodec doesn't.
///
/// - Codec 0 goes through as it came.
/// - Codec 1 is decoded, with a fresh decoder whenever `sender` or `spurt` changes ("Each
///   Turn is its own Opus stream"). A Frame the decoder rejects, or that isn't 20 ms, is
///   dropped ("MUST drop a Frame its decoder rejects").
/// - Each missing `seq` before a codec 1 Frame, rejected ones included, gets 20 ms of the
///   decoder's concealment, in order, ahead of that Frame ("Receiving Frames"). Frames come
///   in order over one WebSocket, so a `seq` that's skipped is lost, not late. Past
///   `maxConcealed` the rest is left as a gap, which the playout plays as silence.
/// - Any other codec is dropped.
///
/// Not thread-safe: call it on the session's queue.
public final class HeardFrames {
    /// 100 ms: concealment has faded out by then, so longer losses are just silence.
    public static let maxConcealed = 5

    private let makeDecoder: () -> Codec1Decoding?
    private var decoder: Codec1Decoding?
    private var turn: (sender: UInt16, spurt: UInt16)?
    /// The `seq` the current Turn's next Frame should have.
    private var expected = 0
    /// No decoder could be made for this Turn: don't try again for every Frame.
    private var unavailable = false

    /// Codec 1 Frames dropped because the decoder rejected them, or none could be made.
    public private(set) var rejected = 0

    public init(makeDecoder: @escaping () -> Codec1Decoding? = { try? Codec1Decoder() }) {
        self.makeDecoder = makeDecoder
    }

    /// The audio `frame` brings, in playing order: none if it's dropped, more than one if
    /// concealment for missing Frames comes first.
    public func decode(_ frame: Frame) -> [HeardAudio] {
        let h = frame.header
        if turn?.sender != h.sender || turn?.spurt != h.spurt {
            reset()
            turn = (h.sender, h.spurt)
            expected = Int(h.seq)
        }
        let seq = Int(h.seq)
        switch h.codec {
        case .pcm16:
            expected = max(expected, seq + 1)
            return [HeardAudio(header: h, pcm: frame.payload, concealed: false)]
        case .opus:
            guard seq >= expected else { return [] } // late or repeated: its place has gone
            return decodeOpus(frame, seq: seq)
        default:
            return [] // a codec this version doesn't have
        }
    }

    /// `talking` for `sender`: their new Turn is a new Opus stream, even if a reused sender id
    /// and spurt 0 make it look like the last one.
    public func talking(sender: UInt16) {
        if turn?.sender == sender { reset() }
    }

    /// Forgets the Turn and its decoder: off the Channel.
    public func reset() {
        decoder = nil
        turn = nil
        unavailable = false
    }

    private func decodeOpus(_ frame: Frame, seq: Int) -> [HeardAudio] {
        if decoder == nil, !unavailable {
            decoder = makeDecoder()
            unavailable = decoder == nil
        }
        guard let d = decoder else { rejected += 1; return [] }
        var out: [HeardAudio] = []
        for missing in expected..<min(seq, expected + Self.maxConcealed) {
            var h = frame.header
            h.seq = UInt16(missing)
            out.append(HeardAudio(header: h, pcm: Self.littleEndian(d.conceal()), concealed: true))
        }
        guard let pcm = d.decode(frame.payload), pcm.count == Codec1.frameSamples else {
            rejected += 1
            expected = seq // concealed with the next Frame, like any missing one
            return out
        }
        expected = seq + 1
        out.append(HeardAudio(header: frame.header, pcm: Self.littleEndian(pcm), concealed: false))
        return out
    }

    private static func littleEndian(_ samples: [Int16]) -> Data {
        TalkController.littleEndian(samples[...])
    }
}
