import XCTest
@testable import PopsRadioKit

/// The Floor's sounds, as the talk controller hands them to be played (#302; docs/client-behaviour.md,
/// "States and sounds"): the chirp on `granted`, the busy tone on `denied`, the low double buzz
/// for a press with no connection. The kerchunk and roger are Playback's (PlaybackSoundsTests).
final class TalkSoundsTests: XCTestCase {
    private let capture = FakeCapture()
    private let sink = FakeSink()
    private var sounds: [RadioSound] = []

    private func controller(linked: Bool = true) -> TalkController {
        let t = TalkController(capture: capture, sink: sink, now: { 0 }, sendCodec: .pcm16)
        t.onSound = { [unowned self] in sounds.append($0) }
        if linked { t.linkChanged(up: true) }
        return t
    }

    func testGrantedWhileHeldChirps() {
        let t = controller()
        t.press()
        XCTAssertEqual(sounds, [], "nothing while waiting: the pale grey …")
        t.heard(.granted)
        XCTAssertEqual(sounds, [.chirp])
        t.release()
        XCTAssertEqual(sounds, [.chirp], "no roger for your own Turn")
        t.heard(.end(who: 7, reason: .end))
        XCTAssertEqual(sounds, [.chirp])
    }

    func testNoChirpWhenTheButtonCameUpFirst() {
        let t = controller()
        t.press()
        t.release()
        t.heard(.granted)
        XCTAssertEqual(sounds, [])
    }

    func testDeniedIsTheBusyTone() {
        let t = controller()
        t.heard(.talking(who: 3))
        t.press()
        t.heard(.denied(who: 3))
        XCTAssertEqual(sounds, [.busy])
        XCTAssertEqual(t.screen, .wait)
    }

    func testAPressWithNoConnectionIsTheLowDoubleBuzz() {
        let t = controller(linked: false)
        t.press()
        XCTAssertEqual(sounds, [.noLink])
        XCTAssertEqual(t.screen, .notConnected)
        t.release()
        t.press()
        XCTAssertEqual(sounds, [.noLink, .noLink], "every press")
    }

    func testAnotherMembersEndIsntTheControllersToPlay() {
        let t = controller()
        t.heard(.talking(who: 3))
        t.heard(.end(who: 3, reason: .end))
        XCTAssertEqual(sounds, [], "the roger waits for the Turn to play out, in Playback")
    }

    /// #294: Apple's Push to Talk plays its own sound for the grant; ours is skipped (#310).
    func testUnderPushToTalkTheChirpIsSkippedAndTheRestKept() {
        let t = controller()
        t.soundsUnderPushToTalk = true
        t.press()
        t.heard(.granted)
        t.release()
        t.heard(.talking(who: 3))
        t.press()
        t.heard(.denied(who: 3))
        XCTAssertEqual(sounds, [.busy])
    }

    /// The chirp mustn't go out in the Turn (the R1's #90): what the microphone hears while it
    /// plays, and for the loudspeaker's latency after, goes as silence.
    func testTheMicrophoneIsMutedForTheChirp() {
        let t = controller()
        t.press()
        capture.feedFrames(2, from: 1) // the Pre-roll, from before the chirp
        t.heard(.granted)
        let muted = TalkController.chirpMuteSamples / TalkController.samplesPerFrame
        capture.feedFrames(muted + 2, from: 10)
        let values = sink.frames.map { f in Int16(bitPattern: UInt16(f.payload[0]) | UInt16(f.payload[1]) << 8) }
        XCTAssertEqual(values, [1, 2] + [Int16](repeating: 0, count: muted) + [Int16(10 + muted), Int16(11 + muted)])
        XCTAssertGreaterThanOrEqual(Double(TalkController.chirpMuteSamples) / 16_000, 0.06 + 0.24,
                                    "the chirp's 60 ms and the R1's measured 240 ms of output latency")
    }

    func testNoMuteUnderPushToTalkWithNoChirp() {
        let t = controller()
        t.soundsUnderPushToTalk = true
        t.press()
        t.heard(.granted)
        capture.feedFrames(2, from: 10)
        XCTAssertEqual(sink.frames.map { $0.payload[0] }, [10, 11])
    }
}
