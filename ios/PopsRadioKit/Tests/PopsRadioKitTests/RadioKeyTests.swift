import Foundation
import XCTest
@testable import PopsRadioKit
#if canImport(CryptoKit)
import CryptoKit
#else
import Crypto
#endif

/// The Radio key (docs/protocol.md, "The Key Pair"): made the first time with none,
/// kept in the store, and replaced, never reused, when the service removes it.
final class RadioKeyTests: XCTestCase {
    func testTheFirstKeyIsMadeAndKept() throws {
        let store = InMemoryRadioKeyStore()
        XCTAssertNil(try store.read())
        let key = try RadioKeys(store: store).key()
        XCTAssertEqual(try store.read(), key.rawRepresentation)
        XCTAssertEqual(try store.read()?.count, 32)
    }

    func testAKeptKeyIsUsedAgainAfterARestart() throws {
        let store = InMemoryRadioKeyStore()
        let first = try RadioKeys(store: store).key()
        let again = try RadioKeys(store: store).key() // a new RadioKeys, as after the app restarts
        XCTAssertEqual(again.rawRepresentation, first.rawRepresentation)
    }

    func testRenewForgetsTheKeyAndMakesANewOne() throws {
        let store = InMemoryRadioKeyStore()
        let keys = RadioKeys(store: store)
        let old = try keys.key()
        let new = try keys.renew()
        XCTAssertNotEqual(new.rawRepresentation, old.rawRepresentation)
        XCTAssertEqual(try store.read(), new.rawRepresentation)
        XCTAssertEqual(try keys.key().rawRepresentation, new.rawRepresentation)
        XCTAssertEqual(store.deletes, 1, "the old key is deleted, not just overwritten")
    }

    func testThePublicKeyIsFortyThreeCharactersOfBase64URL() throws {
        let pub = try RadioKeys(store: InMemoryRadioKeyStore()).publicKey()
        XCTAssertEqual(pub.count, 43)
        XCTAssertNil(pub.firstIndex { "+/=".contains($0) })
    }

    func testAStoredSeedOfTheWrongLengthIsReplaced() throws {
        let store = InMemoryRadioKeyStore(seed: Data([1, 2, 3]))
        let key = try RadioKeys(store: store).key()
        XCTAssertEqual(try store.read(), key.rawRepresentation)
        XCTAssertEqual(key.rawRepresentation.count, 32)
    }
}
