import XCTest
import PopsRadioKit
@testable import PopsRadio

/// Runs inside the app on the simulator: the token's Keychain item, and the settings rules (#299).
final class RadioSettingsTests: XCTestCase {
    override func tearDown() {
        TokenKeychain.write("")
    }

    func testTheTokenRoundTripsThroughTheKeychain() throws {
        let status = TokenKeychain.write("not-a-real-token")
        if status == errSecMissingEntitlement {
            throw XCTSkip("This unsigned simulator build has no Keychain entitlement (\(status))")
        }
        XCTAssertEqual(status, errSecSuccess)
        XCTAssertEqual(TokenKeychain.read(), "not-a-real-token")
        TokenKeychain.write("another")
        XCTAssertEqual(TokenKeychain.read(), "another")
        TokenKeychain.write("")
        XCTAssertNil(TokenKeychain.read())
    }

    func testSettingsAreCompleteWithANameAChannelAndAToken() {
        var s = RadioSettings(name: "Pop", channel: "kitchen", token: "t", service: "")
        XCTAssertTrue(s.isComplete)
        XCTAssertEqual(s.address.url.host, "pops-api.chrisbarlow.nz")
        s.channel = "Kitchen"
        XCTAssertFalse(s.isComplete)
        s.channel = "kitchen"
        s.token = ""
        XCTAssertFalse(s.isComplete)
    }

    func testTurnsGoAsOpusUnlessSwitchedToCodec0() {
        XCTAssertEqual(RadioSettings().sendCodec, .opus, "codec 1 by default (#303)")
        var s = RadioSettings(name: "Pop", channel: "kitchen", token: "t", service: "")
        s.sendCodec = .pcm16
        XCTAssertTrue(s.isComplete)
    }

    func testALocalServiceCanBeChosen() {
        let s = RadioSettings(name: "Pop", channel: "kitchen", token: "t", service: "http://127.0.0.1:8787")
        XCTAssertEqual(s.address.url.absoluteString.hasPrefix("ws://127.0.0.1:8787/channel/kitchen/ws?"), true)
    }

    func testItMayJoinALocalServiceOverWs() {
        let ats = Bundle.main.object(forInfoDictionaryKey: "NSAppTransportSecurity") as? [String: Any]
        XCTAssertEqual(ats?["NSAllowsLocalNetworking"] as? Bool, true)
    }
}
