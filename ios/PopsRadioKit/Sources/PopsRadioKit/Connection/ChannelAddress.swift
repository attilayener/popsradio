import Foundation

/// Where a Radio joins (docs/protocol.md "Connecting"): the Channel service and the shared
/// test token, and either
///
/// - **by reference** (#308), for a paired Radio: the Channel's reference from its Channel
///   list, with no Member name (the service takes the Radio's own). The session signs the
///   URL afresh for each try; or
/// - **by name**, for an iPhone set up for the hack day path: a Channel name and the Member
///   name others see.
public struct ChannelAddress: Hashable, Sendable {
    /// The Channel service, as `wss://host` (or `ws://` for a local `wrangler dev`).
    public var base: URL
    /// The Channel name: joined by, or by reference only shown, since an Admin may rename it.
    public var channel: String
    /// The Member name, by name only; empty by reference.
    public var name: String
    /// TEMPORARY(hack day): shared test token, sent in the query as the protocol says.
    public var token: String
    /// The Channel's reference, exactly as the Channel list gave it; nil to join by name.
    public var ref: String?

    public init(base: URL, channel: String, name: String, token: String) {
        self.base = base
        self.channel = channel
        self.name = name
        self.token = token
    }

    /// By reference. `channelName` is only for the screen.
    public init(base: URL, ref: String, channelName: String, token: String) {
        self.init(base: base, channel: channelName, name: "", token: token)
        self.ref = ref
    }

    /// `wss://<host>/ref/<ref>/ws?token=<token>`, still to be signed; or
    /// `wss://<host>/channel/<channel>/ws?token=<token>&name=<name>`.
    public var url: URL {
        var c = URLComponents(url: base, resolvingAgainstBaseURL: false)!
        if let ref {
            // Sent exactly as given: a reference's characters need no encoding.
            c.percentEncodedPath = "/ref/\(ref)/ws"
            c.percentEncodedQueryItems = [URLQueryItem(name: "token", value: Self.queryEncoded(token))]
            return c.url!
        }
        c.path = "/channel/\(channel)/ws"
        c.percentEncodedQueryItems = [
            URLQueryItem(name: "token", value: Self.queryEncoded(token)),
            URLQueryItem(name: "name", value: Self.queryEncoded(name)),
        ]
        return c.url!
    }

    /// The live Channel service.
    public static let liveService = URL(string: "wss://pops-api.chrisbarlow.nz")!

    /// The Channel service to join: the live one, or a debug override for a local `wrangler dev`.
    /// The token goes wherever this points, so only the live service (over TLS) or this machine
    /// (`localhost`, `127.0.0.1`) is taken, as talk.html's `safeBase` does. Anything else is the live service.
    public static func service(override raw: String?) -> URL {
        guard let raw, let u = URLComponents(string: raw), let host = u.host, let scheme = u.scheme?.lowercased(),
              u.user == nil, u.password == nil, u.query == nil, u.fragment == nil, u.path == "" || u.path == "/"
        else { return liveService }
        let live = host == "pops-api.chrisbarlow.nz" && u.port == nil && (scheme == "https" || scheme == "wss")
        let local = (host == "localhost" || host == "127.0.0.1") && (scheme == "http" || scheme == "ws")
        guard live || local else { return liveService }
        var out = URLComponents()
        out.scheme = live ? "wss" : "ws"
        out.host = host
        out.port = u.port
        return out.url ?? liveService
    }

    /// A Channel name: 1 to 32 of `a-z`, `0-9` and `-`.
    public static func isChannelName(_ s: String) -> Bool {
        (1...32).contains(s.unicodeScalars.count)
            && s.unicodeScalars.allSatisfy { ("a"..."z").contains($0) || ("0"..."9").contains($0) || $0 == "-" }
    }

    /// A Channel's reference: 1 to 64 of `A-Z`, `a-z`, `0-9`, `-` and `_`.
    public static func isReference(_ s: String) -> Bool {
        (1...64).contains(s.unicodeScalars.count)
            && s.unicodeScalars.allSatisfy {
                ("a"..."z").contains($0) || ("A"..."Z").contains($0) || ("0"..."9").contains($0) || $0 == "-" || $0 == "_"
            }
    }

    /// A Member name: 1 to 32 characters (code points, as the service counts), none of them control characters.
    public static func isMemberName(_ s: String) -> Bool {
        (1...32).contains(s.unicodeScalars.count) && !s.unicodeScalars.contains { $0.value < 0x20 || $0.value == 0x7F }
    }

    /// Percent-encoded for a query value (RFC 3986): everything but the unreserved characters.
    private static func queryEncoded(_ s: String) -> String {
        var allowed = CharacterSet.alphanumerics
        allowed.insert(charactersIn: "-._~")
        return s.addingPercentEncoding(withAllowedCharacters: allowed) ?? s
    }
}
