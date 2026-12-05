import XCTest
@testable import PopsRadioKit

/// Transcripts through a running Channel service (#304), as `LiveChannelTests` join one: a tone
/// Turn from A is posted to `/transcribe` by name, and A and B both get its `transcript`. Under
/// `wrangler dev --local` the words are FAKE_TRANSCRIPT's; set POPSRADIO_LIVE_TRANSCRIPT to them
/// to check the text too. Skipped without the POPSRADIO_LIVE_ variables.
@MainActor
final class LiveTranscriptsTests: XCTestCase {
    func waitUntil(_ what: String, seconds: Double = 15, _ done: @escaping () -> Bool) {
        let end = Date().addingTimeInterval(seconds)
        while !done() && Date() < end { RunLoop.main.run(until: Date().addingTimeInterval(0.05)) }
        XCTAssertTrue(done(), "timed out waiting until \(what)")
    }

    func testATurnComesBackAsATranscriptToEveryMember() throws {
        let env = ProcessInfo.processInfo.environment
        guard let base = env["POPSRADIO_LIVE_BASE"], let token = env["POPSRADIO_LIVE_TOKEN"], let channel = env["POPSRADIO_LIVE_CHANNEL"],
              !base.isEmpty, !token.isEmpty, !channel.isEmpty
        else { throw XCTSkip("No Channel service: set POPSRADIO_LIVE_BASE, POPSRADIO_LIVE_TOKEN and POPSRADIO_LIVE_CHANNEL") }
        let service = ChannelAddress.service(override: base)

        func member(_ name: String) -> (ChannelSession, TranscriptsController) {
            let s = ChannelSession(address: ChannelAddress(base: service, channel: channel, name: name, token: token),
                                   connector: URLSessionWebSocketConnector(), clock: DispatchSessionClock())
            let t = TranscriptsController()
            t.service = TranscriptsService(service: service, channel: .name(channel), token: token, http: URLSessionServiceHTTP())
            t.onLog = { print("LIVE-TRANSCRIPT \(name): \($0)") }
            return (s, t)
        }
        let (a, aWords) = member("iOS Words")
        let (b, bWords) = member("iOS Reader")
        let now = { ProcessInfo.processInfo.systemUptime }
        let talk = TalkController(capture: ToneCapture(clock: DispatchSessionClock(), now: now), sink: a, now: now)
        talk.onTurn = { aWords.turnEnded($0) }
        a.onMessage = { talk.heard($0); aWords.heard($0) }
        b.onMessage = { bWords.heard($0) }
        a.start()
        b.start()
        waitUntil("both are joined") { a.state == .onChannel && b.state == .onChannel }
        let shownBefore = bWords.list.count

        talk.press()
        waitUntil("granted") { talk.floor.state == .talking }
        let held = Date().addingTimeInterval(1)
        while Date() < held { RunLoop.main.run(until: Date().addingTimeInterval(0.02)) }
        talk.release()

        let you = a.you
        waitUntil("B shows A's Transcript") { bWords.list.first?.who == you && bWords.list.count > shownBefore }
        waitUntil("A shows its own Transcript") { aWords.list.first?.who == you }
        let t = try XCTUnwrap(bWords.list.first)
        XCTAssertEqual(t.name, "iOS Words")
        XCTAssertNotNil(t.at)
        if let expected = env["POPSRADIO_LIVE_TRANSCRIPT"], !expected.isEmpty {
            XCTAssertEqual(t.text, expected)
        }
        print("LIVE-TRANSCRIPT B shows: \(t.name ?? "?"): \(t.text)")

        // Scrolling back from it asks the service for the ones before it.
        var failed: [String] = []
        bWords.onLog = { if $0.hasPrefix("Older Transcripts failed") { failed.append($0) } }
        var fetched = false
        if let fetch = bWords.loadOlder() {
            Task { await fetch.value; fetched = true }
        } else {
            fetched = true
        }
        waitUntil("older ones fetched") { fetched }
        XCTAssertEqual(failed, [])
        print("LIVE-TRANSCRIPT B has \(bWords.list.count) after scrolling back; more to fetch: \(bWords.hasOlder)")
        a.stop()
        b.stop()
    }
}
