import Foundation
import Security
import PopsRadioKit

/// What the settings sheet holds: the Member name, the Channel name, the token and, in a
/// debug build, a local Channel service to use instead of the live one.
struct RadioSettings: Equatable {
    var name = ""
    var channel = ""
    // TEMPORARY(hack day): shared test token. Typed once and kept in the Keychain, never built
    // into the app or committed (#293); it goes when Radios sign their joins (#306).
    var token = ""
    /// Debug builds only: a local `wrangler dev`, such as http://127.0.0.1:8787. Empty for the live service.
    var service = ""
    /// The codec Turns go out in (#303): codec 1, Opus, as the spec says a Radio SHOULD send,
    /// unless switched to codec 0 here. Every Radio plays both.
    var sendCodec: Codec = .opus

    var isComplete: Bool {
        ChannelAddress.isMemberName(name) && ChannelAddress.isChannelName(channel) && !token.isEmpty
    }

    var address: ChannelAddress {
        ChannelAddress(base: ChannelAddress.service(override: service), channel: channel, name: name, token: token)
    }
}

enum SettingsStore {
    private static let defaults = UserDefaults.standard

    /// The saved settings. In a debug build, POPSRADIO_NAME, POPSRADIO_CHANNEL, POPSRADIO_TOKEN and
    /// POPSRADIO_SERVICE in the environment win for this run without being saved (CI sets them, #299),
    /// and so does POPSRADIO_CODEC, 1 or 0 (#303).
    static func load() -> RadioSettings {
        var s = RadioSettings(
            name: defaults.string(forKey: "name") ?? "",
            channel: defaults.string(forKey: "channel") ?? "",
            token: TokenKeychain.read() ?? "",
            service: defaults.string(forKey: "service") ?? "",
            sendCodec: Codec(setting: defaults.string(forKey: "codec")) ?? .opus
        )
        #if DEBUG
        let env = ProcessInfo.processInfo.environment
        if let v = env["POPSRADIO_NAME"] { s.name = v }
        if let v = env["POPSRADIO_CHANNEL"] { s.channel = v }
        if let v = env["POPSRADIO_TOKEN"] { s.token = v }
        if let v = env["POPSRADIO_SERVICE"] { s.service = v }
        if let v = Codec(setting: env["POPSRADIO_CODEC"]) { s.sendCodec = v }
        #else
        s.service = ""
        #endif
        return s
    }

    /// The reference of the Channel a paired iPhone was last on, joined first while it's listed (#308).
    static func lastChannel() -> String? {
        defaults.string(forKey: "channelRef")
    }

    static func saveLastChannel(_ ref: String) {
        defaults.set(ref, forKey: "channelRef")
    }

    static func save(_ s: RadioSettings) {
        defaults.set(s.name, forKey: "name")
        defaults.set(s.channel, forKey: "channel")
        defaults.set(s.service, forKey: "service")
        defaults.set(String(s.sendCodec.rawValue), forKey: "codec")
        TokenKeychain.write(s.token)
    }
}

// TEMPORARY(hack day): shared test token, until Radios sign their joins (#306).
/// The shared test token, in the Keychain: this device only, readable after the first unlock.
enum TokenKeychain {
    private static let query: [String: Any] = [
        kSecClass as String: kSecClassGenericPassword,
        kSecAttrService as String: "nz.chrisbarlow.popsradio",
        kSecAttrAccount as String: "test-token",
    ]

    static func read() -> String? {
        var q = query
        q[kSecReturnData as String] = true
        q[kSecMatchLimit as String] = kSecMatchLimitOne
        var out: CFTypeRef?
        guard SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess, let data = out as? Data else { return nil }
        return String(data: data, encoding: .utf8)
    }

    /// Stores `token`, or removes it when empty. Returns the Keychain's status.
    @discardableResult
    static func write(_ token: String) -> OSStatus {
        SecItemDelete(query as CFDictionary)
        guard !token.isEmpty else { return errSecSuccess }
        var q = query
        q[kSecValueData as String] = Data(token.utf8)
        q[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        return SecItemAdd(q as CFDictionary, nil)
    }
}
