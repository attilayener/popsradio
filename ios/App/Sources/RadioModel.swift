import Foundation
import PopsRadioKit

/// The app's one Channel session, on the main queue. Foreground-only for now (#293): the app
/// coming to the front joins, and leaving it takes the Radio off the Channel. Apple's Push to
/// Talk framework (#310) will drive the same `start()` and `stop()`.
@MainActor
final class RadioModel: ObservableObject {
    @Published private(set) var screen: ChannelSession.Screen = .connecting
    @Published private(set) var members: [Member] = []
    @Published private(set) var settings: RadioSettings

    private var session: ChannelSession?
    private var inForeground = false

    init() {
        settings = SettingsStore.load()
    }

    var channel: String { settings.channel }

    func enteredForeground() {
        inForeground = true
        begin()
    }

    func leftForeground() {
        inForeground = false
        session?.stop()
        refresh()
    }

    /// New settings: save them, leave the Channel, and join again with them.
    func update(_ new: RadioSettings) {
        SettingsStore.save(new)
        settings = new
        session?.stop()
        session = nil
        begin()
    }

    private func begin() {
        guard inForeground, settings.isComplete else { return refresh() }
        if session == nil {
            let s = ChannelSession(address: settings.address, connector: URLSessionWebSocketConnector(), clock: DispatchSessionClock())
            // The connector and clock deliver on the main queue.
            s.onChange = { [weak self] in MainActor.assumeIsolated { self?.refresh() } }
            session = s
        }
        session?.start()
        refresh()
    }

    private func refresh() {
        screen = session?.screen ?? .connecting
        members = session?.members ?? []
    }
}
