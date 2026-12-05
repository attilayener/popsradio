import XCTest
@testable import PopsRadioKit

/// A paired Radio's join (#308; docs/protocol.md "Connecting"): by the Channel's reference,
/// signed afresh for every try, with no `name`, and what each refusal before the upgrade
/// and each closing reason means.
final class JoinByReferenceTests: XCTestCase {
    var connector: FakeConnector!
    var clock: FakeClock!
    var signed = 0

    override func setUp() {
        connector = FakeConnector()
        clock = FakeClock()
        signed = 0
    }

    let base = URL(string: "wss://pops-api.chrisbarlow.nz")!

    /// Signs by adding `sig=<n>`, counting, so each try's signature can be told apart.
    func session(ref: String = "3f9c0a1e5b7d4c2a", name: String = "kitchen") -> ChannelSession {
        let address = ChannelAddress(base: base, ref: ref, channelName: name, token: "t0k")
        return ChannelSession(address: address, connector: connector, clock: clock, jitter: { 0 },
                              sign: { [unowned self] url in
                                  signed += 1
                                  return URL(string: url.absoluteString + "&sig=\(signed)")
                              })
    }

    func testTheReferenceUrlCarriesTheTokenAndNoName() {
        let a = ChannelAddress(base: base, ref: "a01b-6c_2d", channelName: "family", token: "a+b")
        XCTAssertEqual(a.url.absoluteString, "wss://pops-api.chrisbarlow.nz/ref/a01b-6c_2d/ws?token=a%2Bb")
        XCTAssertEqual(a.channel, "family", "the name to show")
        XCTAssertEqual(a.ref, "a01b-6c_2d")
    }

    func testAReferenceFollowsTheSpecsRule() {
        XCTAssertTrue(ChannelAddress.isReference("3f9c0a1e5b7d4c2a9e8f1b6d0c4a7e21"))
        XCTAssertTrue(ChannelAddress.isReference("A-b_9"))
        XCTAssertFalse(ChannelAddress.isReference(""))
        XCTAssertFalse(ChannelAddress.isReference("a/b"))
        XCTAssertFalse(ChannelAddress.isReference("a.b"))
        XCTAssertFalse(ChannelAddress.isReference(String(repeating: "a", count: 65)))
    }

    func testEachTryIsSignedAfresh() {
        let s = session()
        s.start()
        XCTAssertEqual(connector.last.url.absoluteString, "wss://pops-api.chrisbarlow.nz/ref/3f9c0a1e5b7d4c2a/ws?token=t0k&sig=1")
        connector.last.refuse(nil)
        clock.advance(by: 1)
        XCTAssertEqual(connector.sockets.count, 2)
        XCTAssertEqual(connector.last.url.absoluteString, "wss://pops-api.chrisbarlow.nz/ref/3f9c0a1e5b7d4c2a/ws?token=t0k&sig=2")
    }

    func testA401ByReferenceIsTriedAgainSignedAfreshNotAWrongToken() {
        let s = session()
        s.start()
        connector.last.refuse(401)
        XCTAssertEqual(s.state, .reconnecting, "a signature problem, such as the clock: try again")
        clock.advance(by: 1)
        XCTAssertEqual(connector.sockets.count, 2)
    }

    func testRefusalsByReference() {
        let cases: [(Int, ChannelSession.Refusal)] = [(403, .notPaired), (404, .noSuchChannel), (400, .noSuchChannel), (410, .removed)]
        for (status, refusal) in cases {
            let s = session()
            var closed: [ChannelSession.Refusal] = []
            s.onClosed = { closed.append($0) }
            s.start()
            connector.last.refuse(status)
            XCTAssertEqual(s.state, .closed(refusal), "\(status)")
            XCTAssertEqual(closed, [refusal], "\(status)")
        }
    }

    func testClosingReasons() {
        let cases: [(String, ChannelSession.Refusal)] = [("archived", .channelGone), ("deleted", .channelGone), ("removed", .removed)]
        for (reason, refusal) in cases {
            let s = session()
            var closed: [ChannelSession.Refusal] = []
            s.onClosed = { closed.append($0) }
            s.start()
            connector.last.open()
            connector.last.join()
            connector.last.drop(code: 1000, reason: reason)
            XCTAssertEqual(s.state, .closed(refusal), reason)
            XCTAssertEqual(closed, [refusal], reason)
        }
    }

    func testAChannelsMessageIsPassedOnForTheListToBeFetched() {
        let s = session()
        var told = 0
        s.onChannelsChanged = { told += 1 }
        s.start()
        connector.last.open()
        connector.last.join()
        connector.last.say(#"{"t":"channels"}"#)
        XCTAssertEqual(told, 1)
        XCTAssertEqual(s.state, .onChannel, "the service doesn't close it: the Radio leaves by itself")
    }

    func testASignerThatFailsIsTriedAgainLater() {
        let address = ChannelAddress(base: base, ref: "abc", channelName: "kitchen", token: "t0k")
        var tries = 0
        let s = ChannelSession(address: address, connector: connector, clock: clock, jitter: { 0 },
                               sign: { url in tries += 1; return tries == 1 ? nil : url })
        s.start()
        XCTAssertEqual(connector.sockets.count, 0, "nothing opened unsigned")
        XCTAssertEqual(s.state, .reconnecting)
        clock.advance(by: 1)
        XCTAssertEqual(connector.sockets.count, 1)
    }

    func testByNameA401IsStillTheWrongToken() {
        let address = ChannelAddress(base: base, channel: "kitchen", name: "Pop", token: "bad")
        let s = ChannelSession(address: address, connector: connector, clock: clock)
        s.start()
        connector.last.refuse(401)
        XCTAssertEqual(s.state, .closed(.wrongToken))
    }

    /// By reference, the Channel list does the checking (ChannelsController), so the session waits.
    func testAClosedAccountEndsItAndLeavesTheCheckingToTheList() {
        let closes: [(FakeSocket) -> Void] = [{ $0.drop(code: 1000, reason: "closed") }, { $0.refuse(423) }]
        for close in closes {
            connector = FakeConnector()
            let s = session()
            s.start()
            close(connector.last)
            XCTAssertEqual(s.state, .closed(.accountClosed))
            XCTAssertEqual(s.screen, .closed(.accountClosed))
            clock.advance(by: 600)
            XCTAssertEqual(connector.sockets.count, 1)
        }
    }
}
