import UIKit

/// Work that should finish even if the app leaves the front as it goes, such as sending a
/// Turn's words to `/transcribe` (#304): `beginBackgroundTask`, ended when the work is done or
/// when the system says time is up, whichever comes first.
@MainActor
enum BackgroundWork {
    /// Starts it, and gives what to call when the work is done.
    static func begin(_ name: String) -> () -> Void {
        let task = Held()
        task.id = UIApplication.shared.beginBackgroundTask(withName: name) {
            MainActor.assumeIsolated { task.end() }
        }
        return { MainActor.assumeIsolated { task.end() } }
    }

    private final class Held: @unchecked Sendable {
        var id = UIBackgroundTaskIdentifier.invalid

        @MainActor func end() {
            guard id != .invalid else { return }
            UIApplication.shared.endBackgroundTask(id)
            id = .invalid
        }
    }
}
