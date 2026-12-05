import Foundation
import XCTest
@testable import PopsRadioKit

/// The Transcripts on the screen and the Talker's side of them (#304; docs/protocol.md
/// "Transcripts", "Transcripts Paused"; docs/client-behaviour.md "Transcripts").
@MainActor
final class TranscriptsControllerTests: XCTestCase {
    /// Our clock, in seconds since 1970. With `passes`, a sleep moves it on at once; without,
    /// a sleep waits until it's cancelled.
    final class FakeTime: @unchecked Sendable {
        private let lock = NSLock()
        private var seconds: Double
        private var slept: [Double] = []
        var passes = false
        init(_ seconds: Double) { self.seconds = seconds }
        var now: Date { lock.withLock { Date(timeIntervalSince1970: seconds) } }
        var sleeps: [Double] { lock.withLock { slept } }
        func advance(_ s: Double) { lock.withLock { seconds += s } }
        func sleep(_ s: Double) async throws {
            let passes = lock.withLock { slept.append(s); return self.passes }
            guard passes else { return try await Task.sleep(nanoseconds: 1_000 * 1_000_000_000) }
            lock.withLock { seconds += s }
            await Task.yield()
        }
    }

    var http: TranscriptsFakeHTTP!
    var time: FakeTime!
    var logs: [String] = []
    var changes = 0
    var kept: [String] = []
    var letGo = 0

    /// 5 Dec 2026, 21:14:00 UTC, in ms.
    let t0: Int64 = 1_796_505_240_000

    override func setUp() async throws {
        http = TranscriptsFakeHTTP()
        time = FakeTime(Double(t0) / 1000)
        logs = []
        changes = 0
        kept = []
        letGo = 0
    }

    func controller(joined isPrivate: Bool = false) -> TranscriptsController {
        let time = self.time!
        let c = TranscriptsController(now: { time.now }, sleep: { try await time.sleep($0) },
                                      keepAlive: { [unowned self] name in
                                          kept.append(name)
                                          return { [unowned self] in letGo += 1 }
                                      })
        c.service = TranscriptsService(service: URL(string: "ws://127.0.0.1:8787")!, channel: .name("kitchen"),
                                       token: "tok", http: http, now: { time.now })
        c.onLog = { [unowned self] in logs.append($0) }
        c.onChange = { [unowned self] in changes += 1 }
        c.heard(.joined(Joined(v: 1, you: 3, members: [], talking: nil, isPrivate: isPrivate)))
        return c
    }

    func tr(_ spurt: UInt16, _ text: String, at: Int64?, who: UInt16 = 1, name: String? = "Alice") -> Transcript {
        Transcript(who: who, name: name, spurt: spurt, text: text, at: at)
    }

    let turn = OwnTurn(who: 3, spurt: 4, samples: [Int16](repeating: 1, count: 320))

    func ok(_ text: String) -> HTTPAnswer { TranscriptsFakeHTTP.json(200, #"{"text":"\#(text)"}"#) }
    func pausedAnswer(_ resumes: Int64) -> HTTPAnswer {
        TranscriptsFakeHTTP.json(429, #"{"error":"Transcripts paused","resumes":\#(resumes)}"#)
    }

    // MARK: - The list

    func testTheTranscriptsListReplacesWhatWasShownOldestFirst() {
        let c = controller()
        c.heard(.transcript(tr(9, "Old news", at: 50)))
        c.heard(.transcripts([tr(1, "First", at: 100), tr(2, "Second", at: 200)]))
        XCTAssertEqual(c.list.map(\.text), ["First", "Second"], "oldest at the top, newest at the bottom (#408)")
        c.heard(.transcripts([]))
        XCTAssertEqual(c.list, [], "an empty list clears it")
    }

    func testANewTranscriptGoesAtTheBottom() {
        let c = controller()
        c.heard(.transcripts([tr(1, "First", at: 100)]))
        let before = changes
        c.heard(.transcript(tr(2, "Second", at: 200, who: 3, name: "Pop")))
        XCTAssertEqual(c.list.map(\.text), ["First", "Second"])
        XCTAssertGreaterThan(changes, before)
        XCTAssertTrue(logs.contains("Transcript heard: Pop, spurt 2: Second"), "\(logs)")
    }

    func testTheSameTranscriptTwiceIsShownOnce() {
        let c = controller()
        c.heard(.transcripts([tr(1, "First", at: 100)]))
        c.heard(.transcript(tr(1, "First", at: 100)))
        XCTAssertEqual(c.list.count, 1)
    }

    func testChangingChannelClearsTheListAndThrowsAwayAFetchOnItsWay() async {
        let c = controller()
        c.heard(.transcripts([tr(5, "Five", at: 500)]))
        http.queue(TranscriptsFakeHTTP.json(200, #"{"list":[{"who":1,"spurt":3,"text":"Three","at":300}]}"#))
        let fetch = c.loadOlder()
        c.changedChannel()
        await fetch?.value
        XCTAssertEqual(c.list, [])
    }

    // MARK: - Older ones

    func testScrollingBackFetchesOlderOnesBeforeTheOldestUntilAnEmptyList() async throws {
        let c = controller()
        c.heard(.transcripts([tr(5, "Five", at: 500), tr(6, "Six", at: 600)]))
        http.queue(TranscriptsFakeHTTP.json(200, #"{"list":[{"who":1,"spurt":3,"text":"Three","at":300},{"who":1,"spurt":4,"text":"Four","at":400}]}"#),
                   TranscriptsFakeHTTP.json(200, #"{"list":[]}"#))
        await c.loadOlder()?.value
        XCTAssertEqual(c.list.map(\.text), ["Three", "Four", "Five", "Six"], "older ones go in at the top")
        XCTAssertEqual(queryOf(http.sent[0].url)["before"], "500")
        await c.loadOlder()?.value
        XCTAssertEqual(queryOf(http.sent[1].url)["before"], "300")
        XCTAssertFalse(c.hasOlder)
        XCTAssertNil(c.loadOlder(), "no more to fetch")
        XCTAssertEqual(http.sent.count, 2)
    }

    func testOneFetchAtATime() async {
        let c = controller()
        c.heard(.transcripts([tr(5, "Five", at: 500)]))
        http.queue(TranscriptsFakeHTTP.json(200, #"{"list":[]}"#))
        let first = c.loadOlder()
        XCTAssertNotNil(first)
        XCTAssertNil(c.loadOlder(), "one is already on its way")
        await first?.value
    }

    func testAFailedFetchCanBeTriedAgain() async {
        let c = controller()
        c.heard(.transcripts([tr(5, "Five", at: 500)]))
        http.queue(nil)
        await c.loadOlder()?.value
        XCTAssertTrue(c.hasOlder)
        XCTAssertTrue(logs.contains("Older Transcripts failed: Can't reach the Channel service"), "\(logs)")
        XCTAssertNotNil(c.loadOlder())
    }

    func testAFetchFromBeforeAJoinIsThrownAway() async {
        let c = controller()
        c.heard(.transcripts([tr(5, "Five", at: 500)]))
        http.queue(TranscriptsFakeHTTP.json(200, #"{"list":[{"who":1,"spurt":3,"text":"Three","at":300}]}"#))
        let fetch = c.loadOlder()
        c.heard(.transcripts([tr(7, "Seven", at: 700)]))
        await fetch?.value
        XCTAssertEqual(c.list.map(\.text), ["Seven"])
        XCTAssertTrue(c.hasOlder)
    }

    func testNothingToFetchBeforeWithNoTimes() {
        let c = controller()
        XCTAssertNil(c.loadOlder(), "no Transcripts at all")
        c.heard(.transcripts([tr(1, "No time", at: nil)]))
        XCTAssertNil(c.loadOlder())
    }

    // MARK: - Sending our Turn

    func testAnEndedTurnIsPostedOnceInTheBackground() async throws {
        let c = controller()
        http.queue(ok("Dinner's at six"))
        await c.turnEnded(turn)?.value
        XCTAssertEqual(http.sent.count, 1)
        XCTAssertEqual(queryOf(http.sent[0].url)["spurt"], "4")
        XCTAssertEqual(http.sent[0].body, turn.wav)
        XCTAssertEqual(kept, ["Transcript"], "kept alive while it goes")
        XCTAssertEqual(letGo, 1)
        XCTAssertTrue(logs.contains("Transcript sent: spurt 4, 0.02 s: Dinner's at six"), "\(logs)")
    }

    func testAFailureIsLoggedAndNeverSentAgain() async {
        let c = controller()
        http.queue(TranscriptsFakeHTTP.json(502, #"{"error":"Transcription failed"}"#))
        await c.turnEnded(turn)?.value
        XCTAssertTrue(logs.contains("Transcript failed: spurt 4: 502 Transcription failed"), "\(logs)")
        XCTAssertEqual(http.sent.count, 1)
        XCTAssertEqual(letGo, 1)
    }

    func testAPrivateChannelsTurnIsNotSent() async {
        let c = controller(joined: true)
        XCTAssertNil(c.turnEnded(turn))
        c.heard(.privateMode(on: false, who: 1, name: "Alice"))
        http.queue(ok("Hi"))
        await c.turnEnded(turn)?.value
        c.heard(.privateMode(on: true, who: 1, name: "Alice"))
        XCTAssertNil(c.turnEnded(turn))
        XCTAssertEqual(http.sent.count, 1)
    }

    // MARK: - Private at any moment from the press to the end (#305)

    func testATurnPressedWhilePrivateIsNotPostedThoughItEndsInTranscribe() {
        let c = controller(joined: true)
        c.turnStarted()
        c.heard(.privateMode(on: false, who: 1, name: "Alice"))
        XCTAssertNil(c.turnEnded(turn))
        XCTAssertEqual(http.sent.count, 0)
        XCTAssertTrue(logs.contains("Transcript: not sent for spurt 4, the Channel was Private during it"), "\(logs)")
    }

    func testATurnDuringWhichAnotherMemberTurnedPrivateOnIsNotPosted() {
        let c = controller()
        c.turnStarted()
        c.heard(.privateMode(on: true, who: 1, name: "Alice"))
        XCTAssertNil(c.turnEnded(turn))
        XCTAssertEqual(http.sent.count, 0)
        XCTAssertTrue(logs.contains("Transcript: not sent for spurt 4, the Channel is Private"), "\(logs)")
    }

    func testATurnThatWasPrivateForAMomentIsNotPosted() {
        let c = controller()
        c.turnStarted()
        c.heard(.privateMode(on: true, who: 1, name: "Alice"))
        c.heard(.privateMode(on: false, who: 1, name: "Alice"))
        XCTAssertNil(c.turnEnded(turn))
        XCTAssertEqual(http.sent.count, 0)
    }

    func testATurnThatNeverSawPrivateIsPosted() async {
        let c = controller()
        c.heard(.privateMode(on: true, who: 1, name: "Alice"))
        c.heard(.privateMode(on: false, who: 1, name: "Alice"))
        c.turnStarted()
        http.queue(ok("Hi"))
        await c.turnEnded(turn)?.value
        XCTAssertEqual(http.sent.count, 1)
    }

    func testAFlipShowsItsLineForFiveSeconds() {
        let c = controller()
        XCTAssertNil(c.privateLine())
        XCTAssertEqual(c.chip, "Private: off")
        c.heard(.privateMode(on: true, who: 1, name: "Alice"))
        XCTAssertEqual(c.chip, "Private: on")
        XCTAssertEqual(c.privateLine(), "Alice turned Private on")
        time.advance(5)
        XCTAssertNil(c.privateLine())
    }

    func testA409IsNoTranscriptAndNoError() async {
        let c = controller()
        http.queue(TranscriptsFakeHTTP.json(409, #"{"error":"The Channel is Private"}"#))
        await c.turnEnded(turn)?.value
        XCTAssertTrue(logs.contains("Transcript: none for spurt 4, the Channel is Private"), "\(logs)")
        XCTAssertNil(c.pausedLine())
    }

    // MARK: - Transcripts paused

    func testA429PausesUntilResumesAndThatTurnIsNeverSentAgain() async {
        let c = controller()
        let resumes = t0 + 3_600_000
        http.queue(pausedAnswer(resumes))
        await c.turnEnded(turn)?.value
        XCTAssertEqual(c.pausedUntil, resumes)
        XCTAssertEqual(c.pausedLine(timeZone: TimeZone(identifier: "UTC")!), "Transcripts paused until 22:14")
        XCTAssertNil(c.turnEnded(turn), "while paused, Turns aren't posted")
        XCTAssertEqual(http.sent.count, 1)
    }

    func testThePausedMessageSetsAndClearsIt() {
        let c = controller()
        // 00:00 UTC on 6 Dec, when it's 10:14 on 6 Dec in Auckland and 13:14 on 5 Dec in California.
        c.heard(.paused(resumes: 1_796_515_200_000))
        XCTAssertEqual(c.pausedLine(timeZone: TimeZone(identifier: "Pacific/Auckland")!), "Transcripts paused until 13:00")
        XCTAssertEqual(c.pausedLine(timeZone: TimeZone(identifier: "America/Los_Angeles")!), "Transcripts paused until 16:00")
        c.heard(.paused(resumes: nil))
        XCTAssertNil(c.pausedUntil)
        XCTAssertNil(c.pausedLine())
    }

    func testEveryJoinedClearsIt() {
        let c = controller()
        c.heard(.paused(resumes: t0 + 60_000))
        c.heard(.joined(Joined(v: 1, you: 3, members: [], talking: nil, isPrivate: false)))
        XCTAssertNil(c.pausedUntil)
    }

    func testItClearsByItselfAtResumesByTheServicesClock() async throws {
        time.passes = true
        let c = controller()
        // The service's clock is 60 s ahead of ours, as its last Date said.
        http.queue(TranscriptsFakeHTTP.json(200, #"{"text":"Hi"}"#, headers: ["date": "Sat, 05 Dec 2026 21:15:00 GMT"]))
        await c.turnEnded(turn)?.value
        let before = changes
        c.heard(.paused(resumes: t0 + 600_000))
        for _ in 0..<200 where c.pausedUntil != nil { await Task.yield() }
        XCTAssertNil(c.pausedUntil, "cleared at resumes")
        XCTAssertEqual(time.sleeps.reduce(0, +), 540, accuracy: 0.01, "10 minutes by the service's clock is 9 by ours here")
        XCTAssertGreaterThan(changes, before + 1, "the line goes when it clears")
    }

    // MARK: - The lines on the screen, in order (#408)

    func testThePausedLineSitsBelowTheNewestTranscriptWithOlderOnesAboveIt() {
        let c = controller()
        let utc = TimeZone(identifier: "UTC")!
        c.heard(.transcripts([tr(1, "First", at: t0 - 300_000), tr(2, "Second", at: t0 - 200_000)]))
        c.heard(.transcript(tr(3, "Third", at: t0 - 100_000)))
        c.heard(.paused(resumes: t0 + 3_600_000))
        XCTAssertEqual(c.lines(timeZone: utc).map(\.words),
                       ["First", "Second", "Third", "Transcripts paused until 22:14"])
        XCTAssertEqual(c.lines(timeZone: utc).last?.id, TranscriptsLine.pausedID)
        c.heard(.paused(resumes: nil))
        XCTAssertEqual(c.lines(timeZone: utc).map(\.words), ["First", "Second", "Third"], "the line goes quietly")
    }

    func testThePausedLineShowsWithNoTranscripts() {
        let c = controller()
        c.heard(.paused(resumes: t0 + 3_600_000))
        XCTAssertEqual(c.lines(timeZone: TimeZone(identifier: "UTC")!).map(\.words), ["Transcripts paused until 22:14"])
    }

    func testANewTranscriptWhilePausedGoesAboveTheLine() {
        let c = controller()
        c.heard(.transcripts([tr(1, "First", at: 100)]))
        c.heard(.paused(resumes: t0 + 3_600_000))
        c.heard(.transcript(tr(2, "Second", at: 200)))
        XCTAssertEqual(c.lines(timeZone: TimeZone(identifier: "UTC")!).map(\.words),
                       ["First", "Second", "Transcripts paused until 22:14"])
    }

    func testEachLineHasItsOwnId() {
        let c = controller()
        c.heard(.transcripts([tr(1, "Timed", at: 100), tr(2, "Untimed", at: nil, who: 4)]))
        c.heard(.paused(resumes: t0 + 3_600_000))
        XCTAssertEqual(c.lines().map(\.id), ["100", "4-2", TranscriptsLine.pausedID])
    }

    func testAPausedThatHasAlreadyPassedIsNotShown() {
        let c = controller()
        c.heard(.paused(resumes: t0 - 1_000))
        XCTAssertNil(c.pausedLine())
    }
}
