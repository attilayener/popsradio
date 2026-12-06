import Foundation
import XCTest
@testable import PopsRadioKit

/// An audio output the test pulls by hand, as the audio thread would, in any buffer size.
final class FakeAudioOutput: AudioOutput {
    private(set) var running = false
    private var render: ((UnsafeMutableBufferPointer<Float>) -> Void)?
    var failToStart = false

    func start(render: @escaping (UnsafeMutableBufferPointer<Float>) -> Void) throws {
        if failToStart { throw NSError(domain: "fake", code: 1) }
        running = true
        self.render = render
    }

    func stop() {
        running = false
        render = nil
    }

    /// What the output plays next, `count` samples of it.
    func pull(_ count: Int) -> [Float] {
        var out = [Float](repeating: .nan, count: count)
        out.withUnsafeMutableBufferPointer { render?($0) }
        return out
    }

    /// `steps` 20 ms steps, pulled in buffers of `chunk` samples.
    func pull(steps: Int, chunk: Int = Playback.stepSamples) -> [Float] {
        var out: [Float] = []
        let total = steps * Playback.stepSamples
        while out.count < total { out += pull(min(chunk, total - out.count)) }
        return out
    }
}

final class PlaybackTests: XCTestCase {
    private let output = FakeAudioOutput()
    // The kerchunk and roger beep are PlaybackSoundsTests'; these count the steps of the speech alone.
    private lazy var playback = Playback(output: output, turnSounds: false)

    /// A Frame whose every sample is `sample`, sent as 16-bit little-endian PCM.
    private func frame(sender: UInt16 = 1, spurt: UInt16 = 0, seq: UInt16, sample: Int16) -> Frame {
        var payload = Data()
        for _ in 0..<Playback.stepSamples {
            let u = UInt16(bitPattern: sample)
            payload.append(UInt8(u & 0xff))
            payload.append(UInt8(u >> 8))
        }
        return Frame(header: FrameHeader(codec: .pcm16, sender: sender, spurt: spurt, seq: seq), payload: payload)
    }

    private func steps(_ samples: [Float]) -> [Float] {
        stride(from: 0, to: samples.count, by: Playback.stepSamples).map { i in
            let step = samples[i..<(i + Playback.stepSamples)]
            XCTAssertTrue(step.allSatisfy { $0 == step.first }, "a step mixes samples")
            return step.first!
        }
    }

    func testStartsAndStopsTheOutput() throws {
        try playback.start()
        XCTAssertTrue(output.running)
        playback.stop()
        XCTAssertFalse(output.running)
    }

    func testAFailingOutputSaysSo() {
        output.failToStart = true
        XCTAssertThrowsError(try playback.start())
    }

    func testIdleIsSilence() throws {
        try playback.start()
        XCTAssertEqual(output.pull(1000), [Float](repeating: 0, count: 1000))
    }

    func testASoundPlaysAtOnceThenSilence() throws {
        try playback.start()
        playback.play([0.25, -0.25, 0.5])
        XCTAssertEqual(output.pull(5), [0.25, -0.25, 0.5, 0, 0])
    }

    func testASoundIsMixedOverATurnAcrossBuffers() throws {
        try playback.start()
        playback.heard(frame(seq: 0, sample: 8192)) // 0.25
        _ = output.pull(steps: 3) // the 80 ms playout delay
        playback.play([Float](repeating: 0.5, count: Playback.stepSamples + 10))
        let heard = output.pull(steps: 2, chunk: 100)
        XCTAssertEqual(Array(heard[0..<Playback.stepSamples]), [Float](repeating: 0.75, count: Playback.stepSamples))
        XCTAssertEqual(Array(heard[Playback.stepSamples..<(Playback.stepSamples + 10)]), [Float](repeating: 0.5, count: 10))
        XCTAssertEqual(heard.last, 0)
    }

    func testANewSoundReplacesOneStillPlaying() throws {
        try playback.start()
        playback.play([0.1, 0.1, 0.1])
        _ = output.pull(1)
        playback.play([0.2])
        XCTAssertEqual(output.pull(3), [0.2, 0, 0])
    }

    func testStoppingForgetsTheSound() throws {
        try playback.start()
        playback.play([0.1, 0.1])
        playback.stop()
        try playback.start()
        XCTAssertEqual(output.pull(2), [0, 0])
    }

    func testAFramePlaysAsFloatsAfter80ms() throws {
        try playback.start()
        playback.heard(frame(seq: 0, sample: 0x0102))
        playback.heard(frame(seq: 1, sample: -16384))
        XCTAssertEqual(steps(output.pull(steps: 6)), [0, 0, 0, Float(0x0102) / 32768, -0.5, 0])
    }

    func testBuffersOfAnySizeGetTheStepsInOrder() throws {
        try playback.start()
        for seq: UInt16 in 0..<10 { playback.heard(frame(seq: seq, sample: Int16(seq + 1) * 100)) }
        playback.heard(.end(who: 1, reason: .end))
        let heard = steps(output.pull(steps: 15, chunk: 341)) // 1024 at 48 kHz is about 341 at 16 kHz
        XCTAssertEqual(heard, [0, 0, 0] + (1...10).map { Float($0 * 100) / 32768 } + [0, 0])
    }

    func testEndOfTheTurnReportsHowItPlayed() throws {
        var reports: [TurnReport] = []
        var started: [UInt16] = []
        playback.onTurnStarted = { started.append($0) }
        playback.onTurnFinished = { reports.append($0) }
        try playback.start()
        playback.heard(frame(sender: 4, seq: 0, sample: 1))
        playback.heard(frame(sender: 4, seq: 2, sample: 1))
        playback.heard(.end(who: 4, reason: .end))
        _ = output.pull(steps: 8)
        XCTAssertEqual(started, [4])
        XCTAssertEqual(reports, [TurnReport(sender: 4, spurt: 0, frames: 2, gaps: 1, stalls: 0, skipped: 0, underruns: 0)])
    }

    func testACodec1TurnPlaysWithItsMissingFramesConcealed() throws {
        // As `opus-talker.mjs --drop 10,11` sends it (#303).
        var reports: [TurnReport] = []
        playback.onTurnFinished = { reports.append($0) }
        try playback.start()
        let packets = Codec1Tests.packets(Codec1Tests.tone(seconds: 0.4), try Codec1Encoder())
        for (seq, p) in packets.enumerated() where seq != 10 && seq != 11 {
            playback.heard(Frame(header: FrameHeader(codec: .opus, sender: 4, spurt: 0, seq: UInt16(seq)), payload: p))
        }
        XCTAssertEqual(playback.talker, 4)
        playback.heard(.end(who: 4, reason: .end))
        let played = output.pull(steps: 30)
        XCTAssertEqual(reports, [TurnReport(sender: 4, spurt: 0, frames: 20, gaps: 0, stalls: 0, skipped: 0,
                                            codec: .opus, concealed: 2)])
        XCTAssertEqual(reports.first?.logLine,
                       "Turn played: 20 Frames, 0 gaps, 0 stalls, 0 skipped, 0 underruns, codec 1, 2 concealed")
        let tone = played[(14 * Playback.stepSamples)..<(23 * Playback.stepSamples)]
        XCTAssertEqual(Codec1Tests.pitch(tone.map { Int16($0 * 32767) }[...]), 440, accuracy: 10, "the tone, decoded")
    }

    func testAReusedSenderIdsNewTurnPlaysAfterTalking() throws {
        // A Member leaves and another joins with the same id: its first Turn is spurt 0 again.
        var reports: [TurnReport] = []
        playback.onTurnFinished = { reports.append($0) }
        try playback.start()
        playback.heard(frame(sender: 3, seq: 0, sample: 1))
        playback.heard(.end(who: 3, reason: .end))
        _ = output.pull(steps: 6)
        playback.heard(.talking(who: 3))
        playback.heard(frame(sender: 3, seq: 0, sample: 2))
        XCTAssertEqual(playback.talker, 3)
        playback.heard(.end(who: 3, reason: .end))
        _ = output.pull(steps: 6)
        XCTAssertEqual(reports.map(\.frames), [1, 1])
    }

    func testACodec0TurnsLineIsTheR1s() {
        XCTAssertEqual(TurnReport(sender: 1, spurt: 0, frames: 150, gaps: 0, stalls: 0, skipped: 0).logLine,
                       "Turn played: 150 Frames, 0 gaps, 0 stalls, 0 skipped, 0 underruns")
    }

    func testABusyPlayoutIsAnUnderrunOfSilenceNotAWait() throws {
        var reports: [TurnReport] = []
        playback.onTurnFinished = { reports.append($0) }
        try playback.start()
        playback.heard(frame(seq: 0, sample: 1000))
        playback.heard(frame(seq: 1, sample: 2000))
        playback.heard(.end(who: 1, reason: .end))
        XCTAssertEqual(steps(output.pull(steps: 4)), [0, 0, 0, Float(1000) / 32768])
        let during = playback.whileLocked { output.pull(steps: 1) }
        XCTAssertEqual(during, [Float](repeating: 0, count: Playback.stepSamples))
        XCTAssertEqual(steps(output.pull(steps: 2)), [Float(2000) / 32768, 0]) // seq 1 waited, not skipped
        XCTAssertEqual(reports.map(\.underruns), [1])
        XCTAssertEqual(playback.underruns, 1)
    }

    func testEventsAreDeliveredThroughTheGivenQueue() throws {
        var queued: [() -> Void] = []
        let p = Playback(output: output, deliver: { queued.append($0) }, turnSounds: false)
        var finished = 0
        p.onTurnFinished = { _ in finished += 1 }
        try p.start()
        p.heard(frame(seq: 0, sample: 1))
        p.heard(.end(who: 1, reason: .end))
        _ = output.pull(steps: 5)
        XCTAssertEqual(finished, 0)
        queued.forEach { $0() }
        XCTAssertEqual(finished, 1)
    }

    func testTheFirstFrameOfATurnShowsWhoIsTalkingUntilTheirEnd() {
        var changes = 0
        playback.onChange = { changes += 1 }
        XCTAssertNil(playback.talker)
        playback.heard(frame(sender: 3, seq: 0, sample: 1))
        playback.heard(frame(sender: 3, seq: 1, sample: 1))
        XCTAssertEqual(playback.talker, 3)
        XCTAssertEqual(changes, 1)
        playback.heard(.end(who: 2, reason: .end)) // someone else's
        XCTAssertEqual(playback.talker, 3)
        playback.heard(.end(who: 3, reason: .silence))
        XCTAssertNil(playback.talker)
        XCTAssertEqual(changes, 2)
    }

    func testAFramePlayoutDropsShowsNoTalker() throws {
        try playback.start()
        var unknown = frame(sender: 3, seq: 0, sample: 1)
        unknown.header.codec = Codec(rawValue: 9)
        playback.heard(unknown)
        XCTAssertNil(playback.talker)
        playback.heard(frame(sender: 3, seq: 0, sample: 1))
        playback.heard(.end(who: 3, reason: .end))
        _ = output.pull(steps: 6) // played out
        playback.heard(frame(sender: 3, seq: 1, sample: 1)) // after its Turn has finished
        XCTAssertNil(playback.talker)
    }

    func testComingOnTheChannelAgainForgetsTheTurnAndTheTalker() throws {
        try playback.start()
        playback.heard(frame(sender: 3, seq: 0, sample: 1000))
        playback.heard(.joined(Joined(v: 1, you: 2, members: [], talking: nil, isPrivate: false)))
        XCTAssertNil(playback.talker)
        XCTAssertTrue(output.pull(steps: 6).allSatisfy { $0 == 0 }, "the Turn from before the drop played")
    }

    func testANewTalkersFirstFrameShowsThem() {
        playback.heard(frame(sender: 3, seq: 0, sample: 1))
        playback.heard(frame(sender: 5, seq: 0, sample: 1))
        XCTAssertEqual(playback.talker, 5)
    }

    func testStopForgetsTheTurnAndTheTalker() throws {
        try playback.start()
        playback.heard(frame(seq: 0, sample: 1000))
        playback.stop()
        XCTAssertNil(playback.talker)
        try playback.start()
        XCTAssertEqual(output.pull(steps: 6), [Float](repeating: 0, count: 6 * Playback.stepSamples))
    }
}
