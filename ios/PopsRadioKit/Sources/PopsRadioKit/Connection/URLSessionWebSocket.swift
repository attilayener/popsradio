import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

/// The real WebSocket: `URLSessionWebSocketTask`, offering the subprotocols in the
/// handshake. Every event is delivered on `queue` (the main queue in the app), in order.
public final class URLSessionWebSocketConnector: WebSocketConnector {
    private let queue: DispatchQueue

    public init(queue: DispatchQueue = .main) {
        self.queue = queue
    }

    public func open(_ url: URL, protocols: [String], events: @escaping (WebSocketEvent) -> Void) -> WebSocketConnection {
        let socket = URLSessionWebSocket(queue: queue, events: events)
        socket.open(url, protocols: protocols)
        return socket
    }
}

/// One `URLSessionWebSocketTask`, with its own `URLSession` so the delegate is its own.
/// It gives exactly one of `closed` or `failed`, then nothing more.
final class URLSessionWebSocket: NSObject, WebSocketConnection, URLSessionWebSocketDelegate, @unchecked Sendable {
    private let queue: DispatchQueue
    private let events: (WebSocketEvent) -> Void
    private var session: URLSession?
    private var task: URLSessionWebSocketTask?
    /// Touched only on `queue`.
    private var finished = false

    init(queue: DispatchQueue, events: @escaping (WebSocketEvent) -> Void) {
        self.queue = queue
        self.events = events
    }

    func open(_ url: URL, protocols: [String]) {
        let delegates = OperationQueue()
        delegates.maxConcurrentOperationCount = 1
        let session = URLSession(configuration: .default, delegate: self, delegateQueue: delegates)
        let task = session.webSocketTask(with: url, protocols: protocols)
        self.session = session
        self.task = task
        task.resume()
        receive(on: task)
    }

    private func receive(on task: URLSessionWebSocketTask) {
        task.receive { [weak self] result in
            guard let self else { return }
            switch result {
            case .success(.string(let text)):
                self.deliver(.text(text))
                self.receive(on: task)
            case .success(.data(let data)):
                self.deliver(.binary(data))
                self.receive(on: task)
            case .success:
                self.receive(on: task)
            case .failure:
                break // the delegate says how it ended
            }
        }
    }

    func send(text: String) {
        task?.send(.string(text)) { _ in }
    }

    func send(data: Data) {
        task?.send(.data(data)) { _ in }
    }

    func close(code: UInt16, reason: String) {
        queue.async { self.finished = true }
        task?.cancel(with: URLSessionWebSocketTask.CloseCode(rawValue: Int(code)) ?? .normalClosure, reason: Data(reason.utf8))
        session?.finishTasksAndInvalidate()
    }

    private func deliver(_ event: WebSocketEvent) {
        queue.async {
            guard !self.finished else { return }
            switch event {
            case .closed, .failed:
                self.finished = true
                self.session?.finishTasksAndInvalidate()
            default:
                break
            }
            self.events(event)
        }
    }

    // MARK: URLSessionWebSocketDelegate

    func urlSession(_ session: URLSession, webSocketTask: URLSessionWebSocketTask, didOpenWithProtocol proto: String?) {
        // An empty answer is no answer.
        deliver(.opened(selectedProtocol: proto?.isEmpty == false ? proto : nil))
    }

    func urlSession(_ session: URLSession, webSocketTask: URLSessionWebSocketTask,
                    didCloseWith closeCode: URLSessionWebSocketTask.CloseCode, reason: Data?) {
        deliver(.closed(code: UInt16(clamping: closeCode.rawValue), reason: reason.flatMap { String(data: $0, encoding: .utf8) } ?? ""))
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        // A refusal before the upgrade: its HTTP status, where the platform keeps it (#299 checks it does).
        let status = (task.response as? HTTPURLResponse)?.statusCode
        let refused = status.flatMap { $0 == 101 ? nil : $0 }
        if let error {
            deliver(.failed(httpStatus: refused, why: refused.map { "HTTP \($0)" } ?? error.localizedDescription))
        } else {
            deliver(.closed(code: UInt16(clamping: (task as? URLSessionWebSocketTask)?.closeCode.rawValue ?? 1006), reason: ""))
        }
    }
}

/// The app's clock: `DispatchTime` for now, `DispatchQueue.asyncAfter` for timers, on one queue.
public final class DispatchSessionClock: SessionClock {
    private let queue: DispatchQueue

    public init(queue: DispatchQueue = .main) {
        self.queue = queue
    }

    public var now: TimeInterval { TimeInterval(DispatchTime.now().uptimeNanoseconds) / 1e9 }

    public func after(_ seconds: TimeInterval, _ fire: @escaping () -> Void) -> SessionTimer {
        let item = DispatchWorkItem(block: fire)
        queue.asyncAfter(deadline: .now() + seconds, execute: item)
        return DispatchSessionTimer(item)
    }
}

final class DispatchSessionTimer: SessionTimer {
    private let item: DispatchWorkItem
    init(_ item: DispatchWorkItem) { self.item = item }
    func cancel() { item.cancel() }
}
