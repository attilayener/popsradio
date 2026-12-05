import Foundation
import XCTest
@testable import PopsRadioKit

/// Sending codec 1 (#303): a fresh encoder each Turn, the Pre-roll as encoded Frames,
/// codec 0 when there's no encoder or the setting says so.
final class Codec1TalkTests: XCTestCase {
    private var capture: FakeCapture!
    private var sink: FakeSink!
    private var logs: [String] = []
    private var encoders: [Codec1Encoder] = []
    private var noEncoder = false

    override func setUp() {
        capture = FakeCapture()
        sink = FakeSink()
        logs = []
        encoders = []
        noEncoder = false
    }

    /// A controller with the default send codec, on the Channel as sender 7.
    private func linked() -> TalkController {
        let t = TalkController(capture: capture, sink: sink, now: { 0 }, makeEncoder: { [unowned self] in
            if noEncoder { return nil }
            let e = try! Codec1Encoder()
            encoders.append(e)
            return e
        })
        t.onLog = { [unowned self] in logs.append($0) }
        t.linkChanged(up: true)
        return t
    }

    /// `frames` Frames of a 440 Hz tone, in Frame-sized chunks.
    private func feedTone(_ frames: Int) {
        let tone = Codec1Tests.tone(seconds: Double(frames) * 0.02)
        for i in 0..<frames { capture.feed(Array(tone[(i * 320)..<((i + 1) * 320)])) }
    }

    func testTheDefaultIsCodec1() {
        XCTAssertEqual(TalkController(capture: capture, sink: sink, now: { 0 }).sendCodec, .opus)
    }

    func testATurnGoesOutAsCodec1With60BytePacketsThatDecode() throws {
        let t = linked()
        t.press()
        t.heard(.granted)
        feedTone(25)
        t.release()
        XCTAssertEqual(sink.frames.count, 25)
        XCTAssertEqual(sink.frames.map(\.header.seq), (0..<25).map(UInt16.init))
        XCTAssertTrue(sink.frames.allSatisfy { $0.header.codec == .opus && $0.payload.count == 60 })
        let d = try Codec1Decoder()
        let pcm = sink.frames.flatMap { d.decode($0.payload) ?? [] }
        XCTAssertEqual(pcm.count, 25 * 320)
        XCTAssertEqual(Codec1Tests.pitch(pcm[(10 * 320)...]), 440, accuracy: 5)
        XCTAssertTrue(logs.contains("Turn sent: spurt 0, 25 Frames (0.50 s), codec 1"), "\(logs)")
    }

    func testThePreRollIsKeptAsEncodedFramesAndGoesFirst() throws {
        let t = linked()
        t.press()
        feedTone(5)
        XCTAssertEqual(sink.frames, [])
        t.heard(.granted)
        feedTone(2)
        XCTAssertEqual(sink.frames.map(\.header.seq), (0..<7).map(UInt16.init))
        XCTAssertTrue(sink.frames.allSatisfy { $0.header.codec == .opus })
        XCTAssertEqual(encoders.count, 1, "one encoder for the Pre-roll and the rest of the Turn")
    }

    func testAFreshEncoderEachTurn() {
        let t = linked()
        for _ in 0..<3 {
            t.press()
            t.heard(.granted)
            feedTone(1)
            t.release()
        }
        XCTAssertEqual(encoders.count, 3)
        XCTAssertEqual(Set(encoders.map(ObjectIdentifier.init)).count, 3)
    }

    func testPressingAgainBeforeTheGrantKeepsTheTurnsEncoder() {
        let t = linked()
        t.press()
        feedTone(2)
        t.release()
        t.press()
        feedTone(2)
        t.heard(.granted)
        XCTAssertEqual(encoders.count, 1, "one Turn, one Opus stream")
        XCTAssertEqual(sink.frames.map(\.header.seq), [0, 1, 2, 3])
    }

    func testDeniedThrowsTheEncoderAwayWithThePreRoll() {
        let t = linked()
        t.press()
        feedTone(3)
        weak var first = encoders.first
        encoders.removeAll()
        t.heard(.denied(who: 2))
        XCTAssertNil(first, "the denied Turn's encoder is gone")
        t.release()
        t.press()
        t.heard(.granted)
        feedTone(1)
        XCTAssertEqual(sink.frames.count, 1)
        XCTAssertEqual(encoders.count, 1)
    }

    func testWithNoEncoderTheTurnGoesAsCodec0() {
        noEncoder = true
        let t = linked()
        t.press()
        t.heard(.granted)
        feedTone(2)
        XCTAssertEqual(sink.frames.map(\.header.codec), [.pcm16, .pcm16])
        XCTAssertEqual(sink.frames.map(\.payload.count), [640, 640])
        XCTAssertTrue(logs.contains("No Opus encoder: this Turn goes as codec 0"), "\(logs)")
    }

    func testAPacketTheEncoderCantMakeGoesAsCodec0SoNoSeqIsMissed() {
        final class Flaky: Codec1Encoding {
            let real = try! Codec1Encoder()
            var calls = 0
            func encode(_ pcm: ArraySlice<Int16>) -> Data? {
                calls += 1
                return calls == 2 ? nil : real.encode(pcm)
            }
        }
        let flaky = Flaky()
        let t = TalkController(capture: capture, sink: sink, now: { 0 }, makeEncoder: { flaky })
        t.linkChanged(up: true)
        t.press()
        feedTone(2) // into the Pre-roll, the second one codec 0
        t.heard(.granted)
        feedTone(1)
        XCTAssertEqual(sink.frames.map(\.header.seq), [0, 1, 2])
        XCTAssertEqual(sink.frames.map(\.header.codec), [.opus, .pcm16, .opus])
    }

    func testACodec1TurnsTranscriptGetsThePCMFedToTheEncoder() {
        let t = linked()
        var turns: [OwnTurn] = []
        t.onTurn = { turns.append($0) }
        t.press()
        feedTone(2) // through the Pre-roll
        t.heard(.granted)
        feedTone(1)
        t.release()
        XCTAssertEqual(sink.frames.map(\.header.codec), [.opus, .opus, .opus])
        let tone = Codec1Tests.tone(seconds: 0.04)
        XCTAssertEqual(turns.map(\.samples), [tone + Array(tone.prefix(320))])
    }

    func testTheSettingSwitchesToCodec0FromTheNextTurn() {
        let t = linked()
        t.press()
        t.heard(.granted)
        t.sendCodec = .pcm16 // mid-Turn: this Turn stays codec 1
        feedTone(1)
        t.release()
        t.press()
        t.heard(.granted)
        feedTone(1)
        XCTAssertEqual(sink.frames.map(\.header.codec), [.opus, .pcm16])
        XCTAssertEqual(encoders.count, 1)
    }

    func testEachJoinLogsWhichCodecItSends() {
        let t = linked()
        t.heard(.joined(Joined(v: 1, you: 7, members: [], talking: nil, isPrivate: false)))
        t.sendCodec = .pcm16
        t.heard(.joined(Joined(v: 1, you: 7, members: [], talking: nil, isPrivate: false)))
        XCTAssertEqual(logs, ["Sending codec 1 (Opus)", "Sending codec 0 (raw PCM)"])
    }
}
