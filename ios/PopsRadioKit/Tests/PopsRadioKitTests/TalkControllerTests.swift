import XCTest
@testable import PopsRadioKit

/// A microphone the test speaks into: each `feed` is samples as the capture delivers them.
final class FakeCapture: AudioCapture {
    private(set) var starts = 0
    private(set) var stops = 0
    private(set) var running = false
    private var deliver: (([Int16]) -> Void)?
    /// Every callback handed over, so a test can play a late chunk from an old start.
    private(set) var callbacks: [([Int16]) -> Void] = []

    func start(_ samples: @escaping ([Int16]) -> Void) {
        starts += 1
        running = true
        deliver = samples
        callbacks.append(samples)
    }

    func stop() {
        stops += 1
        running = false
        deliver = nil
    }

    func feed(_ samples: [Int16]) { deliver?(samples) }

    /// `n` whole Frames, each filled with its own value, starting at `from`.
    func feedFrames(_ n: Int, from: Int16 = 1) {
        for i in 0..<n { feed([Int16](repeating: from + Int16(i), count: TalkController.samplesPerFrame)) }
    }
}

/// The Channel, as far as talking goes: what was sent, and who we are.
final class FakeSink: TalkSink {
    var you: UInt16? = 7
    private(set) var messages: [RadioMessage] = []
    private(set) var frames: [Frame] = []
    /// Messages and Frames together, in the order sent: "floor", "frame", "end".
    private(set) var wire: [String] = []

    func send(_ message: RadioMessage) -> Bool {
        messages.append(message)
        wire.append(message == .floor ? "floor" : message == .end ? "end" : "other")
        return true
    }

    func send(_ frame: Frame) -> Bool {
        frames.append(frame)
        wire.append("frame")
        return true
    }
}

final class TalkControllerTests: XCTestCase {
    var capture: FakeCapture!
    var sink: FakeSink!
    var now: TimeInterval = 0
    var logs: [String] = []

    override func setUp() {
        capture = FakeCapture()
        sink = FakeSink()
        now = 0
        logs = []
    }

    /// A controller on the Channel, as sender 7, sending codec 0 so a test can read the samples
    /// (Codec1TalkTests send codec 1).
    func linked() -> TalkController {
        let t = TalkController(capture: capture, sink: sink, now: { [unowned self] in now }, sendCodec: .pcm16)
        t.onLog = { [unowned self] in logs.append($0) }
        t.linkChanged(up: true)
        return t
    }

    /// The fill value of each Frame sent (each fed Frame is one value throughout).
    var sentValues: [Int16] {
        sink.frames.map { f in Int16(bitPattern: UInt16(f.payload[0]) | UInt16(f.payload[1]) << 8) }
    }

    func testPressingAsksForTheFloorAndOpensTheMicrophone() {
        let t = linked()
        t.press()
        XCTAssertEqual(sink.messages, [.floor])
        XCTAssertEqual(capture.starts, 1)
        XCTAssertTrue(capture.running)
        XCTAssertEqual(t.floor.state, .requesting)
        XCTAssertEqual(t.screen, .waiting)
    }

    func testEachPressThatAsksForTheFloorStartsATurn() {
        let t = linked()
        var started = 0
        t.onTurnStarted = { started += 1 }
        t.press()
        XCTAssertEqual(started, 1, "at the press, before the grant (#305)")
        t.heard(.granted)
        t.release()
        XCTAssertEqual(started, 1)
        t.press()
        XCTAssertEqual(started, 2)
    }

    func testAPressOffTheChannelStartsNoTurn() {
        let t = TalkController(capture: capture, sink: sink, now: { 0 })
        var started = 0
        t.onTurnStarted = { started += 1 }
        t.press()
        XCTAssertEqual(sink.messages, [], "no link: no floor")
        XCTAssertEqual(started, 0)
    }

    func testAudioBeforeTheGrantIsHeldThenSentFromSeqZeroAndGoesOnLive() {
        let t = linked()
        t.press()
        capture.feedFrames(3, from: 1)
        XCTAssertEqual(sink.frames, [], "nothing goes out before granted")
        t.heard(.granted)
        XCTAssertEqual(t.screen, .talking)
        capture.feedFrames(2, from: 4)
        XCTAssertEqual(sentValues, [1, 2, 3, 4, 5])
        XCTAssertEqual(sink.frames.map(\.header.seq), [0, 1, 2, 3, 4])
        for f in sink.frames {
            XCTAssertEqual(f.header.codec, .pcm16)
            XCTAssertEqual(f.header.sender, 7)
            XCTAssertEqual(f.header.spurt, 0, "the first Turn is spurt 0")
            XCTAssertEqual(f.payload.count, FrameHeader.pcm16PayloadBytes)
        }
    }

    func testSamplesAreCutInto320SampleLittleEndianFrames() {
        let t = linked()
        t.press()
        t.heard(.granted)
        // 700 samples in uneven chunks: two whole Frames, 60 samples left over.
        let samples = (0..<700).map { Int16($0 - 350) }
        capture.feed(Array(samples[0..<100]))
        capture.feed(Array(samples[100..<500]))
        capture.feed(Array(samples[500..<700]))
        XCTAssertEqual(sink.frames.count, 2)
        var expected = Data()
        for s in samples[0..<640] { expected.append(UInt8(UInt16(bitPattern: s) & 0xff)); expected.append(UInt8(UInt16(bitPattern: s) >> 8)) }
        XCTAssertEqual(sink.frames[0].payload + sink.frames[1].payload, expected)
    }

    func testThePreRollKeepsTheLatestFiftyFrames() {
        let t = linked()
        t.press()
        capture.feedFrames(60, from: 1)
        t.heard(.granted)
        XCTAssertEqual(sentValues, Array(11...60))
        XCTAssertEqual(sink.frames.map(\.header.seq), (0..<50).map(UInt16.init))
    }

    func testDeniedThrowsThePreRollAwayAndShowsWait() {
        let t = linked()
        t.press()
        capture.feedFrames(5)
        t.heard(.denied(who: 2))
        XCTAssertFalse(capture.running)
        XCTAssertEqual(t.screen, .wait)
        t.release()
        XCTAssertNil(t.screen)
        // A later Turn doesn't carry the denied Turn's audio.
        t.press()
        capture.feedFrames(1, from: 40)
        t.heard(.granted)
        XCTAssertEqual(sentValues, [40])
        XCTAssertEqual(sink.frames[0].header.seq, 0)
    }

    func testReleasedBeforeTheGrantSendsWhatWasCapturedThenEnd() {
        let t = linked()
        t.press()
        capture.feedFrames(4)
        t.release()
        XCTAssertFalse(capture.running)
        XCTAssertEqual(t.screen, .waiting)
        t.heard(.granted)
        XCTAssertEqual(sink.wire, ["floor", "frame", "frame", "frame", "frame", "end"])
        XCTAssertEqual(sentValues, [1, 2, 3, 4])
        XCTAssertNil(t.screen)
    }

    func testReleasingWhileTalkingStopsTheMicrophoneThenSendsEnd() {
        let t = linked()
        t.press()
        t.heard(.granted)
        capture.feedFrames(2)
        capture.feed([1, 2, 3]) // part of a Frame: never sent
        t.release()
        XCTAssertFalse(capture.running)
        XCTAssertEqual(sink.wire, ["floor", "frame", "frame", "end"])
        XCTAssertEqual(t.floor.state, .ready)
        XCTAssertTrue(logs.contains("Turn sent: spurt 0, 2 Frames (0.04 s), codec 0"), "\(logs)")
    }

    func testEachFloorIsTheNextSpurtAndSeqStartsAgain() {
        let t = linked()
        for spurt in UInt16(0)...2 {
            t.press()
            t.heard(.granted)
            capture.feedFrames(2)
            t.release()
            XCTAssertEqual(sink.frames.suffix(2).map(\.header.spurt), [spurt, spurt])
            XCTAssertEqual(sink.frames.suffix(2).map(\.header.seq), [0, 1])
        }
    }

    func testTheServiceEndingOurTurnStopsTheMicrophone() {
        let t = linked()
        t.press()
        t.heard(.granted)
        capture.feedFrames(1)
        t.heard(.end(who: 7, reason: .limit))
        XCTAssertFalse(capture.running)
        capture.feedFrames(1) // too late
        XCTAssertEqual(sink.frames.count, 1)
        XCTAssertNil(t.screen)
        t.release()
        XCTAssertEqual(sink.messages, [.floor], "no end of our own after the service's")
    }

    func testAnotherMembersTurnIsListening() {
        let t = linked()
        t.heard(.talking(who: 2))
        XCTAssertEqual(t.floor.state, .listening)
        t.heard(.end(who: 2, reason: .end))
        XCTAssertEqual(t.floor.state, .ready)
    }

    func testJoiningMidTurnListens() {
        let t = TalkController(capture: capture, sink: sink, now: { 0 })
        t.heard(.joined(Joined(v: 1, you: 7, members: [], talking: 2, isPrivate: false)))
        XCTAssertEqual(t.floor.state, .listening)
    }

    func testTheLinkDroppingMidTurnStopsEverything() {
        let t = linked()
        t.press()
        t.heard(.granted)
        capture.feedFrames(1)
        t.linkChanged(up: false)
        XCTAssertFalse(capture.running)
        capture.feedFrames(1)
        XCTAssertEqual(sink.frames.count, 1)
        XCTAssertEqual(t.floor.state, .noLink)
        XCTAssertEqual(t.screen, .notConnected, "the button is still down")
        t.release()
        XCTAssertNil(t.screen)
    }

    func testPressingWithNoLinkShowsNotConnectedAndSendsNothing() {
        let t = TalkController(capture: capture, sink: sink, now: { 0 })
        t.press()
        XCTAssertEqual(t.screen, .notConnected)
        XCTAssertEqual(capture.starts, 0)
        XCTAssertEqual(sink.messages, [])
    }

    func testALateChunkFromAStoppedMicrophoneIsIgnored() {
        let t = linked()
        t.press()
        let first = capture.callbacks[0]
        t.heard(.denied(who: 2))
        t.release()
        t.press()
        first([Int16](repeating: 99, count: TalkController.samplesPerFrame)) // from the first press, late
        t.heard(.granted)
        capture.feedFrames(1, from: 5)
        XCTAssertEqual(sentValues, [5])
    }

    func testTheMicrophonesStartUpTimeIsMeasuredToTheFirstFrame() {
        let t = linked()
        now = 10
        t.press()
        now = 10.05
        capture.feed([Int16](repeating: 0, count: 100))
        now = 10.143
        capture.feed([Int16](repeating: 0, count: 300))
        XCTAssertEqual(t.micStartup ?? 0, 0.143, accuracy: 0.0001)
        XCTAssertEqual(logs, ["Microphone: first Frame 143 ms after the button went down"])
        now = 10.2
        capture.feedFrames(3)
        XCTAssertEqual(logs.count, 1, "once a press")
    }

    func testChangesAreReported() {
        let t = linked()
        var changes = 0
        t.onChange = { changes += 1 }
        t.press()
        t.heard(.granted)
        t.release()
        XCTAssertEqual(changes, 3)
    }
}
