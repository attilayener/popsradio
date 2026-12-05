import XCTest
import PopsRadioKit
@testable import PopsRadio

/// Runs inside the app on the simulator (#301): a Turn goes through the real engine's graph,
/// and comes out the other end as a Turn played. Nothing is heard: CI's simulator has no
/// speaker to speak of, and the offline check renders into a buffer that's thrown away.
final class SpeakerOutputTests: XCTestCase {
    override func tearDown() {
        unsetenv("POPSRADIO_AUDIO")
        super.tearDown()
    }

    private func frame(_ seq: UInt16) -> Frame {
        Frame(header: FrameHeader(codec: .pcm16, sender: 7, spurt: 0, seq: seq),
              payload: Data(repeating: 0, count: FrameHeader.pcm16PayloadBytes))
    }

    /// Ten Frames and `end`, played through a SpeakerOutput; the report when it has played out.
    private func playATurn() throws -> TurnReport? {
        let playback = Playback(output: SpeakerOutput(), deliver: { DispatchQueue.main.async(execute: $0) })
        let finished = expectation(description: "the Turn played out")
        var report: TurnReport?
        playback.onTurnFinished = {
            report = $0
            finished.fulfill()
        }
        try playback.start()
        defer { playback.stop() }
        for seq: UInt16 in 0..<10 { playback.heard(frame(seq)) }
        playback.heard(.end(who: 7, reason: .end))
        wait(for: [finished], timeout: 5)
        return report
    }

    func testATurnPlaysThroughTheOfflineEngine() throws {
        setenv("POPSRADIO_AUDIO", "offline", 1)
        let report = try playATurn()
        XCTAssertEqual(report?.frames, 10)
        XCTAssertEqual(report?.gaps, 0)
    }

    func testATurnPlaysThroughWhicheverEngineThisMachineHas() throws {
        let report = try playATurn()
        XCTAssertEqual(report?.frames, 10)
        XCTAssertEqual(report?.gaps, 0)
    }
}
