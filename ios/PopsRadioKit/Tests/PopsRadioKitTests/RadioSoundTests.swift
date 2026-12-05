import Foundation
import XCTest
@testable import PopsRadioKit

/// The five Radio sounds (#302), checked against core/: its constants, read from core/sounds.h,
/// and a few of its samples, as `make -C core wavs` writes them (core/out/*.wav).
final class RadioSoundTests: XCTestCase {
    /// core/sounds.h's `#define PR_… value` lines, by name.
    private func coreDefines() throws -> [String: Double] {
        let header = try RepoSources.text("core/sounds.h")
        var out: [String: Double] = [:]
        for m in RepoSources.matches(#"^#define (PR_[A-Z_]+) ([0-9.]+)f?\b"#, in: header) {
            out[m[0]] = Double(m[1])
        }
        return out
    }

    func testTheValuesAreCoresValues() throws {
        let c = try coreDefines()
        XCTAssertEqual(c["PR_SOUND_RATE"], Double(RadioSound.rate))
        XCTAssertEqual(c["PR_SOUND_GAIN"].map(Float.init), RadioSound.gain)
        XCTAssertEqual(c["PR_SOUND_FADE_MS"], Double(RadioSound.fadeMs))
        XCTAssertEqual(c["PR_SOUND_NOISE_Q"].map(Float.init), RadioSound.noiseQ)
        XCTAssertEqual(c["PR_CHIRP_HZ"], 1000)
        XCTAssertEqual(c["PR_CHIRP_MS"], 60)
        XCTAssertEqual(c["PR_KERCHUNK_HZ"], 1500)
        XCTAssertEqual(c["PR_KERCHUNK_MS"], 40)
        XCTAssertEqual(c["PR_BUSY_HZ"], 425)
        XCTAssertEqual(c["PR_BUSY_MS"], 150)
        XCTAssertEqual(c["PR_BUSY_EVERY_MS"], 300)
        XCTAssertEqual(c["PR_BUSY_TONES"], 3)
        XCTAssertEqual(c["PR_NO_LINK_HZ"], 200)
        XCTAssertEqual(c["PR_NO_LINK_MS"], 120)
        XCTAssertEqual(c["PR_NO_LINK_EVERY_MS"], 200)
        XCTAssertEqual(c["PR_NO_LINK_BUZZES"], 2)
        XCTAssertEqual(c["PR_ROGER_HZ"], 1200)
        XCTAssertEqual(c["PR_ROGER_MS"], 80)
        XCTAssertEqual(c["PR_ROGER_TAIL_HZ"], 2000)
        XCTAssertEqual(c["PR_ROGER_TAIL_MS"], 150)
    }

    /// core/test_sounds.c's lengths.
    func testEachSoundsLength() {
        XCTAssertEqual(RadioSound.chirp.samples.count, 960)     // 60 ms
        XCTAssertEqual(RadioSound.kerchunk.samples.count, 640)  // 40 ms
        XCTAssertEqual(RadioSound.busy.samples.count, 12_000)   // 2 x 300 ms + 150 ms
        XCTAssertEqual(RadioSound.noLink.samples.count, 5_120)  // 200 ms + 120 ms
        XCTAssertEqual(RadioSound.roger.samples.count, 3_680)   // 80 ms + 150 ms
    }

    /// Samples from `make -C core wavs` on Linux (gcc, x86-64), by index. The Swift port does the
    /// same single-precision sums; a libm or a fused multiply-add may move one by a step or two.
    static let coreSamples: [RadioSound: [(Int, Int16)]] = [
        .chirp: [(0, 0), (1, 47), (37, 4200), (80, 0), (321, 3761), (480, 0), (879, -3761), (958, -86), (959, 0)],
        .kerchunk: [(0, 0), (1, 33), (37, -1713), (80, 4113), (160, -2254), (320, -4627), (321, -5264), (559, 568), (639, 0)],
        .busy: [(0, 0), (1, 20), (37, -490), (80, 6950), (160, 9830), (321, -1633), (4840, 1880), (5000, 9081),
                (6000, -6950), (9700, -8173), (11919, -5699), (11998, -116), (11999, 0)],
        .noLink: [(0, 0), (1, 122), (37, 4546), (80, 9830), (321, 9830), (2560, 0), (5039, -9830), (5118, -122), (5119, 0)],
        .roger: [(0, 0), (1, 55), (37, -4490), (321, 4462), (1280, 0), (1300, -177), (1500, 2843), (1840, 1035),
                 (2000, 631), (3000, -304), (3599, -39), (3679, 0)],
    ]

    func testAFewSamplesMatchCores() {
        for (sound, expected) in Self.coreSamples {
            let s = sound.samples
            for (i, want) in expected {
                XCTAssertLessThanOrEqual(abs(Int(s[i]) - Int(want)), 2, "\(sound) sample \(i): \(s[i]), core has \(want)")
            }
        }
    }

    func testSilentEndsAndThePeak() {
        let peak = Int(RadioSound.gain * 32767)
        for sound in RadioSound.allCases {
            let s = sound.samples
            XCTAssertEqual(s.first, 0, "\(sound) starts silent")
            XCTAssertEqual(s.last, 0, "\(sound) ends silent")
            let loudest = s.map { abs(Int($0)) }.max()!
            XCTAssertLessThanOrEqual(loudest, peak, "\(sound)")
            XCTAssertGreaterThan(loudest, peak / 10, "\(sound) is a sound")
        }
    }

    /// A tone of `hz` crosses zero twice a cycle; two either way for the ends, as core's test.
    private func assertPitch(_ s: [Int16], from: Int, hz: Int, ms: Int, file: StaticString = #filePath, line: UInt = #line) {
        var count = 0, last = 0
        for i in from..<(from + ms * 16) {
            let sign = s[i] > 0 ? 1 : s[i] < 0 ? -1 : 0
            if sign != 0 && last != 0 && sign != last { count += 1 }
            if sign != 0 { last = sign }
        }
        XCTAssertLessThanOrEqual(abs(count - 2 * hz * ms / 1000), 2, "\(hz) Hz", file: file, line: line)
    }

    func testEachTonesPitchAndTheGaps() {
        assertPitch(RadioSound.chirp.samples, from: 0, hz: 1000, ms: 60)
        let busy = RadioSound.busy.samples
        for i in 0..<3 { assertPitch(busy, from: 4800 * i, hz: 425, ms: 150) }
        XCTAssertTrue(busy[2400..<4800].allSatisfy { $0 == 0 }, "300 ms apart, silent between")
        let buzz = RadioSound.noLink.samples
        for i in 0..<2 { assertPitch(buzz, from: 3200 * i, hz: 200, ms: 120) }
        XCTAssertTrue(buzz[1920..<3200].allSatisfy { $0 == 0 })
        assertPitch(RadioSound.roger.samples, from: 0, hz: 1200, ms: 80)
    }

    func testTheSameEveryTime() {
        for sound in RadioSound.allCases { XCTAssertEqual(sound.samples, sound.samples) }
    }

    func testFloatsForPlaybackAreTheSamplesScaled() {
        let s = RadioSound.chirp
        XCTAssertEqual(s.floats.count, s.samples.count)
        XCTAssertEqual(s.floats[37], Float(s.samples[37]) / 32768)
    }

    func testTheLogNames() {
        XCTAssertEqual(RadioSound.allCases.map(\.name), ["chirp", "kerchunk", "busy", "no-link", "roger"])
    }

    // MARK: when each plays (docs/client-behaviour.md, "States and sounds")

    func testTheFloorsSounds() {
        XCTAssertEqual(RadioSound.forFloor(.chirp, underPushToTalk: false), .chirp)
        XCTAssertEqual(RadioSound.forFloor(.busy, underPushToTalk: false), .busy)
        XCTAssertEqual(RadioSound.forFloor(.noLink, underPushToTalk: false), .noLink)
        // The roger beep waits for the heard Turn to play out: Playback plays it, not the Floor.
        XCTAssertNil(RadioSound.forFloor(.roger, underPushToTalk: false))
        for other: Floor.Actions in [.sendFloor, .startCapture, .stopCapture, .flushPreRoll, .discardPreRoll, .sendEnd] {
            XCTAssertNil(RadioSound.forFloor(other, underPushToTalk: false))
        }
    }

    /// #294: under Apple's Push to Talk, which plays its own, skip our chirp; keep the rest.
    func testUnderPushToTalkOnlyTheChirpIsSkipped() {
        XCTAssertNil(RadioSound.forFloor(.chirp, underPushToTalk: true))
        XCTAssertEqual(RadioSound.forFloor(.busy, underPushToTalk: true), .busy)
        XCTAssertEqual(RadioSound.forFloor(.noLink, underPushToTalk: true), .noLink)
    }

    /// A WAV of the five sounds as Playback mixes them out to the loudspeaker, 300 ms apart, then a
    /// heard Turn's kerchunk and roger, for
    /// the PR: set POPSRADIO_SOUNDS_WAV to where it goes. Nothing is played aloud.
    func testWritesTheFiveSoundsAsPlayedWhenAsked() throws {
        guard let path = ProcessInfo.processInfo.environment["POPSRADIO_SOUNDS_WAV"] else {
            throw XCTSkip("POPSRADIO_SOUNDS_WAV isn't set")
        }
        let output = FakeAudioOutput()
        let playback = Playback(output: output)
        try playback.start()
        var pcm: [Int16] = []
        for sound in RadioSound.allCases {
            playback.play(sound)
            let played = output.pull(sound.samples.count + 4_800)
            pcm += played.map { Int16(max(-32768, min(32767, ($0 * 32768).rounded()))) }
            XCTAssertEqual(Array(pcm[(pcm.count - played.count)...].prefix(sound.samples.count)), sound.samples, "\(sound)")
        }
        // Then a heard Turn of 200 ms of silence, so the kerchunk and roger come the way the app
        // plays them for a Turn: in line with its speech.
        for seq: UInt16 in 0..<10 {
            playback.heard(Frame(header: FrameHeader(codec: .pcm16, sender: 3, spurt: 0, seq: seq),
                                 payload: Data(count: FrameHeader.pcm16PayloadBytes)))
        }
        playback.heard(.end(who: 3, reason: .end))
        let turn = output.pull(steps: 4 + 2 + 10 + 12 + 15)
        pcm += turn.map { Int16(max(-32768, min(32767, ($0 * 32768).rounded()))) }
        try OwnTurn(who: 0, spurt: 0, samples: pcm).wav.write(to: URL(fileURLWithPath: path))
        print("SOUNDS-WAV \(path): \(pcm.count) samples, \(RadioSound.allCases.map(\.name).joined(separator: ", "))")
    }
}
