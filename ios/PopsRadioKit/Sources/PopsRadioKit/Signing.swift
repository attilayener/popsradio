import Foundation
#if canImport(CryptoKit)
import CryptoKit
#else
import Crypto
#endif

/// Base64url without padding (Section 5 of RFC 4648), as every key, nonce, hash and
/// signature on the wire is.
public enum Base64URL {
    public static func encode(_ data: Data) -> String {
        data.base64EncodedString()
            .replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
    }

    /// The bytes of `text`, or nil if it isn't base64url.
    public static func decode(_ text: String) -> Data? {
        var base64 = text.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
        base64 += String(repeating: "=", count: (4 - base64.count % 4) % 4)
        return Data(base64Encoded: base64)
    }
}

/// A request signed with the Radio key (docs/protocol.md, "Signing a Request").
public struct SignedRequest: Equatable, Sendable {
    /// The URL to send: the one given, with `key`, `ts` and `nonce` on the end of its
    /// query, then `sig`, last.
    public let url: String
    /// The five lines that were signed.
    public let signedText: String
    /// The signature, base64url: 86 characters.
    public let sig: String
}

/// Signs requests the way docs/protocol.md "Signing a Request" says, as the R1's
/// SignedUrl does: pure, so the spec's test vector checks it.
public enum RequestSigner {
    /// `url` (`scheme://host/path?query`, exactly as it will be sent) signed with `key` at
    /// `ts` (milliseconds since 1970) with `nonce` (16 random bytes). `body` is nil for none.
    public static func sign(
        method: String, url: String, body: Data?,
        key: Curve25519.Signing.PrivateKey, ts: Int64, nonce: Data = newNonce()
    ) throws -> SignedRequest {
        var (noQuery, query) = split(url)
        if path(of: noQuery) == nil { noQuery += "/" } // "https://host" is sent as "https://host/"
        let signedQuery = (query.map { $0 + "&" } ?? "")
            + "key=\(Base64URL.encode(key.publicKey.rawRepresentation))&ts=\(ts)&nonce=\(Base64URL.encode(nonce))"
        let text = signedText(method: method, path: path(of: noQuery) ?? "/", query: signedQuery, body: body)
        let sig = Base64URL.encode(Data(try key.signature(for: Data(text.utf8))))
        return SignedRequest(url: noQuery + "?" + signedQuery + "&sig=" + sig, signedText: text, sig: sig)
    }

    /// The signed text: five lines joined by a line feed, with none at the end.
    public static func signedText(method: String, path: String, query: String, body: Data?) -> String {
        ["overline-v1", method.uppercased(), path, query, bodyHash(body)].joined(separator: "\n")
    }

    /// SHA-256 of the body, base64url; of no bytes when there is no body.
    public static func bodyHash(_ body: Data?) -> String {
        Base64URL.encode(Data(SHA256.hash(data: body ?? Data())))
    }

    /// 16 random bytes, new for every request.
    public static func newNonce() -> Data {
        var random = SystemRandomNumberGenerator()
        return Data((0..<16).map { _ in UInt8.random(in: .min ... .max, using: &random) })
    }

    /// The URL before the `?`, and the query after it (nil if there's no `?`).
    private static func split(_ url: String) -> (String, String?) {
        guard let mark = url.firstIndex(of: "?") else { return (url, nil) }
        return (String(url[..<mark]), String(url[url.index(after: mark)...]))
    }

    /// The path of `scheme://host[:port]/path`, exactly as sent; nil if there is none.
    private static func path(of noQuery: String) -> String? {
        let afterScheme = noQuery.range(of: "://")?.upperBound ?? noQuery.startIndex
        guard let slash = noQuery[afterScheme...].firstIndex(of: "/") else { return nil }
        return String(noQuery[slash...])
    }
}
