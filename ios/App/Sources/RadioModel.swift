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
    /// The Talker's name while someone else's Turn is heard: LISTENING (#301).
    @Published private(set) var listeningTo: String?

    private var session: ChannelSession?
    private var inForeground = false
    private lazy var playback: Playback = makePlayback()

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
        playback.stop()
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
            s.onFrame = { [weak self] frame in MainActor.assumeIsolated { self?.playback.heard(frame) } }
            s.onMessage = { [weak self] message in MainActor.assumeIsolated { self?.heard(message) } }
            session = s
        }
        session?.start()
        do {
            try playback.start()
        } catch {
            AppLog.line("Audio: no output: \(error.localizedDescription)")
        }
        refresh()
    }

    private func heard(_ message: ServiceMessage) {
        // Coming on the Channel again: a Turn heard before the drop won't get its `end`.
        if case .joined = message { playback.reset() }
        playback.heard(message)
    }

    private func makePlayback() -> Playback {
        let p = Playback(output: SpeakerOutput(), deliver: { work in DispatchQueue.main.async(execute: work) })
        p.onChange = { [weak self] in MainActor.assumeIsolated { self?.refresh() } }
        p.onTurnStarted = { [weak self] sender in
            MainActor.assumeIsolated { AppLog.line("Turn playing: \(self?.name(of: sender) ?? "Someone")") }
        }
        p.onTurnFinished = { report in AppLog.line(report.logLine) }
        return p
    }

    /// The last name this Radio saw for `sender`, "Someone" only if it never saw one.
    private func name(of sender: UInt16) -> String {
        session?.name(of: sender) ?? "Someone"
    }

    private func refresh() {
        screen = session?.screen ?? .connecting
        members = session?.members ?? []
        listeningTo = screen == .ready ? playback.talker.map(name(of:)) : nil
    }
}
