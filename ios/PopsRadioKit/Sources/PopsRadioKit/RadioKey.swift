import Foundation
#if canImport(CryptoKit)
import CryptoKit
#else
import Crypto
#endif

/// Where the Radio key's 32-byte seed is kept (docs/protocol.md, "The Key Pair"). The app
/// keeps it in the Keychain, this device only; tests keep it in memory.
public protocol RadioKeyStore: AnyObject {
    /// The kept seed, or nil if there is none.
    func read() throws -> Data?
    /// Keeps `seed`, in place of any kept before.
    func write(_ seed: Data) throws
    /// Forgets the kept seed, if there is one.
    func delete() throws
}

/// A RadioKeyStore in memory: for tests and previews. Forgotten when the app ends.
public final class InMemoryRadioKeyStore: RadioKeyStore, @unchecked Sendable {
    private var seed: Data?
    private var deleteCount = 0
    private let lock = NSLock()

    /// How many times `delete` was called: a test checks the old key is deleted, not overwritten.
    public var deletes: Int { lock.withLock { deleteCount } }

    public init(seed: Data? = nil) { self.seed = seed }

    public func read() throws -> Data? { lock.withLock { seed } }
    public func write(_ seed: Data) throws { lock.withLock { self.seed = seed } }
    public func delete() throws { lock.withLock { seed = nil; deleteCount += 1 } }
}

/// The Radio's Ed25519 key pair, kept in a RadioKeyStore. Made the first time it is asked
/// for with none kept; made afresh, and the old one forgotten, by `renew` (a 410 from the
/// service, or signing out). A removed key is never used again.
public final class RadioKeys: @unchecked Sendable {
    private let store: RadioKeyStore
    private let lock = NSLock()
    private var cached: Curve25519.Signing.PrivateKey?

    public init(store: RadioKeyStore) { self.store = store }

    /// The key: the kept one, or a new one, kept now.
    public func key() throws -> Curve25519.Signing.PrivateKey {
        try lock.withLock {
            if let cached { return cached }
            if let seed = try store.read(), let kept = try? Curve25519.Signing.PrivateKey(rawRepresentation: seed) {
                cached = kept
                return kept
            }
            return try make()
        }
    }

    /// Forgets the key and makes a new one: the service answered 410.
    @discardableResult
    public func renew() throws -> Curve25519.Signing.PrivateKey {
        try lock.withLock {
            cached = nil
            try store.delete()
            return try make()
        }
    }

    /// The public key as it goes on the wire: 32 bytes in base64url, 43 characters.
    public func publicKey() throws -> String {
        Base64URL.encode(try key().publicKey.rawRepresentation)
    }

    private func make() throws -> Curve25519.Signing.PrivateKey {
        let key = Curve25519.Signing.PrivateKey()
        try store.write(key.rawRepresentation)
        cached = key
        return key
    }
}
