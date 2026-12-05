import Security
import XCTest
import PopsRadioKit
@testable import PopsRadio

/// The Radio key in the Keychain (#306), on the simulator: it survives a restart (a new
/// store and RadioKeys reading the same item) and has the access class RFC 0003 needs.
final class KeychainRadioKeyStoreTests: XCTestCase {
    /// A service of its own, so the tests never touch the app's real key.
    let store = KeychainRadioKeyStore(service: "nz.chrisbarlow.popsradio.radio-key.tests")

    override func setUpWithError() throws { try store.delete() }
    override func tearDownWithError() throws { try store.delete() }

    func testTheKeySurvivesARestart() throws {
        let first = try RadioKeys(store: store).publicKey()
        // As after the app restarts: nothing kept in memory, only what the Keychain holds.
        let again = try RadioKeys(store: KeychainRadioKeyStore(service: store.service)).publicKey()
        XCTAssertEqual(again, first)
        XCTAssertEqual(try store.read()?.count, 32)
    }

    func testTheKeyIsThisDeviceOnlyReadableAfterFirstUnlockAndNotSynced() throws {
        _ = try RadioKeys(store: store).key()
        let attributes = try XCTUnwrap(try store.attributes())
        XCTAssertEqual(attributes[kSecAttrAccessible as String] as? String,
                       kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly as String)
        let synced = attributes[kSecAttrSynchronizable as String]
        XCTAssertTrue(synced == nil || (synced as? Bool) == false || (synced as? NSNumber) == 0,
                      "synchronizable: \(String(describing: synced))")
    }

    func testRenewReplacesTheKeptKey() throws {
        let keys = RadioKeys(store: store)
        let old = try keys.publicKey()
        try keys.renew()
        let kept = try RadioKeys(store: KeychainRadioKeyStore(service: store.service)).publicKey()
        XCTAssertNotEqual(kept, old)
        XCTAssertEqual(kept, try keys.publicKey())
    }

    func testDeleteForgetsIt() throws {
        _ = try RadioKeys(store: store).key()
        try store.delete()
        XCTAssertNil(try store.read())
        XCTAssertNoThrow(try store.delete(), "deleting nothing is fine")
    }
}
