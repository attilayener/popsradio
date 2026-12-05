import Foundation
import XCTest
@testable import PopsRadioKit

/// A decoder the test scripts: each packet's first byte is the sample value it decodes to,
/// and 0xFF is a packet it rejects. Concealment is all 7s.
final class FakeCodec1Decoder: Codec1Decoding {
    private(set) var decoded = 0
    private(set) var concealed = 0

    func decode(_ packet: Data) -> [Int16]? {
        guard let b = packet.first, b != 0xFF else { return nil }
        decoded += 1
        return [Int16](repeating: Int16(b), count: Codec1.frameSamples)
    }

    func conceal() -> [Int16] {
        concealed += 1
        return [Int16](repeating: 7, count: Codec1.frameSamples)
    }
}

/// Heard Frames to 16 kHz PCM for the playout, whatever their codec (docs/protocol.md
/// "Codec 1", "Receiving Frames"; #303).
final class HeardFramesTests: XCTestCase {
    private var made: [FakeCodec1Decoder] = []
    private var makeFails = false
    private lazy var frames = HeardFrames(makeDecoder: { [unowned self] in
        if makeFails { return nil }
        let d = FakeCodec1Decoder()
        made.append(d)
        return d
    })

    private func opus(sender: UInt16 = 1, spurt: UInt16 = 0, seq: UInt16, byte: UInt8 = 1) -> Frame {
        Frame(header: FrameHeader(codec: .opus, sender: sender, spurt: spurt, seq: seq), payload: Data([byte, 0, 0]))
    }

    /// Each piece of audio as "seq:first sample", with a "c" for concealment.
    private func heard(_ f: Frame) -> [String] {
        frames.decode(f).map { a in
            XCTAssertEqual(a.pcm.count, FrameHeader.pcm16PayloadBytes)
            let s = Int16(bitPattern: UInt16(a.pcm[0]) | UInt16(a.pcm[1]) << 8)
            return "\(a.header.seq):\(s)\(a.concealed ? "c" : "")"
        }
    }

    func testCodec0PassesThroughAsItCame() {
        let f = Frame(header: FrameHeader(codec: .pcm16, sender: 1, spurt: 0, seq: 0),
                      payload: Data(repeating: 3, count: FrameHeader.pcm16PayloadBytes))
        XCTAssertEqual(frames.decode(f), [HeardAudio(header: f.header, pcm: f.payload, concealed: false)])
        XCTAssertTrue(made.isEmpty, "no Opus decoder for codec 0")
    }

    func testCodec1DecodesTo640BytesOfPCMKeepingItsHeader() {
        let out = frames.decode(opus(seq: 0, byte: 5))
        XCTAssertEqual(out.count, 1)
        XCTAssertEqual(out.first?.header.codec, .opus)
        XCTAssertEqual(out.first?.pcm, TalkController.littleEndian([Int16](repeating: 5, count: 320)[...]))
    }

    func testEachMissingSeqIsConcealedBeforeTheFrameAfterIt() {
        XCTAssertEqual(heard(opus(seq: 9, byte: 1)), ["9:1"])
        XCTAssertEqual(heard(opus(seq: 12, byte: 2)), ["10:7c", "11:7c", "12:2"])
        XCTAssertEqual(made.first?.concealed, 2)
    }

    func testAFreshDecoderForEachTurn() {
        _ = heard(opus(spurt: 0, seq: 0))
        _ = heard(opus(spurt: 0, seq: 1))
        _ = heard(opus(spurt: 1, seq: 0))
        _ = heard(opus(sender: 2, spurt: 1, seq: 0))
        XCTAssertEqual(made.count, 3)
    }

    func testANewTurnConcealsNothingBeforeItsFirstFrame() {
        _ = heard(opus(spurt: 0, seq: 3))
        XCTAssertEqual(heard(opus(spurt: 1, seq: 5)), ["5:1"], "joined part way through: nothing before is missing")
    }

    func testARejectedFrameIsDroppedThenConcealedLikeAMissingOne() {
        _ = heard(opus(seq: 0))
        XCTAssertEqual(heard(opus(seq: 1, byte: 0xFF)), [])
        XCTAssertEqual(heard(opus(seq: 2, byte: 3)), ["1:7c", "2:3"])
        XCTAssertEqual(frames.rejected, 1)
    }

    func testALongGapIsConcealedOnlySoFarAndTheRestLeftAsAGap() {
        _ = heard(opus(seq: 0))
        let out = heard(opus(seq: 50, byte: 2))
        XCTAssertEqual(out.count, HeardFrames.maxConcealed + 1)
        XCTAssertEqual(out.last, "50:2")
    }

    func testALateOrRepeatedFrameIsDropped() {
        _ = heard(opus(seq: 4))
        XCTAssertEqual(heard(opus(seq: 4)), [])
        XCTAssertEqual(heard(opus(seq: 2)), [])
        XCTAssertEqual(made.first?.decoded, 1)
    }

    func testWithNoDecoderCodec1IsDropped() {
        makeFails = true
        XCTAssertEqual(heard(opus(seq: 0)), [])
        XCTAssertEqual(heard(opus(seq: 1)), [])
    }

    func testAnUnknownCodecIsDropped() {
        let f = Frame(header: FrameHeader(codec: Codec(rawValue: 9), sender: 1, spurt: 0, seq: 0), payload: Data([1]))
        XCTAssertEqual(frames.decode(f), [])
    }

    func testResetForgetsTheTurn() {
        _ = heard(opus(seq: 0))
        frames.reset()
        XCTAssertEqual(heard(opus(seq: 3)), ["3:1"], "no concealment for seqs before the reset")
        XCTAssertEqual(made.count, 2)
    }

    func testRealOpusPacketsDecode() throws {
        let real = HeardFrames()
        let e = try Codec1Encoder()
        let packets = Codec1Tests.packets(Codec1Tests.tone(seconds: 0.2), e)
        var pcm: [HeardAudio] = []
        for (i, p) in packets.enumerated() where i != 3 {
            pcm += real.decode(Frame(header: FrameHeader(codec: .opus, sender: 1, spurt: 0, seq: UInt16(i)), payload: p))
        }
        XCTAssertEqual(pcm.map(\.header.seq), Array(0..<10))
        XCTAssertEqual(pcm.map(\.concealed), (0..<10).map { $0 == 3 })
    }
}
