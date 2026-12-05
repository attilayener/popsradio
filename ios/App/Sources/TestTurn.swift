import Foundation

/// A Turn the app takes by itself, for CI (#300): a debug build launched with
/// POPSRADIO_TEST_TURN=<seconds> holds the talk button that long, once, a second after it first
/// joins, with `ToneCapture` in place of the microphone, which CI's simulator doesn't have.
@MainActor
final class TestTurn {
    let seconds: Double
    private var done = false

    private init(seconds: Double) { self.seconds = seconds }

    static func fromEnvironment() -> TestTurn? {
        #if DEBUG
        if let v = ProcessInfo.processInfo.environment["POPSRADIO_TEST_TURN"], let s = Double(v), s > 0 {
            return TestTurn(seconds: s)
        }
        #endif
        return nil
    }

    func begin(press: @escaping @MainActor () -> Void, release: @escaping @MainActor () -> Void) {
        guard !done else { return }
        done = true
        NSLog("PopsRadio: test Turn: holding the button for %.1f s, with a tone for the microphone", seconds)
        DispatchQueue.main.asyncAfter(deadline: .now() + 1) {
            MainActor.assumeIsolated { press() }
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + 1 + seconds) {
            MainActor.assumeIsolated { release() }
        }
    }
}
