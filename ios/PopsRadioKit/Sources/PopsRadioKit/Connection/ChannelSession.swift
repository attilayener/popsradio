import Foundation

/// One Radio's connection to one Channel, joined by name (#299) or by reference (#308): it
/// connects, stays on with pings, rejoins after a drop with backoff, and keeps the Members list.
/// By reference, each try's URL is signed afresh with `sign`.
///
/// Pure logic over two seams, a `WebSocketConnector` and a `SessionClock`, so `swift test`
/// drives it with fakes. Call it, and deliver its events and timers, on one queue (the
/// main queue in the app).
///
/// `start()` and `stop()` are the only controls, so Apple's Push to Talk framework can
/// drive them later (#294, #310) the way the app's foreground and background do now.
/// The Floor and audio (#300, #301) sit on top: `onMessage` and `onFrame` hear the rest
/// of the wire, and `send(_:)` talks back.
public final class ChannelSession {
    public enum State: Equatable, Sendable {
        /// Not started, or stopped (the app left the foreground).
        case stopped
        /// A WebSocket is opening, or open and waiting for `joined`.
        case connecting
        /// On the Channel.
        case onChannel
        /// Off the Channel, waiting to try again.
        case reconnecting
        /// Off for good: reconnecting won't mend it, so a person must (new settings, then `start()`).
        case closed(Refusal)
    }

    /// Why a session gave up.
    public enum Refusal: Equatable, Sendable {
        /// HTTP 401: the shared test token is wrong.
        case wrongToken
        /// HTTP 400 or 404 before the upgrade: most often no Channel of that name or an archived one;
        /// also a bad name, or no Overline version in common. The body that says which may not be readable.
        case noSuchChannel
        /// The service closed the connection because an Admin archived or deleted the Channel.
        case channelGone
        /// By reference, 403 `Not paired`: the pairing screen (#308).
        case notPaired
        /// By reference, 410 `Removed`, or closed with the reason `removed`: a new key, then the pairing screen.
        case removed
        /// Closed with the reason `closed`, or 423 `Account closed` before the upgrade: the Account
        /// is closed (RFC 0008). Joined by name, the session checks again itself every 60 s; by
        /// reference, the Channel list does.
        case accountClosed
    }

    /// What the screen shows (docs/client-behaviour.md, "States and sounds").
    public enum Screen: Equatable, Sendable {
        /// Grey `#555555`.
        case connecting
        /// The Channel's own states; READY (`#4A4A4A`) until #300 adds the Floor's.
        case ready
        case closed(Refusal)
    }

    public private(set) var state: State = .stopped

    /// READY while on the Channel, and for up to 2 s after a drop while it rejoins; else CONNECTING.
    /// While its Account is closed, CLOSED, even as it checks again.
    public var screen: Screen {
        if closedUntil != nil && state != .onChannel { return .closed(.accountClosed) }
        switch state {
        case .onChannel: return .ready
        case .closed(let why): return .closed(why)
        default: return grace == nil ? .connecting : .ready
        }
    }

    /// This Radio's sender id, while on the Channel.
    public private(set) var you: UInt16?

    /// Who is on the Channel, this Radio included, by sender id. During a short drop, the last
    /// ones seen; otherwise empty while off.
    public var members: [Member] {
        onChannel.sorted().compactMap { id in names[id].map { Member(id: id, name: $0) } }
    }

    public var channel: String { address.channel }

    /// Called after anything above changes.
    public var onChange: (() -> Void)?
    /// Every message from the service, after the session has acted on it: `joined`, `member`,
    /// `granted`, `talking`, `end` and the rest. Not `pong`.
    public var onMessage: ((ServiceMessage) -> Void)?
    /// Each Frame heard, already checked by `Frame.decode`.
    public var onFrame: ((Frame) -> Void)?
    /// Called once when the session gives up, with why: for the Channel list to act on (#308).
    public var onClosed: ((Refusal) -> Void)?
    /// Called on `channels`: this Radio's Channel list changed, so fetch it again (#308).
    public var onChannelsChanged: (() -> Void)?

    /// The first wait before reconnecting, and the longest (docs/protocol.md "Reconnecting").
    public static let firstWait: TimeInterval = 1
    public static let longestWait: TimeInterval = 30
    /// How long a drop keeps the screen before it shows CONNECTING (docs/client-behaviour.md, #112).
    public static let dropGrace: TimeInterval = 2
    /// Ping this often, and treat the link as down with no pong this long after (docs/protocol.md
    /// "Keeping the Connection Alive").
    public static let pingEvery: TimeInterval = 30
    public static let pongWithin: TimeInterval = 10

    private let address: ChannelAddress
    private let connector: WebSocketConnector
    private let clock: SessionClock
    private let jitter: () -> Double
    private var socket: WebSocketConnection?
    /// Counts sockets, so a late event from an old one is known and ignored.
    private var generation = 0
    private var agreement = Subprotocol.check(selected: nil)
    private var wait = firstWait
    private var retry: SessionTimer?
    private var ping: SessionTimer?
    private var pongDue: SessionTimer?
    /// Set while a short drop keeps the screen.
    private var grace: SessionTimer?
    private var onChannel: Set<UInt16> = []
    private var names: [UInt16: String] = [:]

    private let sign: ((URL) -> URL?)?
    /// While the Account is closed: the soonest it may check again, by `clock.now`.
    private var closedUntil: TimeInterval?

    /// `jitter` gives the random part of each wait, from 0 up to 1 (seconds). `sign` signs a
    /// join by reference (as `ServiceSigner.signedURL` does), or gives nil if it can't just now.
    public init(address: ChannelAddress, connector: WebSocketConnector, clock: SessionClock,
                jitter: @escaping () -> Double = { Double.random(in: 0..<1) },
                sign: ((URL) -> URL?)? = nil) {
        self.address = address
        self.connector = connector
        self.clock = clock
        self.jitter = jitter
        self.sign = sign
    }

    /// The Channel's reference, when joined by reference.
    public var ref: String? { address.ref }

    /// The last name this Radio saw for a sender id, even after it went off the Channel.
    public func name(of id: UInt16) -> String? { names[id] }

    /// Come on the Channel, from stopped or closed. While it's already trying, nothing changes.
    public func start() {
        switch state {
        case .stopped, .closed: break
        default: return
        }
        wait = Self.firstWait
        if let until = closedUntil, until > clock.now {
            // The Account is closed: never sooner than its wait, even back in the foreground.
            if address.ref == nil { checkAgain(after: until - clock.now) }
            return
        }
        connect()
    }

    /// Leave the Channel: close the WebSocket and stop every timer. CONNECTING at once on the next `start()`.
    public func stop() {
        leave(as: .stopped)
    }

    /// Send a control message, if connected. Returns false when there's no WebSocket to send it on.
    @discardableResult
    public func send(_ message: RadioMessage) -> Bool {
        guard let socket else { return false }
        socket.send(text: message.text)
        return true
    }

    /// Send a Frame, if on the Channel. Returns false when it wasn't sent (off the Channel, or too big).
    @discardableResult
    public func send(_ frame: Frame) -> Bool {
        guard state == .onChannel, let socket, let bytes = frame.encoded() else { return false }
        socket.send(data: bytes)
        return true
    }

    private func connect() {
        generation += 1
        let mine = generation
        state = .connecting
        agreement = Subprotocol.check(selected: nil)
        var url = address.url
        if address.ref != nil {
            // Signed afresh for each try, by the service's clock as it is now.
            guard let signed = sign?(url) else { return reconnect() }
            url = signed
        }
        socket = connector.open(url, protocols: Subprotocol.offered) { [weak self] event in
            guard let self, self.generation == mine else { return }
            self.handle(event)
        }
        changed()
    }

    /// Off the Channel: close the socket (with `code`) and try again after the wait, which doubles each time.
    private func reconnect(closing code: UInt16 = 1000, _ reason: String = "reconnecting") {
        let old = socket
        let wasOn = state == .onChannel
        let delay = wait + jitter()
        wait = min(wait * 2, Self.longestWait)
        stopListening()
        old?.close(code: code, reason: reason)
        // Only a drop from the Channel starts the grace: a failed rejoin doesn't extend it.
        if wasOn {
            grace = clock.after(Self.dropGrace) { [weak self] in self?.endGrace(); self?.changed() }
        } else if grace == nil {
            onChannel = []
        }
        state = .reconnecting
        retry = clock.after(delay) { [weak self] in self?.connect() }
        changed()
    }

    /// Off the Channel with no retry: stopped, or closed for good.
    private func leave(as end: State) {
        let old = socket
        stopListening()
        endGrace()
        old?.close(code: 1000, reason: "bye")
        state = end
        changed()
    }

    /// Forgets the socket and its timers; its late events are no longer listened to.
    private func stopListening() {
        generation += 1
        socket = nil
        you = nil
        for t in [ping, pongDue, retry] { t?.cancel() }
        ping = nil
        pongDue = nil
        retry = nil
    }

    private func endGrace() {
        grace?.cancel()
        grace = nil
        onChannel = []
    }

    private func sendPing() {
        send(.ping)
        pongDue = clock.after(Self.pongWithin) { [weak self] in self?.reconnect(closing: 1000, "no pong") }
        ping = clock.after(Self.pingEvery) { [weak self] in self?.sendPing() }
    }

    private func handle(_ event: WebSocketEvent) {
        switch event {
        case .opened(let selected):
            agreement = Subprotocol.check(selected: selected)
            if case .failed = agreement {
                // Fail the connection (RFC 6455 4.1): it was never on the Channel.
                return reconnect(closing: 1002, "subprotocol")
            }
            ping = clock.after(Self.pingEvery) { [weak self] in self?.sendPing() }
        case .text(let text):
            handle(ServiceMessage.decode(text))
        case .binary(let data):
            if let frame = Frame.decode(data) { onFrame?(frame) }
        case .closed(_, let reason):
            switch reason {
            case "archived", "deleted": closed(.channelGone)
            case "closed": accountClosed()
            case "removed" where address.ref != nil: closed(.removed) // signed out, or the Person removed
            default: reconnect()
            }
        case .failed(let status, _):
            switch (status, address.ref != nil) {
            case (401, false): closed(.wrongToken)
            case (400, _), (404, _): closed(.noSuchChannel)
            case (403, true): closed(.notPaired)
            case (410, true): closed(.removed)
            case (423, _): accountClosed()
            // No answer, 409 Channel full, a 5xx, and by reference a 401 (such as the clock):
            // try again, signed afresh.
            default: reconnect()
            }
        }
    }

    private func closed(_ why: Refusal) {
        closedUntil = nil
        leave(as: .closed(why))
        onClosed?(why)
    }

    /// The Account is closed: off the Channel, CLOSED, and no request for 60 s. A join's 423
    /// carries a `Retry-After` the WebSocket can't read, so it waits the same.
    private func accountClosed() {
        closedUntil = clock.now + AccountClosed.wait
        leave(as: .closed(.accountClosed))
        if address.ref == nil { checkAgain(after: AccountClosed.wait) }
        onClosed?(.accountClosed)
    }

    /// Joined by name, the check is a join (docs/protocol.md "Closed Accounts").
    private func checkAgain(after seconds: TimeInterval) {
        state = .closed(.accountClosed)
        retry?.cancel()
        retry = clock.after(seconds) { [weak self] in self?.connect() }
        changed()
    }

    private func handle(_ message: ServiceMessage) {
        switch message {
        case .joined(let joined):
            if let failure = Subprotocol.check(joined: joined, against: agreement) {
                // A service fault, not something to work round (docs/protocol.md "When they disagree").
                return reconnect(closing: failure.closeCode, failure.reason)
            }
            wait = Self.firstWait // only a good join resets it, so a faulty service isn't hammered
            closedUntil = nil
            endGrace()
            you = joined.you
            onChannel = Set(joined.members.map(\.id))
            for m in joined.members { names[m.id] = m.name }
            state = .onChannel
            changed()
        case .member(let m, let present):
            names[m.id] = m.name
            if present { onChannel.insert(m.id) } else { onChannel.remove(m.id) }
            changed()
        case .pong:
            pongDue?.cancel()
            pongDue = nil
            return
        case .channels:
            onChannelsChanged?()
        default:
            break
        }
        onMessage?(message)
    }

    private func changed() { onChange?() }
}
