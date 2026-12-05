import Foundation
import PopsRadioKit

/// The app's one Channel session, on the main queue. Foreground-only for now (#293): the app
/// coming to the front joins, and leaving it takes the Radio off the Channel. Apple's Push to
/// Talk framework (#310) will drive the same `start()` and `stop()`, and `press()` and `release()`.
@MainActor
final class RadioModel: ObservableObject {
    @Published private(set) var screen: ChannelSession.Screen = .connecting
    @Published private(set) var members: [Member] = []
    @Published private(set) var settings: RadioSettings
    /// The Floor's screen over READY while talking (#300), or nil for the Channel's own.
    @Published private(set) var talk: TalkScreen?

    private var session: ChannelSession?
    private var talkController: TalkController?
    private var inForeground = false
    /// Debug builds in CI: hold the button once on the Channel, with a tone for the microphone.
    private let testTurn: TestTurn?

    init() {
        settings = SettingsStore.load()
        testTurn = TestTurn.fromEnvironment()
    }

    var channel: String { settings.channel }

    func enteredForeground() {
        inForeground = true
        do { try MicrophoneCapture.activateSession() } catch { NSLog("PopsRadio: no audio session: %@", "\(error)") }
        begin()
    }

    func leftForeground() {
        inForeground = false
        talkController?.release()
        session?.stop()
        refresh()
    }

    /// New settings: save them, leave the Channel, and join again with them.
    func update(_ new: RadioSettings) {
        SettingsStore.save(new)
        settings = new
        talkController?.release()
        session?.stop()
        session = nil
        talkController = nil
        begin()
    }

    /// The talk button went down.
    func press() {
        if testTurn == nil { MicrophoneCapture.askForPermission() }
        talkController?.press()
    }

    /// The talk button came up.
    func release() {
        talkController?.release()
    }

    private func begin() {
        guard inForeground, settings.isComplete else { return refresh() }
        if session == nil {
            let s = ChannelSession(address: settings.address, connector: URLSessionWebSocketConnector(), clock: DispatchSessionClock())
            let now = { ProcessInfo.processInfo.systemUptime }
            let capture: AudioCapture = testTurn == nil
                ? MicrophoneCapture()
                : ToneCapture(clock: DispatchSessionClock(), now: now) // the simulator has no microphone
            let t = TalkController(capture: capture, sink: s, now: now)
            t.onLog = { NSLog("PopsRadio: %@", $0) }
            // The connector, the clocks and the capture all deliver on the main queue.
            t.onChange = { [weak self] in MainActor.assumeIsolated { self?.refresh() } }
            s.onChange = { [weak self, weak s, weak t] in
                MainActor.assumeIsolated {
                    if let s { t?.linkChanged(up: s.state == .onChannel) }
                    self?.refresh()
                }
            }
            s.onMessage = { [weak self, weak t] message in
                MainActor.assumeIsolated {
                    t?.heard(message)
                    if case .joined = message {
                        self?.testTurn?.begin(press: { self?.press() }, release: { self?.release() })
                    }
                }
            }
            session = s
            talkController = t
        }
        session?.start()
        refresh()
    }

    private func refresh() {
        screen = session?.screen ?? .connecting
        members = session?.members ?? []
        talk = talkController?.screen
    }
}
