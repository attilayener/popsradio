import Foundation

/// The short two-note chime every Radio plays when the Channel's mode changes (#305;
/// docs/client-behaviour.md "Private"): falling for Private, rising for Transcribe. The same
/// notes as the R1's `Sounds.chime` and talk.html's, quiet, since it isn't anyone's Turn.
public enum Chime {
    public static let highHz = 660.0
    public static let lowHz = 440.0
    static let noteMs = 150
    static let gapMs = 30
    /// The peak, as the R1's: 0.3 of its 12000 out of 32768.
    static let level = 0.3 * 12_000 / 32_768
    static let fadeMs = 10.0
    static let rate = 16_000.0

    /// The chime at 16 kHz in -1...1, for `Playback.play`. `private` is the new mode.
    public static func samples(private: Bool) -> [Float] {
        let (first, second) = `private` ? (highHz, lowHz) : (lowHz, highHz)
        return note(first) + [Float](repeating: 0, count: count(gapMs)) + note(second)
    }

    private static func count(_ ms: Int) -> Int { Int(rate) * ms / 1000 }

    /// One note, dying away, with raised-cosine fades so nothing clicks.
    private static func note(_ hz: Double) -> [Float] {
        let n = count(noteMs)
        let fade = Int(rate * fadeMs / 1000)
        return (0..<n).map { i in
            let t = Double(i) / rate
            let edge = min(i, n - 1 - i)
            let gain = edge >= fade ? 1 : 0.5 - 0.5 * cos(Double.pi * Double(edge) / Double(fade))
            return Float(level * sin(2 * .pi * hz * t) * exp(-t / 0.08) * gain)
        }
    }
}
