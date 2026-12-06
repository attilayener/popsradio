import XCTest
@testable import PopsRadioKit

/// The subprotocol rule (docs/protocol.md, "Subprotocol"): what the Radio offers, and
/// when the service's answer or `joined`'s `v` fails the connection.
final class SubprotocolTests: XCTestCase {
    func testOffersOverlineV1() {
        XCTAssertEqual(Subprotocol.offered, ["overline.v1"])
        XCTAssertEqual(Subprotocol.headerName, "Sec-WebSocket-Protocol")
    }

    func testTheServiceSelectingWhatWasOfferedAgreesThatVersion() {
        XCTAssertEqual(Subprotocol.check(selected: "overline.v1"), .agreed(version: 1, selected: "overline.v1"))
    }

    func testNoSubprotocolBackLeavesTheVersionToJoined() {
        XCTAssertEqual(Subprotocol.check(selected: nil), .agreed(version: 1, selected: nil))
    }

    func testASubprotocolNotOfferedFailsTheConnection() {
        for answer in ["overline.v2", "overline.v9", "chat", "", "Overline.v1"] {
            guard case .failed = Subprotocol.check(selected: answer) else {
                return XCTFail("\(answer) should fail")
            }
        }
    }

    func testJoinedWithTheSelectedVersionIsFine() {
        let agreed = Subprotocol.check(selected: "overline.v1")
        XCTAssertNil(Subprotocol.check(joinedVersion: 1, against: agreed))
        XCTAssertNil(Subprotocol.check(joinedVersion: 1, against: Subprotocol.check(selected: nil)))
    }

    func testJoinedWithAnotherVersionClosesWithProtocolError() throws {
        let failure = try XCTUnwrap(Subprotocol.check(joinedVersion: 2, against: .agreed(version: 1, selected: "overline.v1")))
        XCTAssertEqual(failure.closeCode, 1002)
        XCTAssertEqual(Subprotocol.protocolError, 1002)
        XCTAssertTrue(failure.reason.contains("2"), failure.reason)
    }

    func testJoinedWithNoVersionClosesWithProtocolError() throws {
        // Even when the service sent no subprotocol: then joined's v says the version, and it must be ours.
        let failure = try XCTUnwrap(Subprotocol.check(joinedVersion: nil, against: .agreed(version: 1, selected: nil)))
        XCTAssertEqual(failure.closeCode, 1002)
    }

    func testJoinedOnAFailedConnectionFails() {
        XCTAssertNotNil(Subprotocol.check(joinedVersion: 1, against: .failed("overline.v9 wasn't offered")))
    }

    func testChecksAJoinedMessageAsItCameOffTheWire() throws {
        guard case .joined(let joined) = ServiceMessage.decode(#"{"t":"joined","v":2,"you":1}"#) else { return XCTFail() }
        XCTAssertNotNil(Subprotocol.check(joined: joined, against: Subprotocol.check(selected: "overline.v1")))
    }

    func testAJoinedWithTheWrongVersionAndNoYouIsStillCaught() {
        // Not dropped as malformed before the version is checked.
        guard case .joined(let joined) = ServiceMessage.decode(#"{"t":"joined","v":2}"#) else { return XCTFail() }
        XCTAssertEqual(Subprotocol.check(joined: joined, against: Subprotocol.check(selected: "overline.v1"))?.closeCode, 1002)
    }

    func testAJoinedWithoutYouClosesWithProtocolError() throws {
        guard case .joined(let joined) = ServiceMessage.decode(#"{"t":"joined","v":1,"you":"me"}"#) else { return XCTFail() }
        let failure = try XCTUnwrap(Subprotocol.check(joined: joined, against: Subprotocol.check(selected: "overline.v1")))
        XCTAssertEqual(failure.closeCode, 1002)
    }

    func testAGoodJoinedPasses() {
        guard case .joined(let joined) = ServiceMessage.decode(#"{"t":"joined","v":1,"you":3}"#) else { return XCTFail() }
        XCTAssertNil(Subprotocol.check(joined: joined, against: Subprotocol.check(selected: "overline.v1")))
    }
}
