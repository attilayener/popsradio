import Foundation

/// A Turn the app takes by itself, for CI (#300): a debug build launched with
/// POPSRADIO_TEST_TURN=<seconds> holds the talk button that long, once, a second after it first
/// joins, with `ToneCapture` in place of the microphone, which CI's simulator doesn't have.
/// POPSRADIO_TEST_TURN_AFTER=<seconds> holds it that long after joining instead of 1 s, and
/// POPSRADIO_TEST_TAP_PRIVATE=<seconds> taps the Private chip once that long after joining (#305).
@MainActor
final class TestTurn {
    let seconds: Double?
    let after: Double
    let tapPrivate: Double?
    private var done = false

    private init(seconds: Double?, after: Double, tapPrivate: Double?) {
        self.seconds = seconds
        self.after = after
        self.tapPrivate = tapPrivate
    }

    static func fromEnvironment() -> TestTurn? {
        #if DEBUG
        let env = ProcessInfo.processInfo.environment
        func seconds(_ name: String) -> Double? { env[name].flatMap(Double.init).flatMap { $0 > 0 ? $0 : nil } }
        let turn = seconds("POPSRADIO_TEST_TURN"), tap = seconds("POPSRADIO_TEST_TAP_PRIVATE")
        if turn != nil || tap != nil {
            return TestTurn(seconds: turn, after: seconds("POPSRADIO_TEST_TURN_AFTER") ?? 1, tapPrivate: tap)
        }
        #endif
        return nil
    }

    func begin(press: @escaping @MainActor () -> Void, release: @escaping @MainActor () -> Void,
               togglePrivate: @escaping @MainActor () -> Void) {
        guard !done else { return }
        done = true
        if let seconds {
            NSLog("PopsRadio: test Turn: holding the button for %.1f s, with a tone for the microphone", seconds)
            DispatchQueue.main.asyncAfter(deadline: .now() + after) {
                MainActor.assumeIsolated { press() }
            }
            DispatchQueue.main.asyncAfter(deadline: .now() + after + seconds) {
                MainActor.assumeIsolated { release() }
            }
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
}
