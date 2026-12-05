import Foundation
import XCTest
@testable import PopsRadioKit

/// A heard Turn's own sounds (#302; docs/client-behaviour.md, "States and sounds"): a short
/// kerchunk, then speech; the roger beep and squelch tail once it has played out. In line with
/// the speech, as the R1's PlaybackSink writes them.
final class PlaybackSoundsTests: XCTestCase {
    private let output = FakeAudioOutput()
    private var played: [RadioSound] = []
    private lazy var playback: Playback = {
        let p = Playback(output: output)
        p.onSound = { [unowned self] in played.append($0) }
        return p
    }()

    private let step = Playback.stepSamples

    private func frame(sender: UInt16 = 1, seq: UInt16, sample: Int16) -> Frame {
        var payload = Data()
        for _ in 0..<Playback.stepSamples {
            let u = UInt16(bitPattern: sample)
            payload.append(UInt8(u & 0xff))
            payload.append(UInt8(u >> 8))
        }
        return Frame(header: FrameHeader(codec: .pcm16, sender: sender, spurt: 0, seq: seq), payload: payload)
    }

    func testAHeardTurnIsAKerchunkThenItsSpeechThenTheRoger() throws {
        try playback.start()
        playback.heard(frame(seq: 0, sample: 8192))
        playback.heard(frame(seq: 1, sample: 4096))
        playback.heard(.end(who: 1, reason: .end))
        let kerchunk = RadioSound.kerchunk.floats, roger = RadioSound.roger.floats
        let heard = output.pull(steps: 3 + kerchunk.count / step + 2 + roger.count / step + 2, chunk: 341)

        XCTAssertEqual(Array(heard[0..<(3 * step)]), [Float](repeating: 0, count: 3 * step), "the 80 ms playout delay")
        var at = 3 * step
        XCTAssertEqual(Array(heard[at..<(at + kerchunk.count)]), kerchunk, "the kerchunk first")
        at += kerchunk.count
        XCTAssertEqual(Array(heard[at..<(at + step)]), [Float](repeating: 0.25, count: step), "then the speech, all of it")
        at += step
        XCTAssertEqual(Array(heard[at..<(at + step)]), [Float](repeating: 0.125, count: step))
        at += step
        // The step after the last Frame finds the Turn drained, and the roger starts there.
        XCTAssertEqual(Array(heard[at..<(at + roger.count)]), roger, "the roger once it has played out")
        at += roger.count
        XCTAssertTrue(heard[at...].allSatisfy { $0 == 0 })
        XCTAssertEqual(played, [.kerchunk, .roger])
    }

    func testNoRogerUntilTheTurnHasPlayedOut() throws {
        try playback.start()
        for seq: UInt16 in 0..<5 { playback.heard(frame(seq: seq, sample: 100)) }
        _ = output.pull(steps: 20)
        XCTAssertEqual(played, [.kerchunk], "no `end` yet: the Turn is only stalled")
        playback.heard(.end(who: 1, reason: .silence))
        _ = output.pull(steps: 2)
        XCTAssertEqual(played, [.kerchunk, .roger])
    }

    func testATurnCutOffByADropGetsNoRoger() throws {
        try playback.start()
        playback.heard(frame(seq: 0, sample: 100))
        _ = output.pull(steps: 6)
        playback.heard(.joined(Joined(v: 1, you: 2, members: [], talking: nil, isPrivate: false)))
        _ = output.pull(steps: 30)
        XCTAssertEqual(played, [.kerchunk])
    }

    func testEachOfTwoTurnsHasItsOwn() throws {
        try playback.start()
        playback.heard(frame(sender: 3, seq: 0, sample: 100))
        playback.heard(.end(who: 3, reason: .end))
        _ = output.pull(steps: 20)
        playback.heard(frame(sender: 4, seq: 0, sample: 100))
        playback.heard(.end(who: 4, reason: .end))
        _ = output.pull(steps: 20)
        XCTAssertEqual(played, [.kerchunk, .roger, .kerchunk, .roger])
    }

    func testOffTheyArentPlayed() throws {
        let p = Playback(output: output, turnSounds: false)
        p.onSound = { [unowned self] in played.append($0) }
        try p.start()
        p.heard(frame(seq: 0, sample: 8192))
        p.heard(.end(who: 1, reason: .end))
        let heard = output.pull(steps: 30)
        XCTAssertEqual(Array(heard[(3 * step)..<(4 * step)]), [Float](repeating: 0.25, count: step))
        XCTAssertTrue(heard[(4 * step)...].allSatisfy { $0 == 0 })
        XCTAssertEqual(played, [])
    }

    func testTheFloorsSoundsPlayAtOnceAndAreSaid() throws {
        try playback.start()
        playback.play(.chirp)
        XCTAssertEqual(output.pull(RadioSound.chirp.floats.count), RadioSound.chirp.floats)
        XCTAssertEqual(played, [.chirp])
    }

    func testTheSoundsAreSaidThroughTheGivenQueue() throws {
        var queued: [() -> Void] = []
        let p = Playback(output: output, deliver: { queued.append($0) })
        p.onSound = { [unowned self] in played.append($0) }
        try p.start()
        p.heard(frame(seq: 0, sample: 100))
        p.heard(.end(who: 1, reason: .end))
        _ = output.pull(steps: 20)
        XCTAssertEqual(played, [])
        queued.forEach { $0() }
        XCTAssertEqual(played, [.kerchunk, .roger])
    }
}
