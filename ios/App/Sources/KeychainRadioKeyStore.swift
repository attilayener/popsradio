import Foundation
import Security
import PopsRadioKit

/// The Radio key's seed in the Keychain (#306, docs/protocol.md "The Key Pair"). The Secure
/// Enclave holds only P-256 keys, so the Ed25519 key is a software key kept as a generic
/// password, as Apple's "Storing CryptoKit Keys in the Keychain" does for Curve25519:
///
/// - `kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly`: readable while the phone is locked,
///   so a Push to Talk wake can sign its join, and never restored to another phone;
/// - not synchronizable, so never in iCloud Keychain;
/// - `kSecUseDataProtectionKeychain`, the iOS-style Keychain on every platform.
///
/// Deleting the app loses it, which is a reset.
final class KeychainRadioKeyStore: RadioKeyStore {
    /// The generic password's service and account.
    let service: String
    let account = "radio-key"

    init(service: String = "nz.chrisbarlow.popsradio.radio-key") {
        self.service = service
    }

    struct KeychainError: Error, Equatable {
        let status: OSStatus
    }

    func read() throws -> Data? {
        var query = base
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        var item: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &item)
        if status == errSecItemNotFound { return nil }
        guard status == errSecSuccess else { throw KeychainError(status: status) }
        return item as? Data
    }

    func write(_ seed: Data) throws {
        var add = base
        add[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        add[kSecValueData as String] = seed
        var status = SecItemAdd(add as CFDictionary, nil)
        if status == errSecDuplicateItem {
            let change: [String: Any] = [
                kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
                kSecValueData as String: seed,
            ]
            status = SecItemUpdate(base as CFDictionary, change as CFDictionary)
        }
        guard status == errSecSuccess else { throw KeychainError(status: status) }
    }

    func delete() throws {
        let status = SecItemDelete(base as CFDictionary)
        guard status == errSecSuccess || status == errSecItemNotFound else { throw KeychainError(status: status) }
    }

    /// The kept item's attributes, for the tests to check its access class.
    func attributes() throws -> [String: Any]? {
        var query = base
        query[kSecReturnAttributes as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        var item: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &item)
        if status == errSecItemNotFound { return nil }
        guard status == errSecSuccess else { throw KeychainError(status: status) }
        return item as? [String: Any]
    }

    /// What finds this item: a generic password, this device's only, never synchronized.
    private var base: [String: Any] {
        [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
            kSecAttrSynchronizable as String: false,
            kSecUseDataProtectionKeychain as String: true,
        ]
    }
}
