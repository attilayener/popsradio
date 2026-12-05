import XCTest
@testable import PopsRadioKit

/// The session on a real `URLSessionWebSocketTask` against a running Channel service, such as
/// `wrangler dev --local` (CI's macOS job starts one, #299). Skipped unless the environment says
/// where: POPSRADIO_LIVE_BASE (http://127.0.0.1:8787), POPSRADIO_LIVE_TOKEN (the test token,
/// never printed) and POPSRADIO_LIVE_CHANNEL (a Channel that exists there).
final class LiveChannelTests: XCTestCase {
    struct Live {
        var base: URL
        var token: String
        var channel: String
    }

    func live() throws -> Live {
        let env = ProcessInfo.processInfo.environment
        guard let base = env["POPSRADIO_LIVE_BASE"], let token = env["POPSRADIO_LIVE_TOKEN"], let channel = env["POPSRADIO_LIVE_CHANNEL"],
              !base.isEmpty, !token.isEmpty, !channel.isEmpty
        else { throw XCTSkip("No Channel service: set POPSRADIO_LIVE_BASE, POPSRADIO_LIVE_TOKEN and POPSRADIO_LIVE_CHANNEL") }
        return Live(base: ChannelAddress.service(override: base), token: token, channel: channel)
    }

    func radio(_ live: Live, name: String, token: String? = nil, channel: String? = nil) -> ChannelSession {
        let address = ChannelAddress(base: live.base, channel: channel ?? live.channel, name: name, token: token ?? live.token)
        return ChannelSession(address: address, connector: URLSessionWebSocketConnector(), clock: DispatchSessionClock())
    }

    /// Waits, running the main queue, until `done` holds or 10 s pass.
    func waitUntil(_ what: String, _ done: @escaping () -> Bool) {
        let end = Date().addingTimeInterval(10)
        while !done() && Date() < end { RunLoop.main.run(until: Date().addingTimeInterval(0.05)) }
        XCTAssertTrue(done(), "timed out waiting until \(what)")
    }

    func testJoinsAndSeesASecondMemberComeAndGo() throws {
        let live = try live()
        let a = radio(live, name: "iOS A")
        var heard: [ServiceMessage] = []
        a.onMessage = { heard.append($0) }
        a.start()
        waitUntil("A is joined") { a.state == .onChannel }
        XCTAssertTrue(heard.contains { if case .joined = $0 { return true } else { return false } }, "saw joined")
        XCTAssertTrue(a.members.contains { $0.name == "iOS A" })

        let b = radio(live, name: "iOS B")
        b.start()
        waitUntil("B is joined") { b.state == .onChannel }
        waitUntil("A sees B come on") { a.members.contains { $0.name == "iOS B" } }
        XCTAssertTrue(heard.contains(.member(Member(id: b.you ?? 0, name: "iOS B"), present: true)), "saw B's member")
        XCTAssertEqual(Set(b.members.map(\.name)).isSuperset(of: ["iOS A", "iOS B"]), true)

        b.stop()
        waitUntil("A sees B go off") { !a.members.contains { $0.name == "iOS B" } }
        a.stop()
    }

    /// RFC 0003's 403 and 410 on a join need the refusal's status: #299 asks whether
    /// `URLSessionWebSocketTask` lets it be read. A wrong token is a 401.
    func testAWrongTokenIsReadAsA401AndEndsIt() throws {
        let live = try live()
        let r = radio(live, name: "iOS C", token: "not-the-token")
        r.start()
        waitUntil("refused") { r.state != .connecting }
        XCTAssertEqual(r.state, .closed(.wrongToken))
        r.stop()
    }

    func testNoSuchChannelEndsIt() throws {
        let live = try live()
        let r = radio(live, name: "iOS D", channel: "no-such-channel-299")
        r.start()
        waitUntil("refused") { r.state != .connecting }
        XCTAssertEqual(r.state, .closed(.noSuchChannel))
        r.stop()
    }
}
