import Foundation

/// Every Member sees each Turn's words (#304; docs/protocol.md "Transcripts", "Transcripts
/// Paused"; docs/client-behaviour.md "Transcripts", "Transcripts paused"):
///
/// - **The list**, oldest first, as every Radio shows it (#408): `transcripts` on joining
///   replaces it, each `transcript` goes at the bottom, and `loadOlder()` fetches the ones before
///   the oldest with `GET /transcripts` into the top, until an empty list says there are no more.
///   `lines(timeZone:)` is the list with the paused line below the newest.
/// - **The Talker's side:** `turnEnded(_:)` POSTs this Radio's own Turn to `/transcribe`, once,
///   kept alive in the background. Not if the Channel was Private at any moment from the press
///   (`turnStarted()`) to the end (#305), nor while the Account's Transcripts are paused.
///   Whatever the answer, the Turn is never sent again.
/// - **Private:** the Channel's mode, the chip's words and the 5 s line after a flip (`mode`).
/// - **Paused:** one piece of state, paused until `pausedUntil` or not. `paused` and a 429 set
///   it, `paused` off and every `joined` clear it, and it clears by itself at `resumes` by the
///   service's clock. Turns themselves never wait for it.
///
/// Feed it every message from the service (`ChannelSession.onMessage`), every press that asks
/// for the Floor (`TalkController.onTurnStarted`) and every Turn (`TalkController.onTurn`), on
/// the main actor.
@MainActor
public final class TranscriptsController {
    /// Oldest first.
    public private(set) var list: [Transcript] = []
    /// While there may be older Transcripts to fetch.
    public private(set) var hasOlder = true
    /// The Account's Transcripts are paused until then (ms since 1970, the service's clock), or nil.
    public private(set) var pausedUntil: Int64?
    /// The Channel's mode, from `joined` and `private`, and whether our Turn saw Private.
    public private(set) var mode = ChannelMode()
    /// The Channel is Private.
    public var isPrivate: Bool { mode.isPrivate }
    /// The Private chip's words: "Private: on" or "Private: off".
    public var chip: String { mode.chip }

    /// Where Turns go and older Transcripts come from: the Channel this Radio is on, by name or
    /// by reference. Nil while it's on none.
    public var service: TranscriptsService?
    /// Called after anything above changes.
    public var onChange: (() -> Void)?
    /// A line for the log: each Transcript heard and sent, and why one wasn't.
    public var onLog: ((String) -> Void)?

    private let now: () -> Date
    private let sleep: @Sendable (Double) async throws -> Void
    private let keepAlive: (String) -> (() -> Void)
    private var fetching = false
    /// Counts lists from the service, so a fetch from before the last one is known and thrown away.
    private var generation = 0
    private var resumeTimer: Task<Void, Never>?

    /// - Parameters:
    ///   - now: our clock; the service's is this plus the difference from the last `Date` it sent.
    ///   - sleep: waits that many seconds, throwing if the task is cancelled.
    ///   - keepAlive: asks the system to let the named work finish if the app leaves the front,
    ///     and gives what to call when it's done (`beginBackgroundTask` in the app).
    public init(now: @escaping () -> Date = Date.init,
                sleep: @escaping @Sendable (Double) async throws -> Void = { try await Task.sleep(nanoseconds: UInt64($0 * 1e9)) },
                keepAlive: @escaping (String) -> (() -> Void) = { _ in {} }) {
        self.now = now
        self.sleep = sleep
        self.keepAlive = keepAlive
    }

    /// A message from the service.
    public func heard(_ message: ServiceMessage) {
        switch message {
        case .joined(let j):
            mode.joined(isPrivate: j.isPrivate)
            setPaused(nil)
        case .transcripts(let oldestFirst):
            generation += 1
            list = oldestFirst
            hasOlder = true
        case .transcript(let t):
            guard !list.contains(where: { Self.same($0, t) }) else { return }
            onLog?("Transcript heard: \(t.name ?? "Someone"), spurt \(t.spurt): \(t.text)")
            list.append(t)
        case .paused(let resumes):
            setPaused(resumes)
        case .privateMode(let on, let who, let name):
            mode.flipped(ChannelMode.Flip(on: on, who: who, name: name), at: now())
        default:
            return
        }
        onChange?()
    }

    /// The Radio is going to another Channel: the last one's Transcripts don't belong on it.
    public func changedChannel() {
        generation += 1
        list = []
        hasOlder = true
        onChange?()
    }

    /// This Radio's press asked for the Floor: a Turn of ours has begun.
    public func turnStarted() {
        mode.turnStarted()
    }

    /// This Radio's own Turn has ended: send it for its Transcript, unless the Channel was
    /// Private at any moment since its press, or Transcripts are paused. Gives the sending, or
    /// nil if it isn't sent.
    @discardableResult
    public func turnEnded(_ turn: OwnTurn) -> Task<Void, Never>? {
        let mayTranscribe = mode.turnEnded()
        guard let service else { return nil }
        if !mayTranscribe {
            let why = isPrivate ? "is Private" : "was Private during it"
            onLog?("Transcript: not sent for spurt \(turn.spurt), the Channel \(why)")
            return nil
        }
        if isPaused {
            onLog?("Transcript: not sent for spurt \(turn.spurt), Transcripts are paused")
            return nil
        }
        let done = keepAlive("Transcript")
        return Task { [weak self] in
            defer { done() }
            let answer = await service.transcribe(turn)
            guard let self else { return }
            switch answer {
            case .transcribed(let text):
                self.onLog?(String(format: "Transcript sent: spurt %d, %.2f s: ", turn.spurt, turn.seconds) + text)
            case .privateChannel:
                self.onLog?("Transcript: none for spurt \(turn.spurt), the Channel is Private")
            case .paused(let resumes):
                self.onLog?("Transcript: none for spurt \(turn.spurt), Transcripts are paused")
                self.setPaused(resumes)
                self.onChange?()
            case .failed(let why):
                self.onLog?("Transcript failed: spurt \(turn.spurt): \(why)")
            }
        }
    }

    /// The list has been scrolled to its top: fetch the Transcripts before the oldest. Gives
    /// the fetching, or nil if there's nothing to fetch or one is already on its way.
    @discardableResult
    public func loadOlder() -> Task<Void, Never>? {
        guard hasOlder, !fetching, let service else { return nil }
        guard let before = list.first?.at else {
            if !list.isEmpty { hasOlder = false } // nothing to ask before
            return nil
        }
        fetching = true
        let mine = generation
        return Task { [weak self] in
            let result = await service.older(before: before)
            guard let self else { return }
            self.fetching = false
            guard mine == self.generation else { return } // a join replaced the list meanwhile
            switch result {
            case .success(let older) where older.isEmpty:
                self.hasOlder = false
            case .success(let older):
                self.list.insert(contentsOf: older.filter { t in !self.list.contains { Self.same($0, t) } }, at: 0)
            case .failure(let f):
                self.onLog?("Older Transcripts failed: \(f.words)")
            }
            self.onChange?()
        }
    }

    /// "Bob turned Private on" for 5 s after a flip, else nil.
    public func privateLine() -> String? {
        mode.banner(now: now())
    }

    /// True while the Account's Transcripts are paused; past `resumes` it has cleared.
    public var isPaused: Bool {
        guard let until = pausedUntil else { return false }
        return serviceNow() < until
    }

    /// "Transcripts paused until 13:00", in the phone's time zone, or nil when not paused.
    public func pausedLine(timeZone: TimeZone = .current) -> String? {
        guard let until = pausedUntil, isPaused else { return nil }
        return SaidAt.pausedLine(resumes: until, now: serviceNow(), timeZone: timeZone)
    }

    /// The list as the screen shows it, top to bottom: the Transcripts oldest first, then the
    /// paused line below the newest while the Account's Transcripts are paused (#408).
    public func lines(timeZone: TimeZone = .current) -> [TranscriptsLine] {
        list.map(TranscriptsLine.transcript) + (pausedLine(timeZone: timeZone).map { [.paused($0)] } ?? [])
    }

    /// When a Transcript's Turn ended, as the screen shows it, or nil if it came without a time.
    public func said(_ t: Transcript, timeZone: TimeZone = .current) -> String? {
        t.at.map { SaidAt.label(at: $0, now: Self.ms(now()), timeZone: timeZone) }
    }

    // MARK: - Inside

    /// The same Transcript: `at` is unique within a Channel; without one, the same Turn.
    private static func same(_ a: Transcript, _ b: Transcript) -> Bool {
        if let x = a.at, let y = b.at { return x == y }
        return a.who == b.who && a.spurt == b.spurt && a.text == b.text
    }

    private func serviceNow() -> Int64 {
        service?.serviceNow() ?? Self.ms(now())
    }

    private static func ms(_ d: Date) -> Int64 { Int64((d.timeIntervalSince1970 * 1000).rounded()) }

    /// Paused until `resumes`, or not paused; clears by itself at `resumes`.
    private func setPaused(_ resumes: Int64?) {
        resumeTimer?.cancel()
        resumeTimer = nil
        pausedUntil = resumes
        guard let resumes else { return }
        resumeTimer = Task { [weak self, sleep] in
            while true {
                guard let self, self.pausedUntil == resumes else { return }
                let left = Double(resumes - self.serviceNow()) / 1000
                if left <= 0 {
                    self.pausedUntil = nil
                    self.resumeTimer = nil
                    self.onChange?()
                    return
                }
                do { try await sleep(left) } catch { return }
            }
        }
    }
}
