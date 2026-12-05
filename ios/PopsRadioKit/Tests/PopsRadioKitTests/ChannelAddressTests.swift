import XCTest
@testable import PopsRadioKit

/// The name URL (docs/protocol.md "Connecting") and where the token may go.
final class ChannelAddressTests: XCTestCase {
    func testTheNameAndTokenArePercentEncoded() {
        let a = ChannelAddress(base: ChannelAddress.liveService, channel: "kitchen", name: "Pop's R&D=1", token: "a+b/c")
        XCTAssertEqual(a.url.absoluteString, "wss://pops-api.chrisbarlow.nz/channel/kitchen/ws?token=a%2Bb%2Fc&name=Pop%27s%20R%26D%3D1")
    }

    func testTheLiveServiceIsTheDefault() {
        XCTAssertEqual(ChannelAddress.service(override: nil).absoluteString, "wss://pops-api.chrisbarlow.nz")
        XCTAssertEqual(ChannelAddress.service(override: "").absoluteString, "wss://pops-api.chrisbarlow.nz")
    }

    func testALocalWranglerDevIsAllowed() {
        XCTAssertEqual(ChannelAddress.service(override: "http://127.0.0.1:8787").absoluteString, "ws://127.0.0.1:8787")
        XCTAssertEqual(ChannelAddress.service(override: "ws://localhost:8787/").absoluteString, "ws://localhost:8787")
        XCTAssertEqual(ChannelAddress.service(override: "https://pops-api.chrisbarlow.nz").absoluteString, "wss://pops-api.chrisbarlow.nz")
    }

    func testTheTokenGoesNowhereElse() {
        // The token goes wherever this points, so anything else gets the live service, as talk.html does.
        for other in ["wss://evil.example", "http://pops-api.chrisbarlow.nz", "ws://127.0.0.1:8787/x", "https://pops-api.chrisbarlow.nz:444", "nonsense"] {
            XCTAssertEqual(ChannelAddress.service(override: other), ChannelAddress.liveService, other)
        }
    }

    func testChannelAndMemberNamesFollowTheSpec() {
        XCTAssertTrue(ChannelAddress.isChannelName("kitchen-2"))
        XCTAssertFalse(ChannelAddress.isChannelName("Kitchen"))
        XCTAssertFalse(ChannelAddress.isChannelName(""))
        XCTAssertFalse(ChannelAddress.isChannelName(String(repeating: "a", count: 33)))
        XCTAssertTrue(ChannelAddress.isMemberName("Pop"))
        XCTAssertTrue(ChannelAddress.isMemberName(String(repeating: "é", count: 32)))
        XCTAssertFalse(ChannelAddress.isMemberName(""))
        XCTAssertFalse(ChannelAddress.isMemberName(String(repeating: "a", count: 33)))
    }
}
