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

    /// A Turn through the real service (#300): A holds the button for 1 s with a tone for the
    /// microphone, and B hears every Frame of it, in order from seq 0, then `end`.
    func testATurnReachesAnotherMember() throws {
        let live = try live()
        let a = radio(live, name: "iOS Talker")
        let b = radio(live, name: "iOS Listener")
        let now = { ProcessInfo.processInfo.systemUptime }
        let talk = TalkController(capture: ToneCapture(clock: DispatchSessionClock(), now: now), sink: a, now: now)
        a.onMessage = { talk.heard($0) }
        var heard: [Frame] = []
        var ended = false
        b.onFrame = { heard.append($0) }
        b.onMessage = { if case .end = $0 { ended = true } }
        a.start()
        b.start()
        waitUntil("both are joined") { a.state == .onChannel && b.state == .onChannel }

        talk.press()
        waitUntil("granted") { talk.floor.state == .talking }
        let held = Date().addingTimeInterval(1)
        while Date() < held { RunLoop.main.run(until: Date().addingTimeInterval(0.02)) }
        talk.release()
        waitUntil("B hears the end") { ended }

        XCTAssertEqual(heard.map(\.header.seq), (0..<UInt16(heard.count)).map { $0 }, "every Frame, in order from 0")
        XCTAssertEqual(Set(heard.map(\.header.sender)), [a.you!])
        // Codec 1 by default (#303): 60-byte packets that B decodes back to the tone.
        XCTAssertEqual(Set(heard.map(\.header.codec)), [.opus])
        XCTAssertEqual(Set(heard.map(\.payload.count)), [60])
        let decoder = HeardFrames()
        let pcm = heard.flatMap { decoder.decode($0) }.flatMap { a in
            stride(from: 0, to: a.pcm.count, by: 2).map { Int16(bitPattern: UInt16(a.pcm[$0]) | UInt16(a.pcm[$0 + 1]) << 8) }
        }
        XCTAssertEqual(pcm.count, heard.count * Codec1.frameSamples)
        XCTAssertEqual(Codec1Tests.pitch(pcm[(pcm.count / 2)...]), 440, accuracy: 5)
        // About a second held, less the tone's 0.1 s start-up, plus the wait for granted.
        XCTAssertGreaterThan(heard.count, 40)
        XCTAssertLessThan(heard.count, 60)
        XCTAssertNotNil(talk.micStartup)
        a.stop()
        b.stop()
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
