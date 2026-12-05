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
    /// The Channel's Transcripts, newest first (#304).
    @Published private(set) var transcripts: [TranscriptRow] = []
    /// "Transcripts paused until 13:00" where the newest Transcript sits, or nil.
    @Published private(set) var pausedLine: String?
    /// The Channel is Private (#305): the chip is filled.
    @Published private(set) var isPrivate = false
    /// The chip's words: "Private: on" or "Private: off".
    @Published private(set) var privateChip = ""
    /// "Bob turned Private on" for 5 s after a flip, or nil.
    @Published private(set) var privateLine: String?

    private var session: ChannelSession?
    private var talkController: TalkController?
    private var inForeground = false
    private lazy var playback: Playback = makePlayback()
    private lazy var transcriptsController: TranscriptsController = makeTranscripts()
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
        if new.channel != settings.channel || new.service != settings.service { transcriptsController.changedChannel() }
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

    /// The Private chip was tapped: ask for the other mode, with no confirm. The chip changes
    /// when the service's `private` comes back.
    func togglePrivate() {
        guard let session, session.state == .onChannel else { return }
        _ = session.send(transcriptsController.mode.tap)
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
            // TEMPORARY(hack day): by Channel name with the shared test token; by reference, signed, with #308.
            transcriptsController.service = TranscriptsService(service: settings.address.base, channel: .name(settings.channel),
                                               token: settings.token, http: URLSessionServiceHTTP())
            t.onTurnStarted = { [weak self] in MainActor.assumeIsolated { self?.transcriptsController.turnStarted() } }
            t.onTurn = { [weak self] turn in MainActor.assumeIsolated { _ = self?.transcriptsController.turnEnded(turn) } }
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
                    self?.transcriptsController.heard(message)
                    self?.channelModeHeard(message)
                    if case .joined = message {
                        self?.testTurn?.begin(press: { self?.press() }, release: { self?.release() },
                                              togglePrivate: { self?.togglePrivate() })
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

    /// The list has been scrolled to its end: fetch the Transcripts before the oldest.
    func loadOlderTranscripts() {
        transcriptsController.loadOlder()
    }

    /// On joining, say the mode for the log; on a flip, chime and show who for 5 s.
    private func channelModeHeard(_ message: ServiceMessage) {
        switch message {
        case .joined(let j):
            AppLog.line("Private: \(j.isPrivate ? "on" : "off") on joining")
        case .privateMode(let on, _, _):
            playback.play(Chime.samples(private: on))
            if let line = transcriptsController.privateLine() { AppLog.line(line) }
            DispatchQueue.main.asyncAfter(deadline: .now() + ChannelMode.lineSeconds + 0.05) { [weak self] in
                MainActor.assumeIsolated { self?.refresh() }
            }
        default:
            return
        }
        refresh()
    }

    private func makeTranscripts() -> TranscriptsController {
        // Sending a Turn's words finishes even if the app leaves the front as it goes.
        let c = TranscriptsController(keepAlive: { BackgroundWork.begin($0) })
        c.onLog = { AppLog.line($0) }
        c.onChange = { [weak self] in self?.refresh() }
        return c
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
        transcripts = transcriptsController.list.map { t in
            TranscriptRow(id: t.at.map { "\($0)" } ?? "\(t.who)-\(t.spurt)", name: t.name ?? name(of: t.who),
                          time: transcriptsController.said(t), text: t.text.isEmpty ? "(nothing heard)" : t.text)
        }
        let line = transcriptsController.pausedLine()
        if line != pausedLine, let line { AppLog.line(line) }
        pausedLine = line
        isPrivate = transcriptsController.isPrivate
        privateChip = transcriptsController.chip
        privateLine = transcriptsController.privateLine()
    }
}

/// One Transcript as the screen shows it.
struct TranscriptRow: Identifiable, Equatable {
    let id: String
    /// The Talker's name at the time.
    let name: String
    /// "7:51", "Yesterday 7:51", "Tue 3 Dec 7:51".
    let time: String?
    let text: String
}
