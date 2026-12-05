import Foundation
import XCTest
@testable import PopsRadioKit

/// The playback rules (docs/protocol.md, "Receiving Frames"; docs/client-behaviour.md,
/// "Playback"), ported from the R1's PlayoutTest.kt and core/test_playout.c. One `step()` is
/// one 20 ms ask, so the steps are the clock: a Turn starts on the 4th step after its first
/// Frame arrived, 80 ms.
final class PlayoutTests: XCTestCase {
    private var p = Playout()

    /// A Frame whose 640 bytes are all seq + 1, so the test can see which plays and none
    /// looks like silence.
    static func frame(sender: UInt16 = 1, spurt: UInt16 = 0, seq: UInt16, codec: Codec = .pcm16) -> Frame {
        Frame(header: FrameHeader(codec: codec, sender: sender, spurt: spurt, seq: seq),
              payload: Data(repeating: UInt8(truncatingIfNeeded: seq + 1), count: FrameHeader.pcm16PayloadBytes))
    }

    private func heard(_ sender: UInt16, _ spurt: UInt16, _ seq: UInt16) {
        p.push(Self.frame(sender: sender, spurt: spurt, seq: seq))
    }

    /// A Frame of sender 1's spurt 0.
    private func heard(_ seq: UInt16) { heard(1, 0, seq) }

    /// What one step plays: "-" for no Turn, "w" for a Turn's first 80 ms, "g" for a gap's
    /// silence, "s" for a stall's silence, or the seq of the Frame that played.
    private func play() -> String {
        switch p.step() {
        case .idle: return "-"
        case .waiting: return "w"
        case .gap: return "g"
        case .stall: return "s"
        case .frame(let audio):
            XCTAssertEqual(audio.count, FrameHeader.pcm16PayloadBytes)
            return String(Int(audio.first!) - 1)
        }
    }

    private func play(_ n: Int) -> [String] { (0..<n).map { _ in play() } }

    func testNothingPlaysWithoutATurn() {
        XCTAssertEqual(play(2), ["-", "-"])
        p.end(sender: 1) // no Turn to end
        XCTAssertEqual(play(), "-")
    }

    func testATurnStartsOnTheFourthStepAfterItsFirstFrame() {
        heard(0)
        XCTAssertEqual(play(), "w")
        heard(1)
        XCTAssertEqual(play(), "w")
        heard(2)
        XCTAssertEqual(play(), "w")
        heard(3)
        XCTAssertEqual(play(), "0") // the 4th step: 80 ms
        for seq: UInt16 in 4..<20 {
            heard(seq)
            XCTAssertEqual(play(), String(seq - 3))
        }
        XCTAssertEqual(p.totals.stalls, 0)
    }

    func testAGapInSeqPlaysAsSilence() {
        heard(0); heard(1); heard(3) // 2 was lost
        XCTAssertEqual(play(7), ["w", "w", "w", "0", "1", "g", "3"])
        XCTAssertEqual(p.totals.gaps, 1)
    }

    func testAStallPlaysSilenceAndWaitsForTheLateFrame() {
        heard(0)
        XCTAssertEqual(play(4), ["w", "w", "w", "0"])
        XCTAssertEqual(play(), "s") // seq 1 is late: silence, and keep waiting for it
        heard(1)
        XCTAssertEqual(play(), "1") // not skipped: Frames come in order over one WebSocket
        XCTAssertEqual(p.totals.stalls, 1)
        XCTAssertEqual(p.totals.gaps, 0)
    }

    func testTheTurnDrainsAfterEndThenStops() {
        heard(0); heard(1)
        p.end(sender: 1)
        XCTAssertEqual(play(7), ["w", "w", "w", "0", "1", "-", "-"])
    }

    func testEndBeforeThe80msStillPlaysTheTurn() {
        heard(0)
        p.end(sender: 1)
        XCTAssertEqual(play(5), ["w", "w", "w", "0", "-"])
    }

    func testANewSpurtIsANewTurnPlayedOnceTheOldOneDrains() {
        heard(1, 0, 0); heard(1, 0, 1)
        heard(1, 1, 0) // the next Turn arrives before the last one has played out
        XCTAssertEqual(play(5), ["w", "w", "w", "0", "1"])
        XCTAssertEqual(play(), "0") // the new Turn's 80 ms has passed already
        XCTAssertEqual(play(), "s") // still its Turn: waiting for seq 1
    }

    func testANewSenderIsANewTurnWithItsOwn80ms() {
        heard(1, 0, 0)
        p.end(sender: 1)
        XCTAssertEqual(play(5), ["w", "w", "w", "0", "-"])
        heard(2, 0, 0)
        XCTAssertEqual(play(4), ["w", "w", "w", "0"])
    }

    func testANewSenderEndsTheTurnBeforeEvenWithoutEnd() {
        heard(1, 0, 0)
        heard(2, 0, 0)
        XCTAssertEqual(play(5), ["w", "w", "w", "0", "0"])
        XCTAssertEqual(p.totals.turnsFinished, 1)
    }

    func testEndForSomeoneElseDoesNotEndThisTurn() {
        heard(1, 0, 0)
        p.end(sender: 2)
        XCTAssertEqual(play(5), ["w", "w", "w", "0", "s"])
    }

    func testARepeatOfAFrameAlreadyPlayedIsDropped() {
        heard(0); heard(1)
        XCTAssertEqual(play(5), ["w", "w", "w", "0", "1"])
        heard(0) // a repeat
        XCTAssertEqual(play(), "s")
        XCTAssertEqual(p.totals.dropped, 1)
    }

    func testADuplicateWaitingToPlayIsDropped() {
        heard(0); heard(1); heard(1)
        p.end(sender: 1)
        XCTAssertEqual(play(6), ["w", "w", "w", "0", "1", "-"])
        XCTAssertEqual(p.totals.dropped, 1)
    }

    func testAFrameOfATurnThatHasFinishedIsDropped() {
        heard(0)
        p.end(sender: 1)
        XCTAssertEqual(play(5), ["w", "w", "w", "0", "-"])
        heard(1) // after the end: the service shouldn't, but it mustn't start a Turn
        XCTAssertEqual(play(4), ["-", "-", "-", "-"])
        XCTAssertEqual(p.totals.dropped, 1)
    }

    func testOnlyCodec0Plays() {
        p.push(Self.frame(seq: 0, codec: .opus))
        XCTAssertEqual(play(5), ["-", "-", "-", "-", "-"])
    }

    func testAFrameOfTheWrongLengthIsDropped() {
        p.push(Frame(header: FrameHeader(codec: .pcm16, sender: 1, spurt: 0, seq: 0), payload: Data(count: 320)))
        XCTAssertEqual(play(5), ["-", "-", "-", "-", "-"])
    }

    func testResetForgetsEverything() {
        heard(0)
        p.reset()
        XCTAssertEqual(play(5), ["-", "-", "-", "-", "-"])
    }

    func testAfterAStallItCatchesUpToTheNewestFrames() {
        heard(0)
        XCTAssertEqual(play(4), ["w", "w", "w", "0"])
        XCTAssertEqual(play(15), Array(repeating: "s", count: 15)) // 300 ms stalled
        for seq: UInt16 in 1...20 { heard(seq) }                   // then all at once
        // 20 buffered is past the 80 ms target plus 200 ms, so it skips the 15 the stall added.
        XCTAssertEqual(play(2), ["16", "17"])
        XCTAssertEqual(p.totals.skipped, 15)
    }

    func testAShortStallIsNotWorthSkippingFor() {
        heard(0)
        _ = play(4)
        _ = play(3)
        for seq: UInt16 in 1...5 { heard(seq) }
        XCTAssertEqual(play(), "1")
        XCTAssertEqual(p.totals.skipped, 0)
    }

    func testThePreRollBurstIsNeverSkipped() {
        for seq: UInt16 in 0..<50 { heard(seq) } // a second of Pre-roll, all at once
        XCTAssertEqual(play(3), ["w", "w", "w"])
        XCTAssertEqual(play(50), (0..<50).map(String.init))
        XCTAssertEqual(p.totals.skipped, 0)
    }

    func testATurnIsCappedAt60s() {
        for seq in 0..<(Playout.maxFrames + 5) { heard(UInt16(seq)) }
        XCTAssertEqual(p.totals.dropped, 5)
    }

    func testReportsEachTurnStartingAndFinishing() {
        var started: [UInt16] = []
        var finished: [TurnReport] = []
        p.onTurnStarted = { started.append($0) }
        p.onTurnFinished = { finished.append($0) }
        heard(1, 0, 0); heard(1, 0, 2)
        _ = play(3)
        XCTAssertEqual(started, [])
        _ = play()
        XCTAssertEqual(started, [1])
        p.end(sender: 1)
        _ = play(2)
        XCTAssertEqual(finished, [])
        _ = play() // drained
        XCTAssertEqual(finished, [TurnReport(sender: 1, spurt: 0, frames: 2, gaps: 1, stalls: 0, skipped: 0)])
    }

    func testBackToBackTurnsEachStartAndFinish() {
        var finished: [UInt16] = []
        p.onTurnFinished = { finished.append($0.sender) }
        heard(1, 0, 0); p.end(sender: 1)
        heard(2, 0, 0); p.end(sender: 2)
        _ = play(8)
        XCTAssertEqual(finished, [1, 2])
        XCTAssertEqual(p.totals.turnsStarted, 2)
        XCTAssertEqual(p.totals.turnsFinished, 2)
    }

    func testAResetTurnDoesNotCountAsFinished() {
        var finished = 0
        p.onTurnFinished = { _ in finished += 1 }
        heard(0)
        _ = play(4)
        p.reset()
        _ = play(2)
        XCTAssertEqual(finished, 0)
    }

    func testBusyWhileATurnIsPlayingOrWaiting() {
        XCTAssertFalse(p.busy)
        heard(0)
        XCTAssertTrue(p.busy)
        p.end(sender: 1)
        _ = play(4)
        XCTAssertTrue(p.busy)
        _ = play()
        XCTAssertFalse(p.busy)
    }

    func testTheLogLineMatchesTheR1s() {
        let r = TurnReport(sender: 3, spurt: 1, frames: 150, gaps: 0, stalls: 2, skipped: 0, underruns: 0)
        XCTAssertEqual(r.logLine, "Turn played: 150 Frames, 0 gaps, 2 stalls, 0 skipped, 0 underruns")
    }
}
