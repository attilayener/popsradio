import UIKit

/// The iPhone's own idle dimming and auto-lock, kept out of a Turn (#302), as the R1's IdleDim
/// keeps its screen bright while busy: while a Turn is on or the button is down, the screen
/// neither dims nor locks, and one that had dimmed brightens. A Private flip brightens it too
/// (docs/client-behaviour.md, "Private"); Transcripts paused doesn't.
///
/// Both work by the idle timer: turning it off brightens a dimmed screen, and turning it back on
/// starts its countdown again from now.
@MainActor
enum ScreenAwake {
    private static var busy = false

    /// On while `busy`: a Turn, or the button down.
    static func keepOn(_ busy: Bool) {
        guard busy != Self.busy else { return }
        Self.busy = busy
        UIApplication.shared.isIdleTimerDisabled = busy
    }

    /// Brightens a dimmed screen, and lets the idle timer start again, unless a Turn holds it on.
    static func brighten() {
        UIApplication.shared.isIdleTimerDisabled = true
        DispatchQueue.main.async {
            MainActor.assumeIsolated { UIApplication.shared.isIdleTimerDisabled = busy }
        }
    }
}
