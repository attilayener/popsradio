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
    /// The Talker's name while someone else's Turn is heard: LISTENING (#301).
    @Published private(set) var listeningTo: String?

    private var session: ChannelSession?
    private var talkController: TalkController?
    private var inForeground = false
    private lazy var playback: Playback = makePlayback()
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
        playback.stop()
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
            let t = TalkController(capture: capture, sink: s, now: now, sendCodec: settings.sendCodec)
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
                    self?.playback.heard(message)
                    if case .joined = message {
                        self?.testTurn?.begin(press: { self?.press() }, release: { self?.release() })
                    }
                }
            }
            s.onFrame = { [weak self] frame in MainActor.assumeIsolated { self?.playback.heard(frame) } }
            session = s
            talkController = t
        }
        session?.start()
        do {
            try playback.start()
        } catch {
            AppLog.line("Audio: no output: \(error.localizedDescription)")
        }
        refresh()
    }

    private func makePlayback() -> Playback {
        let p = Playback(output: SpeakerOutput(), deliver: { work in DispatchQueue.main.async(execute: work) })
        p.onChange = { [weak self] in MainActor.assumeIsolated { self?.refresh() } }
        p.onTurnStarted = { [weak self] talker in
            MainActor.assumeIsolated { AppLog.line("Turn playing: \(self?.name(of: talker) ?? "Someone")") }
        }
        p.onTurnFinished = { report in AppLog.line(report.logLine) }
        return p
    }

    /// The last name this Radio saw for the Talker with this sender id, "Someone" only if it never saw one.
    private func name(of talker: UInt16) -> String {
        session?.name(of: talker) ?? "Someone"
    }

    private func refresh() {
        screen = session?.screen ?? .connecting
        members = session?.members ?? []
        talk = talkController?.screen
        listeningTo = screen == .ready ? playback.talker.map(name(of:)) : nil
    }
}
