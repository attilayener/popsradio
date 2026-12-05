import Foundation

// The seams a ChannelSession is driven through, so the same session runs on a real
// WebSocket in the app and on fakes in `swift test` (#299).

/// What a WebSocket tells its session. Delivered on the session's queue, in order.
public enum WebSocketEvent: Equatable, Sendable {
    /// The 101 came back; `selectedProtocol` is its `Sec-WebSocket-Protocol`, or nil for none.
    case opened(selectedProtocol: String?)
    case text(String)
    case binary(Data)
    /// The service closed the connection, or it dropped (1006).
    case closed(code: UInt16, reason: String)
    /// The connection never opened, or broke. `httpStatus` is the refusal's status before
    /// the upgrade, when the platform lets it be read (docs/protocol.md "Connecting").
    case failed(httpStatus: Int?, why: String)
}

/// One WebSocket. A session never reuses one: each try at the Channel opens a new one.
public protocol WebSocketConnection: AnyObject {
    func send(text: String)
    func send(data: Data)
    /// Close it; no further events are wanted from it.
    func close(code: UInt16, reason: String)
}

/// Opens WebSockets: `URLSessionWebSocketConnector` in the app, a fake in tests.
public protocol WebSocketConnector: AnyObject {
    func open(_ url: URL, protocols: [String], events: @escaping (WebSocketEvent) -> Void) -> WebSocketConnection
}

/// A timer that has been set, and can be called off.
public protocol SessionTimer: AnyObject {
    func cancel()
}

/// Time for the session: one-shot timers that fire on
/// the session's queue. `DispatchSessionClock` in the app, a fake clock in tests.
public protocol SessionClock: AnyObject {
    func after(_ seconds: TimeInterval, _ fire: @escaping () -> Void) -> SessionTimer
    /// Seconds by this clock, for how long ago something was (a closed Account's wait).
    var now: TimeInterval { get }
}
