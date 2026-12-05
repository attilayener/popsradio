import Foundation

/// A closed Account (#450; RFC 0008; docs/protocol.md "Closed Accounts"; docs/client-behaviour.md
/// "Account closed"): the Radio's connection was closed with the reason `closed`, or a request
/// got 423 `Account closed`. It keeps its key, its Channel list and its Channel, shows CLOSED
/// with `line`, and checks again no sooner than `Retry-After`.
public enum AccountClosed {
    /// The one steady line where the newest Transcript sits: the Portal's words.
    public static let line = "This Account isn't open just now. Ask its Owner."
    /// The wait after a close, which carries no `Retry-After`, in seconds.
    public static let wait: Double = 60
    /// A press checks again at most this often, in seconds.
    public static let pressEvery: Double = 60

    /// How long a 423 says to wait: its `Retry-After`, or `wait` if it has none.
    public static func wait(_ answer: HTTPAnswer) -> Double {
        Double(answer.headers["retry-after"]?.trimmingCharacters(in: .whitespaces) ?? "")
            .flatMap { $0 >= 0 ? $0 : nil } ?? wait
    }
}
