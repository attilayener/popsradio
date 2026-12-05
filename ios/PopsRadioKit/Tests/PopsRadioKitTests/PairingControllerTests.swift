import Foundation
import XCTest
@testable import PopsRadioKit

/// The pairing screen's logic (#307, docs/protocol.md "Pairing"): register with a signed
/// `POST /radio/pair`, show the Pairing code, ask again every 5 s while the screen is in
/// front, wait for `Retry-After` on a 429, make a new key on a 410, and stop once paired.
@MainActor
final class PairingControllerTests: XCTestCase {
    /// Answers in turn from `answers` (a nil throws, as no answer would), and keeps every request.
    final class FakeHTTP: ServiceHTTP, @unchecked Sendable {
        private let lock = NSLock()
        private var answers: [HTTPAnswer?]
        private var kept: [HTTPRequest] = []
        init(_ answers: [HTTPAnswer?]) { self.answers = answers }
        var sent: [HTTPRequest] { lock.withLock { kept } }
        func queue(_ more: HTTPAnswer?...) { lock.withLock { answers += more } }
        func send(_ request: HTTPRequest) async throws -> HTTPAnswer {
            let next: HTTPAnswer?? = lock.withLock {
                kept.append(request)
                return answers.isEmpty ? .none : answers.removeFirst()
            }
            guard let answer = next ?? nil else { throw URLError(.notConnectedToInternet) }
            return answer
        }
    }

    /// A sleep the test lets go of by hand: it records how long it was asked for, and
    /// throws if the task is cancelled while it waits.
    final class FakeSleep: @unchecked Sendable {
        private let lock = NSLock()
        private var asked: [Double] = []
        private var waiting: [Int: CheckedContinuation<Void, Error>] = [:]
        private var nextId = 0

        var requests: [Double] { lock.withLock { asked } }
        var sleepers: Int { lock.withLock { waiting.count } }

        func sleep(_ seconds: Double) async throws {
            let id: Int = lock.withLock { asked.append(seconds); nextId += 1; return nextId }
            try await withTaskCancellationHandler {
                try await withCheckedThrowingContinuation { (c: CheckedContinuation<Void, Error>) in
                    let cancelled: Bool = lock.withLock {
                        if Task.isCancelled { return true }
                        waiting[id] = c
                        return false
                    }
                    if cancelled { c.resume(throwing: CancellationError()) }
                }
            } onCancel: {
                let c = lock.withLock { waiting.removeValue(forKey: id) }
                c?.resume(throwing: CancellationError())
            }
        }

        /// Ends every sleep now waiting.
        func wake() {
            let all = lock.withLock { () -> [CheckedContinuation<Void, Error>] in
                defer { waiting.removeAll() }
                return Array(waiting.values)
            }
            all.forEach { $0.resume() }
        }
    }

    // Our clock: 2025-12-03T20:00:00Z.
    var now = Date(timeIntervalSince1970: 1_764_792_000)
    let nowMs: Int64 = 1_764_792_000_000
    let service = URL(string: "wss://pops-api.chrisbarlow.nz")!

    func waiting(_ code: String, expires: Int64? = nil) -> HTTPAnswer {
        let e = expires ?? nowMs + 600_000
        return HTTPAnswer(status: 200, body: Data(#"{"state":"waiting","code":"\#(code)","expires":\#(e),"qr":"https://popsradio.chrisbarlow.nz/portal/add?code=\#(code)"}"#.utf8))
    }

    func paired(_ name: String) -> HTTPAnswer {
        HTTPAnswer(status: 200, body: Data(#"{"state":"paired","name":"\#(name)"}"#.utf8))
    }

    func error(_ status: Int, _ words: String, headers: [String: String] = [:]) -> HTTPAnswer {
        HTTPAnswer(status: status, body: Data(#"{"error":"\#(words)"}"#.utf8), headers: headers)
    }

    func controller(_ http: FakeHTTP, store: InMemoryRadioKeyStore = InMemoryRadioKeyStore(),
                    sleep: FakeSleep = FakeSleep()) -> PairingController {
        let signer = ServiceSigner(keys: RadioKeys(store: store), http: http, now: { [unowned self] in now })
        return PairingController(signer: signer, service: service, now: { [unowned self] in now },
                                 sleep: { try await sleep.sleep($0) })
    }

    func key(_ request: HTTPRequest) -> String? {
        URLComponents(string: request.url)?.queryItems?.first { $0.name == "key" }?.value
    }

    /// Lets other tasks run until `done` holds, or fails.
    func settle(_ what: String, _ done: () -> Bool) async {
        var tries = 0
        while !done() && tries < 2_000 {
            await Task.yield()
            tries += 1
        }
        let held = done() // XCTAssert's autoclosure escapes, so not done() in it
        XCTAssertTrue(held, "timed out waiting until \(what)")
    }

    // MARK: - One request

    func testItRegistersWithASignedPairRequestAndNoToken() async throws {
        let http = FakeHTTP([waiting("K7P2XM")])
        await controller(http).poll()
        let r = http.sent[0]
        XCTAssertEqual(r.method, "POST")
        XCTAssertTrue(r.url.hasPrefix("https://pops-api.chrisbarlow.nz/radio/pair?key="), r.url)
        XCTAssertFalse(r.url.contains("token="), "the signature is enough")
        for p in ["ts=", "nonce=", "sig="] { XCTAssertTrue(r.url.contains(p), p) }
        XCTAssertEqual(r.body, Data(#"{"alg":"Ed25519","model":"iPhone"}"#.utf8))
        XCTAssertEqual(r.headers["Content-Type"], "application/json")
    }

    func testALocalServiceIsAskedOverPlainHTTP() async {
        let http = FakeHTTP([waiting("K7P2XM")])
        let signer = ServiceSigner(keys: RadioKeys(store: InMemoryRadioKeyStore()), http: http)
        await PairingController(signer: signer, service: URL(string: "ws://127.0.0.1:8787")!).poll()
        XCTAssertTrue(http.sent[0].url.hasPrefix("http://127.0.0.1:8787/radio/pair?"), http.sent[0].url)
    }

    func testItStartsAskingForACode() {
        XCTAssertEqual(controller(FakeHTTP([])).state, .starting)
    }

    func testWaitingShowsTheCodeAndItsQRAndAsksAgainIn5Seconds() async {
        let c = controller(FakeHTTP([waiting("K7P2XM")]))
        var changes = 0
        c.onChange = { changes += 1 }
        let next = await c.poll()
        XCTAssertEqual(next, 5)
        guard case let .waiting(code) = c.state else { return XCTFail("\(c.state)") }
        XCTAssertEqual(code.code, "K7P2XM")
        XCTAssertEqual(code.shown, "K7P 2XM", "two groups of three")
        XCTAssertEqual(code.qr, "https://popsradio.chrisbarlow.nz/portal/add?code=K7P2XM", "the qr string exactly as given")
        XCTAssertEqual(code.expires, nowMs + 600_000)
        XCTAssertNil(c.problem)
        XCTAssertEqual(changes, 1)
    }

    func testTheSameCodeWhileItIsLiveChangesNothing() async {
        let c = controller(FakeHTTP([waiting("K7P2XM"), waiting("K7P2XM")]))
        await c.poll()
        var changes = 0
        c.onChange = { changes += 1 }
        let next = await c.poll()
        XCTAssertEqual(next, 5)
        XCTAssertEqual(c.state, .waiting(PairingCode(code: "K7P2XM", expires: nowMs + 600_000,
                                                     qr: "https://popsradio.chrisbarlow.nz/portal/add?code=K7P2XM")))
        XCTAssertEqual(changes, 0, "nothing to redraw")
    }

    func testANewCodeAfterTheOldOneExpiresIsShown() async {
        let c = controller(FakeHTTP([waiting("K7P2XM", expires: nowMs + 3_000), waiting("Q4R9ZT")]))
        await c.poll()
        now += 5
        await c.poll()
        guard case let .waiting(code) = c.state else { return XCTFail("\(c.state)") }
        XCTAssertEqual(code.shown, "Q4R 9ZT")
    }

    func testAnExpiredCodeIsNotLeftUpWhenTheServiceCannotBeReached() async {
        let c = controller(FakeHTTP([waiting("K7P2XM", expires: nowMs + 3_000), nil]))
        await c.poll()
        now += 5
        let next = await c.poll()
        XCTAssertEqual(next, 5)
        XCTAssertEqual(c.state, .starting, "the old code no longer works")
        XCTAssertEqual(c.problem, "Can't reach the Channel service")
    }

    func testALiveCodeStaysUpWhenTheServiceCannotBeReached() async {
        let c = controller(FakeHTTP([waiting("K7P2XM"), nil, waiting("K7P2XM")]))
        await c.poll()
        await c.poll()
        XCTAssertEqual(c.state.code?.code, "K7P2XM")
        XCTAssertEqual(c.problem, "Can't reach the Channel service")
        await c.poll()
        XCTAssertNil(c.problem, "a good answer clears it")
    }

    func testPairedStopsAskingAndGivesTheName() async {
        let c = controller(FakeHTTP([waiting("K7P2XM"), paired("Pop's iPhone")]))
        var heard: [String] = []
        c.onPaired = { heard.append($0) }
        await c.poll()
        let next = await c.poll()
        XCTAssertNil(next, "no more asking")
        XCTAssertEqual(c.state, .paired(name: "Pop's iPhone"))
        XCTAssertEqual(heard, ["Pop's iPhone"])
    }

    func testA410MakesANewKeyAndRegistersItStraightAway() async throws {
        let store = InMemoryRadioKeyStore()
        let http = FakeHTTP([waiting("K7P2XM"), error(410, "Removed"), waiting("Q4R9ZT")])
        let c = controller(http, store: store)
        await c.poll()
        let next = await c.poll()
        XCTAssertEqual(next, 0, "register the new key now")
        XCTAssertEqual(c.state, .starting, "the old code went with the old key")
        await c.poll()
        XCTAssertEqual(c.state.code?.code, "Q4R9ZT")
        XCTAssertEqual(key(http.sent[0]), key(http.sent[1]))
        XCTAssertNotEqual(key(http.sent[2]), key(http.sent[1]), "a new key")
        XCTAssertEqual(store.deletes, 1, "the old key forgotten")
    }

    func testA410AgainStraightAfterANewKeyWaitsTheUsual5Seconds() async {
        let c = controller(FakeHTTP([error(410, "Removed"), error(410, "Removed"), waiting("Q4R9ZT"), error(410, "Removed")]))
        let first = await c.poll()
        let second = await c.poll()
        XCTAssertEqual([first, second], [0, 5], "not a new key as fast as it can")
        await c.poll()
        let later = await c.poll()
        XCTAssertEqual(later, 0, "a 410 after a good answer registers at once again")
    }

    func testA429WaitsForRetryAfter() async {
        let c = controller(FakeHTTP([error(429, "Too many", headers: ["retry-after": "37"])]))
        let next = await c.poll()
        XCTAssertEqual(next, 37)
        XCTAssertEqual(c.state, .starting)
    }

    func testA429WithNoRetryAfterWaitsTheUsual5Seconds() async {
        let next = await controller(FakeHTTP([error(429, "Too many")])).poll()
        XCTAssertEqual(next, 5)
    }

    func testOtherRefusalsAreShownInTheirWordsAndAskedAgainIn5Seconds() async {
        let c = controller(FakeHTTP([error(400, "Bad body")]))
        let next = await c.poll()
        XCTAssertEqual(next, 5)
        XCTAssertEqual(c.problem, "400 Bad body")
    }

    func testAnAnswerThatIsNotAPairingAnswerIsAProblem() async {
        let c = controller(FakeHTTP([HTTPAnswer(status: 200, body: Data(#"{"state":"waiting"}"#.utf8))]))
        let next = await c.poll()
        XCTAssertEqual(next, 5)
        XCTAssertEqual(c.state, .starting)
        XCTAssertEqual(c.problem, "The service's answer wasn't a Pairing code")
    }

    // MARK: - Asking while the screen is in front

    func testWhileVisibleItAsksNowAndThenEvery5Seconds() async {
        let http = FakeHTTP([waiting("K7P2XM"), waiting("K7P2XM"), waiting("K7P2XM")])
        let sleep = FakeSleep()
        let c = controller(http, sleep: sleep)
        c.setVisible(true)
        await settle("the first ask") { sleep.sleepers == 1 }
        XCTAssertEqual(http.sent.count, 1)
        XCTAssertEqual(sleep.requests, [5])
        sleep.wake()
        await settle("the second ask") { sleep.sleepers == 1 && http.sent.count == 2 }
        XCTAssertEqual(sleep.requests, [5, 5])
        c.setVisible(false)
    }

    func testHiddenItStopsAskingAndAsksOnceAsItComesBack() async {
        let http = FakeHTTP([waiting("K7P2XM"), waiting("K7P2XM")])
        let sleep = FakeSleep()
        let c = controller(http, sleep: sleep)
        c.setVisible(true)
        await settle("the first ask") { sleep.sleepers == 1 }
        c.setVisible(false)
        await settle("the sleep is called off") { sleep.sleepers == 0 }
        XCTAssertFalse(c.isAsking)
        sleep.wake()
        for _ in 0..<100 { await Task.yield() }
        XCTAssertEqual(http.sent.count, 1, "nothing asked while hidden")

        c.setVisible(true)
        await settle("the ask on coming back") { http.sent.count == 2 && sleep.sleepers == 1 }
        c.setVisible(false)
    }

    func testShowingItTwiceAsksOnce() async {
        let http = FakeHTTP([waiting("K7P2XM"), waiting("K7P2XM")])
        let sleep = FakeSleep()
        let c = controller(http, sleep: sleep)
        c.setVisible(true)
        c.setVisible(true)
        await settle("the first ask") { sleep.sleepers == 1 }
        XCTAssertEqual(http.sent.count, 1)
        c.setVisible(false)
    }

    func testComingBackDuringA429WaitsOutTheRestOfRetryAfter() async {
        let http = FakeHTTP([error(429, "Too many", headers: ["retry-after": "30"]), waiting("K7P2XM")])
        let sleep = FakeSleep()
        let c = controller(http, sleep: sleep)
        c.setVisible(true)
        await settle("the 429") { sleep.sleepers == 1 }
        XCTAssertEqual(sleep.requests, [30])
        c.setVisible(false)
        await settle("the sleep is called off") { sleep.sleepers == 0 }
        now += 10
        c.setVisible(true)
        await settle("the rest of the wait") { sleep.sleepers == 1 }
        XCTAssertEqual(sleep.requests, [30, 20], "not before Retry-After is up")
        XCTAssertEqual(http.sent.count, 1)
        sleep.wake()
        await settle("the ask after it") { http.sent.count == 2 }
        c.setVisible(false)
    }

    func testOncePairedItStopsAsking() async {
        let http = FakeHTTP([paired("Kitchen")])
        let sleep = FakeSleep()
        let c = controller(http, sleep: sleep)
        c.setVisible(true)
        await settle("paired") { c.state == .paired(name: "Kitchen") && !c.isAsking }
        XCTAssertEqual(sleep.requests, [])
        c.setVisible(true)
        for _ in 0..<100 { await Task.yield() }
        XCTAssertEqual(http.sent.count, 1, "a paired Radio doesn't ask again")
    }

    func testAfterA410ItRegistersTheNewKeyWithoutWaiting() async {
        let http = FakeHTTP([error(410, "Removed"), waiting("Q4R9ZT")])
        let sleep = FakeSleep()
        let c = controller(http, sleep: sleep)
        c.setVisible(true)
        await settle("the new code") { c.state.code?.code == "Q4R9ZT" && sleep.sleepers == 1 }
        XCTAssertEqual(sleep.requests, [5], "no wait before registering the new key")
        c.setVisible(false)
    }

    // MARK: - Starting again

    func testRemovedLaterShowsThePairingScreenAgain() async {
        let c = controller(FakeHTTP([paired("Kitchen"), waiting("Q4R9ZT")]))
        await c.poll()
        c.unpaired()
        XCTAssertEqual(c.state, .starting)
        await c.poll()
        XCTAssertEqual(c.state.code?.code, "Q4R9ZT")
    }

    func testShowingACode() {
        XCTAssertEqual(PairingCode.show("K7P2XM"), "K7P 2XM")
        XCTAssertEqual(PairingCode.show("ABC"), "ABC", "anything but six characters as it came")
    }
}
