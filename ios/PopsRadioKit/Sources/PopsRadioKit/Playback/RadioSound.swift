import Foundation

/// The five Radio sounds (#302; docs/client-behaviour.md, "States and sounds"), made in code
/// as 16 kHz mono 16-bit samples. A port of core/sounds.c, so the iPhone sounds like the ESP32
/// Radio: the same notes, lengths, 5 ms fades and 0.3 gain, worked in single precision as the C
/// does. Its tests check the values against core/sounds.h and a few samples against
/// `make -C core wavs`.
///
/// | Sound | When | Played by |
/// |---|---|---|
/// | chirp | `granted`; none if the button came up first, none under Push to Talk (#294) | `TalkController.onSound` |
/// | busy | `denied` | `TalkController.onSound` |
/// | noLink | button down with no connection | `TalkController.onSound` |
/// | kerchunk | before the first Frame of a heard Turn | `Playback`, in line with the speech |
/// | roger | after a heard Turn has played out; never for the Talker's own | `Playback`, in line with the speech |
public enum RadioSound: CaseIterable, Hashable, Sendable {
    case chirp, kerchunk, busy, noLink, roger

    public static let rate = 16_000
    /// The peak of every sound, as a part of full scale (PR_SOUND_GAIN).
    public static let gain: Float = 0.3
    /// The fade in and out on every tone, so nothing clicks.
    public static let fadeMs = 5
    /// The noise's band-pass Q.
    public static let noiseQ: Float = 1.5

    /// The name for the log, as core/tools/wavs.c names its files.
    public var name: String {
        switch self {
        case .chirp: return "chirp"
        case .kerchunk: return "kerchunk"
        case .busy: return "busy"
        case .noLink: return "no-link"
        case .roger: return "roger"
        }
    }

    /// The sound a Floor action plays, or nil. The Floor's own `roger` (at `end`) plays nothing
    /// here: the roger beep waits until the heard Turn has played out, which `Playback` knows.
    /// `underPushToTalk` skips the chirp, which Apple's Push to Talk plays its own of (#294, #310).
    public static func forFloor(_ action: Floor.Actions, underPushToTalk: Bool) -> RadioSound? {
        switch action {
        case .chirp: return underPushToTalk ? nil : .chirp
        case .busy: return .busy
        case .noLink: return .noLink
        default: return nil
        }
    }

    /// The whole sound. The same on every call.
    public var samples: [Int16] { Self.made[self]! }

    /// The sound in -1...1, for `Playback`.
    public var floats: [Float] { Self.madeFloats[self]! }

    private static let made: [RadioSound: [Int16]] = Dictionary(uniqueKeysWithValues: allCases.map { ($0, $0.make()) })
    private static let madeFloats: [RadioSound: [Float]] = made.mapValues { $0.map { Float($0) / 32768 } }

    // MARK: core/sounds.c

    private static func ms(_ ms: Int) -> Int { ms * rate / 1000 }

    private func make() -> [Int16] {
        let ms = Self.ms
        switch self {
        case .chirp:
            return Self.tone(ms(60), hz: 1000)
        case .kerchunk:
            return Self.noise(ms(40), hz: 1500, fadeAway: false)
        case .busy: // three tones, each starting 300 ms after the one before
            var out = [Int16](repeating: 0, count: ms(2 * 300 + 150))
            for i in 0..<3 { out.replaceSubrange(ms(i * 300)..<ms(i * 300 + 150), with: Self.tone(ms(150), hz: 425)) }
            return out
        case .noLink: // two square-wave buzzes, each starting 200 ms after the one before
            var out = [Int16](repeating: 0, count: ms(200 + 120))
            for i in 0..<2 { out.replaceSubrange(ms(i * 200)..<ms(i * 200 + 120), with: Self.tone(ms(120), hz: 200, square: true)) }
            return out
        case .roger: // a beep, then a squelch tail of noise fading to silence
            return Self.tone(ms(80), hz: 1200) + Self.noise(ms(150), hz: 2000, fadeAway: true)
        }
    }

    private static let twoPi: Float = 6.28318530717958647692

    /// Loudness of sample i of n, 0 to 1: a straight fade in, then flat with a straight fade
    /// out; the first and last samples are silent. With `fadeAway` it instead fades to silence
    /// over everything after the fade in.
    private static func envelope(_ i: Int, _ n: Int, fadeAway: Bool) -> Float {
        let ramp = Float(ms(fadeMs))
        let fadeIn = Float(i) / ramp
        let fadeOut = Float(n - 1 - i) / (fadeAway ? Float(n - 1) - ramp : ramp)
        return min(fadeIn, fadeOut, 1)
    }

    /// x is -1 to 1. Rounds towards zero, so a sample never passes `gain` of full scale.
    private static func sample(_ x: Float, _ i: Int, _ n: Int, fadeAway: Bool) -> Int16 {
        Int16((x * envelope(i, n, fadeAway: fadeAway) * gain * 32767).rounded(.towardZero))
    }

    private static func tone(_ n: Int, hz: Int, square: Bool = false) -> [Int16] {
        (0..<n).map { i in
            let phase = i * hz % rate // where in the cycle, in 1/rate of a turn
            let x: Float = square ? (phase < rate / 2 ? 1 : -1) : sinf(twoPi * Float(phase) / Float(rate))
            return sample(x, i, n, fadeAway: false)
        }
    }

    /// White noise from xorshift32, always from the same seed, through Web Audio's band-pass
    /// biquad at `hz` (peak gain 1), as core does.
    private static func noise(_ n: Int, hz: Int, fadeAway: Bool) -> [Int16] {
        let w = twoPi * Float(hz) / Float(rate)
        let alpha = sinf(w) / (2 * noiseQ)
        let b0 = alpha / (1 + alpha), a1 = -2 * cosf(w) / (1 + alpha), a2 = (1 - alpha) / (1 + alpha)
        var x1: Float = 0, x2: Float = 0, y1: Float = 0, y2: Float = 0
        var seed: UInt32 = 0x504f_5053
        return (0..<n).map { i in
            seed ^= seed << 13
            seed ^= seed >> 17
            seed ^= seed << 5
            let x = Float(seed) / 2_147_483_648 - 1
            // Written as core's one C expression, b0 * (x - x2) - a1 * y1 - a2 * y2.
            let y = b0 * (x - x2) - a1 * y1 - a2 * y2
            x2 = x1; x1 = x; y2 = y1; y1 = y
            return sample(min(max(y, -1), 1), i, n, fadeAway: fadeAway)
        }
    }
}
