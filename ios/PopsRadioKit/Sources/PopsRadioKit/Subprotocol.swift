/// The WebSocket subprotocol that agrees the connection's Overline version
/// (docs/protocol.md, "Subprotocol"). Pure functions: the connection (#299) offers
/// `offered`, checks the 101's answer with `check(selected:)`, then `joined`'s `v` with
/// `check(joined:against:)`, and closes with `protocolError` and reconnects on a failure.
public enum Subprotocol {
    /// What this Radio sends in `Sec-WebSocket-Protocol`, newest first.
    public static let offered = [prefix + String(Overline.version)]

    private static let prefix = "overline.v"

    /// The HTTP header that carries the offer and the service's selection.
    public static let headerName = "Sec-WebSocket-Protocol"

    /// The WebSocket close code for a protocol error, used when `joined`'s `v` disagrees.
    public static let protocolError: UInt16 = 1002

    public enum Agreement: Hashable, Sendable {
        /// The connection speaks `version`. `selected` is what the 101 carried, or nil for nothing.
        case agreed(version: Int, selected: String?)
        /// The service selected something this Radio didn't offer: fail the connection (RFC 6455, Section 4.1).
        case failed(String)
    }

    /// Why the connection must close, and with what code.
    public struct Failure: Hashable, Sendable, Error {
        public var closeCode: UInt16
        public var reason: String
    }

    /// The service's `Sec-WebSocket-Protocol` answer in the 101, or nil if it sent none.
    /// No answer is not a failure: `joined`'s `v` then says the version, and it must be ours.
    public static func check(selected: String?) -> Agreement {
        guard let selected else { return .agreed(version: Int(Overline.version), selected: nil) }
        guard offered.contains(selected), let version = Int(selected.dropFirst(prefix.count)) else {
            return .failed("the service selected \"\(selected)\", but this Radio offered \(offered.joined(separator: ", "))")
        }
        return .agreed(version: version, selected: selected)
    }

    /// Nil if `joined`'s `v` is the agreed version; otherwise close with 1002, log, and reconnect with backoff.
    public static func check(joinedVersion v: Int?, against agreement: Agreement) -> Failure? {
        guard case .agreed(let version, let selected) = agreement else {
            return Failure(closeCode: protocolError, reason: "joined on a connection whose subprotocol failed")
        }
        let said = selected.map { "the service selected \($0)" } ?? "this Radio offered only \(offered.joined(separator: ", "))"
        guard let v else { return Failure(closeCode: protocolError, reason: "joined has no integer v, but \(said)") }
        guard v == version else { return Failure(closeCode: protocolError, reason: "joined has v \(v), but \(said)") }
        return nil
    }

    /// `check(joinedVersion:against:)`, and a `joined` without this Radio's sender id is a
    /// service fault too: the Radio can't take part without it, so it closes the same way.
    public static func check(joined: Joined, against agreement: Agreement) -> Failure? {
        if let failure = check(joinedVersion: joined.v, against: agreement) { return failure }
        guard joined.you != nil else { return Failure(closeCode: protocolError, reason: "joined has no sender id in you") }
        return nil
    }
}
