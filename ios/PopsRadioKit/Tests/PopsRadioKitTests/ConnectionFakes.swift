import Foundation
@testable import PopsRadioKit

/// A clock the test moves by hand: timers fire when `advance(by:)` passes them, in order.
final class FakeClock: SessionClock {
    // The session reads `now` for a closed Account's wait (#450); the test moves it with `advance(by:)`.
    private(set) var now: TimeInterval = 0
    private var timers: [(id: Int, at: TimeInterval, fire: () -> Void)] = []
    private var nextId = 0

    func after(_ seconds: TimeInterval, _ fire: @escaping () -> Void) -> SessionTimer {
        nextId += 1
        let id = nextId
        timers.append((id, now + seconds, fire))
        return FakeTimer { [weak self] in self?.timers.removeAll { $0.id == id } }
    }

    func advance(by seconds: TimeInterval) {
        let end = now + seconds
        while let next = timers.filter({ $0.at <= end }).min(by: { ($0.at, $0.id) < ($1.at, $1.id) }) {
            timers.removeAll { $0.id == next.id }
            now = next.at
            next.fire()
        }
        now = end
    }

    var pending: Int { timers.count }
}

final class FakeTimer: SessionTimer {
    private let onCancel: () -> Void
    init(_ onCancel: @escaping () -> Void) { self.onCancel = onCancel }
    func cancel() { onCancel() }
}

/// One fake WebSocket: records what the session sent, and lets the test play the service.
final class FakeSocket: WebSocketConnection {
    let url: URL
    let protocols: [String]
    let events: (WebSocketEvent) -> Void
    private(set) var sentText: [String] = []
    private(set) var sentData: [Data] = []
    private(set) var closedWith: (code: UInt16, reason: String)?

    init(url: URL, protocols: [String], events: @escaping (WebSocketEvent) -> Void) {
        self.url = url
        self.protocols = protocols
        self.events = events
    }

    func send(text: String) { sentText.append(text) }
    func send(data: Data) { sentData.append(data) }
    func close(code: UInt16, reason: String) { closedWith = (code, reason) }

    // The service's side.
    func open(selecting proto: String? = "overline.v1") { events(.opened(selectedProtocol: proto)) }
    func say(_ json: String) { events(.text(json)) }
    func refuse(_ status: Int?) { events(.failed(httpStatus: status, why: status.map { "HTTP \($0)" } ?? "no answer")) }
    func drop(code: UInt16 = 1006, reason: String = "") { events(.closed(code: code, reason: reason)) }
    func join(you: Int = 1, _ members: [(Int, String)] = [(1, "Nana")]) {
        let list = members.map { #"{"id":\#($0.0),"name":"\#($0.1)"}"# }.joined(separator: ",")
        say(#"{"t":"joined","v":1,"you":\#(you),"members":[\#(list)],"talking":null,"private":false}"#)
    }
}

final class FakeConnector: WebSocketConnector {
    private(set) var sockets: [FakeSocket] = []
    var last: FakeSocket { sockets.last! }

    func open(_ url: URL, protocols: [String], events: @escaping (WebSocketEvent) -> Void) -> WebSocketConnection {
        let s = FakeSocket(url: url, protocols: protocols, events: events)
        sockets.append(s)
        return s
    }
}
