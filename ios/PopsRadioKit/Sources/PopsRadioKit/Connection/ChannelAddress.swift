import Foundation

/// Where a Radio that isn't paired joins: the Channel service, a Channel name, the
/// Member name others see, and the shared test token (docs/protocol.md "Connecting").
public struct ChannelAddress: Hashable, Sendable {
    /// The Channel service, as `wss://host` (or `ws://` for a local `wrangler dev`).
    public var base: URL
    public var channel: String
    public var name: String
    /// TEMPORARY(hack day): shared test token, sent in the query as the protocol says.
    public var token: String

    public init(base: URL, channel: String, name: String, token: String) {
        self.base = base
        self.channel = channel
        self.name = name
        self.token = token
    }

    /// `wss://<host>/channel/<channel>/ws?token=<token>&name=<name>`.
    public var url: URL {
        var c = URLComponents(url: base, resolvingAgainstBaseURL: false)!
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
