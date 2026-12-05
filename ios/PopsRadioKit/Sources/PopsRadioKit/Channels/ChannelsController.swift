import Foundation

/// A paired Radio's Channels (#308; docs/protocol.md "The Channel List" and "Connecting";
/// docs/client-behaviour.md "The Channel list"), as the R1's does (#208):
///
/// - **fetches its list** with a signed `GET /radio/channels` and the last `ETag` in
///   `If-None-Match`: on `start()`, on `paired()`, after `channels`, after a join refused
///   with 404, after its Channel was archived or deleted under it, and hourly while running;
/// - **joins by reference**, signed afresh for each try, the Channel it was on (or last
///   chose) while that is still listed, else the first. A rename is shown and a new order
///   changes the picker, and neither touches the connection;
/// - **goes back to the pairing screen** (`onUnpaired`) on an empty list, `Not paired` or
///   `Removed`, from the list or from a join; after `Removed`, with a new key;
/// - **429:** fetches no sooner than its `Retry-After`; no answer: shows why and tries again
///   in 5 s, doubling to 60 s;
/// - **its Account closed** (423 `Account closed` from the list, or the connection closed with
///   `closed`, #450): CLOSED, keeping its key, list and Channel, off the Channel, and fetches
///   its list again every `Retry-After` (60 s after a close), once on `start()`, and on a press
///   at most once a minute, never sooner. A 200 list takes it back to its Channel; 403 to pairing.
///
/// `start()` and `stop()` are the foreground's controls, as ChannelSession's are, so Apple's
/// Push to Talk framework can drive them later (#310). `swipe(by:)` and `choose(_:)` change
/// Channel. Call it on the main actor; the sessions run on the main queue.
@MainActor
public final class ChannelsController {
    public enum State: Equatable, Sendable {
        /// Fetching the first list.
        case starting
        /// No Channels to be on: the pairing screen is in front.
        case pairing
        /// On (or joining) one of the Radio's Channels.
        case channels
        /// The Account is closed: CLOSED, off the Channel, with `list` and `current` kept.
        case closed
    }

    /// Fetch the list at least this often while running, in seconds.
    public static let hourly: Double = 3600
    /// After no answer: the first wait and the longest.
    public static let firstRetry: Double = 5
    public static let longestRetry: Double = 60

    public private(set) var state: State = .starting
    /// The last list the service gave, in the Portal's order.
    public private(set) var list: ChannelList?
    /// The Channel it's on or joining, with its name as last listed.
    public private(set) var current: ListedChannel?
    /// The connection to `current`.
    public private(set) var session: ChannelSession?
    /// Why the last fetch failed, in sentence case for the screen; nil after a good answer.
    public private(set) var problem: String?

    /// Called on every change to the above.
    public var onChange: (() -> Void)?
    /// A new session, before it starts: wire the Floor and playback to it here.
    public var onSession: ((ChannelSession) -> Void)?
    /// A Channel was chosen or joined: remember its reference for next time.
    public var onChosen: ((String) -> Void)?
    /// No Channels after all: show the pairing screen from the start (`PairingController.unpaired()`).
    public var onUnpaired: (() -> Void)?

    private let signer: ServiceSigner
    private let service: URL
    private let listURL: String
    private let token: String
    private let connector: WebSocketConnector
    private let clock: SessionClock
    private let jitter: () -> Double
    private let now: () -> Date
    private let sleep: @Sendable (Double) async throws -> Void
    /// The Channel last chosen, joined first while it's listed.
    private var remembered: String?
    private var etag: String?
    private var running = false
    private var asking: Task<Void, Never>?
    /// Not before this, by our clock: a 429's `Retry-After`.
    private var notBefore: Date?
    private var retry: Double = 0
    /// Joins refused (404) or closed (archived, deleted) since the list last changed.
    private var refusals = 0
    /// While the Account is closed: when a press last checked, by our clock.
    private var pressChecked: Date?
    /// A fetch is out: a press doesn't send another beside it.
    private var fetching = false

    /// - Parameters:
    ///   - service: the Channel service, as `ChannelAddress.service(override:)` gives it.
    ///   - token: TEMPORARY(hack day): the shared test token, sent on the join as the protocol
    ///     still lists it; the service takes a good signature without it, so it may be empty.
    ///   - remembered: the reference of the Channel last chosen, if any.
    public init(signer: ServiceSigner, service: URL, token: String, connector: WebSocketConnector, clock: SessionClock,
                remembered: String? = nil, jitter: @escaping () -> Double = { Double.random(in: 0..<1) },
                now: @escaping () -> Date = Date.init,
                sleep: @escaping @Sendable (Double) async throws -> Void = { try await Task.sleep(nanoseconds: UInt64($0 * 1e9)) }) {
        self.signer = signer
        self.service = service
        self.listURL = PairingController.httpBase(service) + "/radio/channels"
        self.token = token
        self.connector = connector
        self.clock = clock
        self.remembered = remembered
        self.jitter = jitter
        self.now = now
        self.sleep = sleep
    }

    /// True while it fetches, or waits to fetch again.
    public var isAsking: Bool { asking != nil }

    /// The app came to the front: back on the Channel, and fetch the list. On the pairing
    /// screen it waits for `paired()` instead, since the pairing screen does the asking.
    public func start() {
        running = true
        guard state != .pairing else { return }
        if state != .closed { session?.start() }
        fetchSoon()
    }

    /// The app left the front: off the Channel, and no more fetching.
    public func stop() {
        running = false
        stopAsking()
        session?.stop()
    }

    /// The pairing screen says an Admin has added this Radio: fetch the list and join.
    public func paired() {
        guard state == .pairing else { return }
        state = .starting
        changed()
        if running { fetchSoon() }
    }

    /// Move `by` Channels through the list, wrapping round: a swipe (#294).
    public func swipe(by: Int) {
        guard let current, let next = list?.step(from: current.ref, by: by) else { return }
        choose(next.ref)
    }

    /// Join the listed Channel with this reference, from the whole list. A Channel not
    /// listed, or the one it's on, changes nothing.
    public func choose(_ ref: String) {
        guard ref != current?.ref, let next = list?.list.first(where: { $0.ref == ref }) else { return }
        join(next)
    }

    /// The talk button went down. While the Account is closed, it checks again, at most once a
    /// minute and never sooner than `Retry-After`.
    public func pressed() {
        guard state == .closed, !fetching else { return }
        let now = now()
        if let notBefore, now < notBefore { return }
        if let pressChecked, now.timeIntervalSince(pressChecked) < AccountClosed.pressEvery { return }
        pressChecked = now
        fetchSoon()
    }

    /// Another request got 423 `Account closed` (`/transcribe`, `/transcripts`): as from the list.
    public func accountClosed(wait: Double) {
        // Already closed, the check that is waiting stands: another 423 doesn't put it off.
        guard state != .pairing, state != .closed else { return }
        closeAccount(wait: wait)
        fetchSoon()
    }

    /// Fetches the list once and acts on it. Gives the seconds to wait before fetching
    /// again, or nil when there is nothing more to fetch: the pairing screen.
    @discardableResult
    public func fetch() async -> Double? {
        let answer: HTTPAnswer
        fetching = true
        defer { fetching = false }
        do {
            answer = try await signer.send(method: "GET", url: listURL, headers: etag.map { ["If-None-Match": $0] } ?? [:])
        } catch {
            if Task.isCancelled { return nil }
            // Closed, no answer is no news: still CLOSED, no reason shown, and the next check a minute on.
            if state == .closed { return AccountClosed.wait }
            return trouble("Can't reach the Channel service")
        }
        // Stopped, or a newer fetch was asked for, while this one was out: that one counts.
        if Task.isCancelled { return nil }
        notBefore = nil
        switch answer.status {
        case 200:
            guard let got = ChannelList.read(answer.body) else { return trouble("The service's answer wasn't a Channel list") }
            etag = got.list.isEmpty ? nil : answer.headers["etag"]
            if got != list { refusals = 0 } // a new list: a refused join may work now
            return use(got)
        case 304:
            guard let list else {
                etag = nil
                return trouble("The service said the list was unchanged, but none is kept")
            }
            return use(list)
        case 403, 410:
            // On 410 the signer has already made a new key.
            toPairing()
            return nil
        case 429:
            let wait = answer.retryAfter ?? 1
            notBefore = now().addingTimeInterval(wait)
            return wait
        case 423:
            let wait = AccountClosed.wait(answer)
            closeAccount(wait: wait)
            return wait
        default:
            return trouble(answer.errorWords.map { "\(answer.status) \($0)" } ?? "HTTP \(answer.status)")
        }
    }

    // MARK: - Inside

    /// Acts on a list: stay, join, or the pairing screen. Gives the wait before the next fetch.
    private func use(_ got: ChannelList) -> Double? {
        retry = 0
        problem = nil
        list = got
        guard let next = got.whereNext(on: current?.ref ?? remembered) else {
            toPairing()
            return nil
        }
        let reopened = state == .closed
        state = .channels
        pressChecked = nil
        if !reopened, next.ref == current?.ref, let session, !session.isClosed {
            current = next // the same Channel: a new name, if it has one; the connection left alone
            changed()
        } else {
            join(next)
        }
        return Self.hourly
    }

    /// Off any Channel, onto `next`: one connection is one Channel.
    private func join(_ next: ListedChannel) {
        leaveSession()
        let address = ChannelAddress(base: service, ref: next.ref, channelName: next.name, token: token)
        let s = ChannelSession(address: address, connector: connector, clock: clock, jitter: jitter, sign: { [signer] url in
            (try? signer.signedURL(method: "GET", url: url.absoluteString)).flatMap(URL.init(string:))
        })
        s.onClosed = { [weak self] why in MainActor.assumeIsolated { self?.closed(why) } }
        s.onChannelsChanged = { [weak self] in MainActor.assumeIsolated { self?.fetchSoon() } }
        session = s
        current = next
        remembered = next.ref
        onSession?(s)
        onChosen?(next.ref)
        if running { s.start() }
        changed()
    }

    /// Off the current Channel, no longer listening to what its session says.
    private func leaveSession() {
        guard let old = session else { return }
        old.onClosed = nil
        old.onChannelsChanged = nil
        old.stop()
    }

    /// The session gave up on its Channel.
    private func closed(_ why: ChannelSession.Refusal) {
        switch why {
        case .noSuchChannel, .channelGone:
            // At once the first time; if the list still sends it back to a Channel that
            // refuses it, 5 s, doubling to 60 s, until the list changes.
            let wait = refusals == 0 ? 0 : min(Self.firstRetry * pow(2, Double(refusals - 1)), Self.longestRetry)
            refusals += 1
            if wait > 0 { notBefore = max(notBefore ?? .distantPast, now().addingTimeInterval(wait)) }
            fetchSoon()
        case .notPaired:
            toPairing()
        case .removed:
            try? signer.removed() // a new key, for the pairing screen to register
            toPairing()
        case .accountClosed:
            accountClosed(wait: AccountClosed.wait)
        case .wrongToken:
            break // only by name
        }
    }

    /// CLOSED: off the Channel but keeping it, its list and its key, and no request for `wait`.
    /// The session stays, stopped, so the talk button still buzzes.
    private func closeAccount(wait: Double) {
        notBefore = max(notBefore ?? .distantPast, now().addingTimeInterval(wait))
        if let session {
            session.onClosed = nil
            session.onChannelsChanged = nil
            if !session.isClosed { session.stop() }
        }
        retry = 0
        problem = nil
        if state != .closed {
            state = .closed
            changed()
        }
    }

    private func toPairing() {
        stopAsking()
        leaveSession()
        session = nil
        current = nil
        list = nil
        etag = nil
        retry = 0
        problem = nil
        state = .pairing
        onUnpaired?()
        changed()
    }

    /// Fetch now (or once a 429's `Retry-After` has passed), then as `fetch` says, until stopped.
    private func fetchSoon() {
        guard running else { return }
        asking?.cancel()
        asking = Task { [weak self] in
            await self?.ask()
        }
    }

    private func stopAsking() {
        asking?.cancel()
        asking = nil
    }

    private func ask() async {
        defer { if !Task.isCancelled { asking = nil } }
        if let notBefore {
            let left = notBefore.timeIntervalSince(now())
            if left > 0 {
                do { try await sleep(left) } catch { return }
            }
        }
        while !Task.isCancelled {
            guard let next = await fetch() else { return }
            if Task.isCancelled { return }
            do { try await sleep(next) } catch { return }
        }
    }

    /// A failed fetch: say why, keep any Channel it's on, and try again after a wait that doubles.
    private func trouble(_ why: String) -> Double {
        retry = retry == 0 ? Self.firstRetry : min(retry * 2, Self.longestRetry)
        if problem != why {
            problem = why
            changed()
        }
        return retry
    }

    private func changed() { onChange?() }
}

extension ChannelSession {
    /// Given up: only a new session (or `start()`) will try again.
    var isClosed: Bool {
        if case .closed = state { return true }
        return false
    }
}
