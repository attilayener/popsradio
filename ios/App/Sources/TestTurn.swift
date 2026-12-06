import Foundation
import PopsRadioKit

/// A Turn the app takes by itself, for CI (#300): a debug build launched with
/// POPSRADIO_TEST_TURN=<seconds> holds the talk button that long, once, a second after it first
/// joins, with `ToneCapture` in place of the microphone, which CI's simulator doesn't have.
/// POPSRADIO_TEST_TURN_AFTER=<seconds> holds it that long after joining instead of 1 s, and
/// POPSRADIO_TEST_TAP_PRIVATE=<seconds> taps the Private chip once that long after joining (#305).
///
/// For the sounds and screen states (#302): POPSRADIO_TEST_PRESSES=<after>:<hold>,… presses
/// once for each pair, each that long after joining; POPSRADIO_TEST_PRESS_OFFLINE=<after> presses
/// for 1 s that long after the app starts, joined or not; POPSRADIO_TEST_STATE=<state> shows that
/// screen state ("listening:Nana" for LISTENING) in place of the real one, for its screenshot.
@MainActor
final class TestTurn {
    let seconds: Double?
    let after: Double
    let tapPrivate: Double?
    /// Each press: seconds after joining, and how long it's held.
    let presses: [(after: Double, hold: Double)]
    let offlinePress: Double?
    private var done = false
    private var offlineDone = false

    private init(seconds: Double?, after: Double, tapPrivate: Double?, presses: [(after: Double, hold: Double)],
                 offlinePress: Double?) {
        self.seconds = seconds
        self.after = after
        self.tapPrivate = tapPrivate
        self.presses = presses
        self.offlinePress = offlinePress
    }

    static func fromEnvironment() -> TestTurn? {
        #if DEBUG
        let env = ProcessInfo.processInfo.environment
        func seconds(_ name: String) -> Double? { env[name].flatMap(Double.init).flatMap { $0 > 0 ? $0 : nil } }
        let turn = seconds("POPSRADIO_TEST_TURN"), tap = seconds("POPSRADIO_TEST_TAP_PRIVATE")
        let presses: [(after: Double, hold: Double)] = (env["POPSRADIO_TEST_PRESSES"] ?? "")
            .split(separator: ",").compactMap { pair in
                let p = pair.split(separator: ":").compactMap { Double($0) }
                return p.count == 2 ? (after: p[0], hold: p[1]) : nil
            }
        let offline = seconds("POPSRADIO_TEST_PRESS_OFFLINE")
        if turn != nil || tap != nil || !presses.isEmpty || offline != nil {
            return TestTurn(seconds: turn, after: seconds("POPSRADIO_TEST_TURN_AFTER") ?? 1, tapPrivate: tap,
                            presses: presses, offlinePress: offline)
        }
        #endif
        return nil
    }

    /// The screen state to show in place of the real one, for a screenshot of each (#302).
    nonisolated static func stateFromEnvironment() -> RadioState? {
        #if DEBUG
        switch ProcessInfo.processInfo.environment["POPSRADIO_TEST_STATE"] {
        case "connecting": return .connecting
        case "ready": return .ready
        case "asking": return .asking
        case "talking": return .talking
        case "wait": return .wait
        case "not-connected": return .notConnected
        case "closed": return .closed
        case let s? where s.hasPrefix("listening:"): return .listening(talker: String(s.dropFirst("listening:".count)))
        default: return nil
        }
        #else
        return nil
        #endif
    }

    func begin(press: @escaping @MainActor () -> Void, release: @escaping @MainActor () -> Void,
               togglePrivate: @escaping @MainActor () -> Void) {
        guard !done else { return }
        done = true
        if let seconds {
            NSLog("PopsRadio: test Turn: holding the button for %.1f s, with a tone for the microphone", seconds)
            hold(after: after, for: seconds, press: press, release: release)
        }
        for p in presses {
            NSLog("PopsRadio: test: a press %.1f s after joining, held %.1f s", p.after, p.hold)
            hold(after: p.after, for: p.hold, press: press, release: release)
        }
        if let tapPrivate {
            DispatchQueue.main.asyncAfter(deadline: .now() + tapPrivate) {
                MainActor.assumeIsolated {
                    NSLog("PopsRadio: test: tapping the Private chip")
                    togglePrivate()
                }
            }
        }
    }

    /// The press from POPSRADIO_TEST_PRESS_OFFLINE, counted from the app's start.
    func beginOffline(press: @escaping @MainActor () -> Void, release: @escaping @MainActor () -> Void) {
        guard let offlinePress, !offlineDone else { return }
        offlineDone = true
        NSLog("PopsRadio: test: a press %.1f s after starting, joined or not", offlinePress)
        hold(after: offlinePress, for: 1, press: press, release: release)
    }

    private func hold(after: Double, for seconds: Double, press: @escaping @MainActor () -> Void,
                      release: @escaping @MainActor () -> Void) {
        DispatchQueue.main.asyncAfter(deadline: .now() + after) {
            MainActor.assumeIsolated { press() }
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + after + seconds) {
            MainActor.assumeIsolated { release() }
        }
    }
}
