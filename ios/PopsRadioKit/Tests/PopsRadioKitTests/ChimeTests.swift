import Foundation
import XCTest
@testable import PopsRadioKit

/// The two-note chime when the Channel's mode changes (#305; docs/client-behaviour.md
/// "Private"): the R1's `Sounds.chime` and talk.html's, falling for Private, rising for Transcribe.
final class ChimeTests: XCTestCase {
    /// Which of the two notes is stronger in `x`, by correlation.
    private func louder(_ x: ArraySlice<Float>) -> Double {
        func power(_ hz: Double) -> Double {
            var re = 0.0, im = 0.0
            for (i, v) in x.enumerated() {
                let a = 2 * Double.pi * hz * Double(i) / 16_000
                re += Double(v) * cos(a)
                im += Double(v) * sin(a)
            }
            return re * re + im * im
        }
        return power(Chime.highHz) > power(Chime.lowHz) ? Chime.highHz : Chime.lowHz
    }

    func testTwoNotesWithAGap() {
        let s = Chime.samples(private: true)
        XCTAssertEqual(s.count, 16 * (150 + 30 + 150), "150 ms, 30 ms, 150 ms at 16 kHz")
        XCTAssertTrue(s[2400..<2880].allSatisfy { $0 == 0 })
    }

    func testFallingForPrivateRisingForTranscribe() {
        let p = Chime.samples(private: true), t = Chime.samples(private: false)
        XCTAssertEqual(louder(p[0..<2400]), Chime.highHz)
        XCTAssertEqual(louder(p[2880...]), Chime.lowHz)
        XCTAssertEqual(louder(t[0..<2400]), Chime.lowHz)
        XCTAssertEqual(louder(t[2880...]), Chime.highHz)
    }

    func testQuietAndWithoutClicks() {
        let s = Chime.samples(private: false)
        let peak = s.map { abs($0) }.max()!
        XCTAssertLessThanOrEqual(peak, Float(0.3 * 12_000 / 32_768) + 0.001, "the R1's level: 0.3 of its peak")
        XCTAssertGreaterThan(peak, 0.05)
        XCTAssertEqual(s.first, 0, "faded in")
        XCTAssertLessThan(abs(s[2399]), 0.001, "faded out")
    }
}
