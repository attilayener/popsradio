import XCTest
@testable import PopsRadioKit

/// The Talker's own Turn as captured, handed over when it ends, and its WAV for
/// `/transcribe` (#304, docs/protocol.md "Sending a Turn for Transcription").
final class OwnTurnTests: XCTestCase {
    func u32(_ d: Data, _ at: Int) -> UInt32 { d[at..<at + 4].enumerated().reduce(0) { $0 | UInt32($1.element) << (8 * $1.offset) } }
    func u16(_ d: Data, _ at: Int) -> UInt16 { UInt16(d[at]) | UInt16(d[at + 1]) << 8 }
    func ascii(_ d: Data, _ at: Int, _ n: Int) -> String { String(decoding: d[at..<at + n], as: UTF8.self) }

    func testTheWAVIs16kHzMono16BitWithTheSamplesLittleEndian() {
        let turn = OwnTurn(who: 3, spurt: 5, samples: [1, -2, 0x1234])
        let wav = turn.wav
        XCTAssertEqual(wav.count, 44 + 6)
        XCTAssertEqual(ascii(wav, 0, 4), "RIFF")
        XCTAssertEqual(u32(wav, 4), 36 + 6)
        XCTAssertEqual(ascii(wav, 8, 8), "WAVEfmt ")
        XCTAssertEqual(u32(wav, 16), 16)
        XCTAssertEqual(u16(wav, 20), 1, "PCM")
        XCTAssertEqual(u16(wav, 22), 1, "mono")
        XCTAssertEqual(u32(wav, 24), 16_000)
        XCTAssertEqual(u32(wav, 28), 32_000, "bytes a second")
        XCTAssertEqual(u16(wav, 32), 2, "block align")
        XCTAssertEqual(u16(wav, 34), 16, "bits")
        XCTAssertEqual(ascii(wav, 36, 4), "data")
        XCTAssertEqual(u32(wav, 40), 6)
        XCTAssertEqual(Array(wav[44...]), [0x01, 0x00, 0xFE, 0xFF, 0x34, 0x12])
    }

    func testTheLengthIsTheSamplesAt16kHz() {
        XCTAssertEqual(OwnTurn(who: 1, spurt: 0, samples: [Int16](repeating: 0, count: 16_000 * 3)).seconds, 3)
    }

    func testATurnIsCutAt62Seconds() {
        let samples = [Int16](repeating: 7, count: 16_000 * 63)
        let turn = OwnTurn(who: 1, spurt: 0, samples: samples)
        XCTAssertEqual(turn.seconds, 62)
        XCTAssertEqual(turn.wav.count, 44 + 62 * 32_000)
    }

    // MARK: - From the talk path

    var capture: FakeCapture!
    var sink: FakeSink!
    var turns: [OwnTurn] = []

    override func setUp() {
        capture = FakeCapture()
        sink = FakeSink()
        turns = []
    }

    func linked() -> TalkController {
        let t = TalkController(capture: capture, sink: sink, now: { 0 })
        t.onTurn = { [unowned self] in turns.append($0) }
        t.linkChanged(up: true)
        return t
    }

    func values(_ turn: OwnTurn) -> [Int16] {
        stride(from: 0, to: turn.samples.count, by: TalkController.samplesPerFrame).map { turn.samples[$0] }
    }

    func testReleasingHandsOverTheTurnAsSentPreRollIncluded() {
        let t = linked()
        t.press()
        capture.feedFrames(2, from: 1) // the Pre-roll
        t.heard(.granted)
        capture.feedFrames(3, from: 3)
        capture.feed([9, 9, 9]) // part of a Frame, never sent
        XCTAssertEqual(turns.count, 0, "nothing until the Turn ends")
        t.release()
        XCTAssertEqual(turns.count, 1)
        XCTAssertEqual(turns[0].who, 7)
        XCTAssertEqual(turns[0].spurt, 0)
        XCTAssertEqual(turns[0].samples.count, 5 * TalkController.samplesPerFrame)
        XCTAssertEqual(values(turns[0]), [1, 2, 3, 4, 5])
    }

    func testReleasedBeforeTheGrantHandsOverThePreRollThatWasSent() {
        let t = linked()
        t.press()
        capture.feedFrames(2, from: 1)
        t.release()
        XCTAssertEqual(turns.count, 0, "the Pre-roll waits for the grant")
        t.heard(.granted)
        XCTAssertEqual(turns.map(values), [[1, 2]])
    }

    func testTheServiceEndingOurTurnHandsItOverOnce() {
        let t = linked()
        t.press()
        t.heard(.granted)
        capture.feedFrames(2)
        t.heard(.end(who: 7, reason: .limit))
        XCTAssertEqual(turns.count, 1)
        t.release()
        t.heard(.end(who: 7, reason: .end))
        XCTAssertEqual(turns.count, 1, "the other end finds nothing")
    }

    func testEachTurnIsItsOwn() {
        let t = linked()
        for spurt in 0..<2 {
            t.press()
            t.heard(.granted)
            capture.feedFrames(1, from: Int16(10 + spurt))
            t.release()
            t.heard(.end(who: 7, reason: .end))
        }
        XCTAssertEqual(turns.map(\.spurt), [0, 1])
        XCTAssertEqual(turns.map(values), [[10], [11]])
    }

    func testALongTurnKeepsOnly62Seconds() {
        let t = linked()
        t.press()
        t.heard(.granted)
        capture.feedFrames(63 * 50)
        t.release()
        XCTAssertEqual(turns.first?.seconds, 62)
    }

    func testDeniedHandsOverNothing() {
        let t = linked()
        t.press()
        capture.feedFrames(2)
        t.heard(.denied(who: 2))
        t.release()
        XCTAssertEqual(turns.count, 0)
    }

    func testTheLinkDroppingMidTurnForgetsIt() {
        let t = linked()
        t.press()
        t.heard(.granted)
        capture.feedFrames(2)
        t.linkChanged(up: false)
        t.release()
        XCTAssertEqual(turns.count, 0)
    }
}
