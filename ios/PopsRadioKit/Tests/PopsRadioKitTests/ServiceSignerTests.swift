import Foundation
import XCTest
@testable import PopsRadioKit
#if canImport(CryptoKit)
import CryptoKit
#else
import Crypto
#endif

/// Signed requests to the service (docs/protocol.md, "Signing a Request" and "Unknown
/// and Removed Keys"): signed by the service's clock as the last `Date` gave it, a 401
/// `Clock` retried once, and a 410 answered with a new key.
final class ServiceSignerTests: XCTestCase {
    /// Answers in turn from `answers`, and keeps every request it was sent.
    final class FakeHTTP: ServiceHTTP, @unchecked Sendable {
        var answers: [HTTPAnswer]
        var sent: [HTTPRequest] = []
        init(_ answers: [HTTPAnswer]) { self.answers = answers }
        func send(_ request: HTTPRequest) async throws -> HTTPAnswer {
            sent.append(request)
            return answers.removeFirst()
        }
    }

    // Our clock: 2025-12-03T20:00:00Z, the vector's ts.
    let ours = Date(timeIntervalSince1970: 1_764_792_000)
    static let ourDate = "Wed, 03 Dec 2025 20:00:00 GMT"
    static let tenMinutesLater = "Wed, 03 Dec 2025 20:10:00 GMT"

    func answer(_ status: Int, _ body: String = "", date: String? = nil) -> HTTPAnswer {
        HTTPAnswer(status: status, body: Data(body.utf8), headers: date.map { ["date": $0] } ?? [:])
    }

    func signer(_ http: FakeHTTP, store: InMemoryRadioKeyStore = InMemoryRadioKeyStore()) -> ServiceSigner {
        let now = ours
        return ServiceSigner(keys: RadioKeys(store: store), http: http, now: { now })
    }

    /// The parameters of a signed URL, by name.
    func params(_ url: String) -> [String: String] {
        let query = url.split(separator: "?", maxSplits: 1).last.map(String.init) ?? ""
        return Dictionary(query.split(separator: "&").map {
            let kv = $0.split(separator: "=", maxSplits: 1).map(String.init)
            return (kv[0], kv.count > 1 ? kv[1] : "")
        }, uniquingKeysWith: { a, _ in a })
    }

    func testARequestIsSignedByOurClockUntilADateIsSeen() async throws {
        let http = FakeHTTP([answer(200, "{}")])
        _ = try await signer(http).send(method: "GET", url: "https://s.example/radio/channels")
        XCTAssertEqual(params(http.sent[0].url)["ts"], "1764792000000")
        XCTAssertNotNil(params(http.sent[0].url)["sig"])
    }

    func testEveryAnswersDateSetsTheClockForTheNextRequest() async throws {
        let http = FakeHTTP([answer(200, "{}", date: Self.tenMinutesLater), answer(200, "{}")])
        let s = signer(http)
        _ = try await s.send(method: "GET", url: "https://s.example/radio/channels")
        XCTAssertEqual(s.offsetMs, 600_000)
        _ = try await s.send(method: "GET", url: "https://s.example/radio/channels")
        XCTAssertEqual(params(http.sent[1].url)["ts"], "1764792600000")
    }

    func testA401ClockRetriesOnceByTheDateInThatAnswer() async throws {
        let http = FakeHTTP([answer(401, #"{"error":"Clock"}"#, date: Self.tenMinutesLater), answer(200, "{}")])
        let a = try await signer(http).send(method: "POST", url: "https://s.example/radio/pair", body: Data("{}".utf8))
        XCTAssertEqual(a.status, 200)
        XCTAssertEqual(http.sent.count, 2)
        XCTAssertEqual(params(http.sent[0].url)["ts"], "1764792000000")
        XCTAssertEqual(params(http.sent[1].url)["ts"], "1764792600000")
        XCTAssertNotEqual(params(http.sent[0].url)["nonce"], params(http.sent[1].url)["nonce"], "a new nonce")
        XCTAssertEqual(http.sent[1].body, Data("{}".utf8))
    }

    func testA401ClockAsPlainTextIsReadTheSameWay() async throws {
        let http = FakeHTTP([answer(401, "clock\n", date: Self.tenMinutesLater), answer(200)])
        let a = try await signer(http).send(method: "GET", url: "https://s.example/transcripts?ref=x")
        XCTAssertEqual(a.status, 200)
        XCTAssertEqual(http.sent.count, 2)
    }

    func testA401ClockIsRetriedOnlyOnce() async throws {
        let http = FakeHTTP([answer(401, #"{"error":"Clock"}"#, date: Self.tenMinutesLater),
                             answer(401, #"{"error":"Clock"}"#, date: Self.ourDate)])
        let a = try await signer(http).send(method: "GET", url: "https://s.example/radio/channels")
        XCTAssertEqual(a.status, 401)
        XCTAssertEqual(http.sent.count, 2)
    }

    func testA401ClockWhoseDateDoesNotMoveTheClockIsNotRetried() async throws {
        for date in [nil, Self.ourDate] {
            let http = FakeHTTP([answer(401, #"{"error":"Clock"}"#, date: date), answer(200)])
            let a = try await signer(http).send(method: "GET", url: "https://s.example/radio/channels")
            XCTAssertEqual(a.status, 401, "a second try would fail the same way")
            XCTAssertEqual(http.sent.count, 1)
        }
    }

    func testTheMethodGoesOutInCapitalsAsSigned() async throws {
        let http = FakeHTTP([answer(200)])
        _ = try await signer(http).send(method: "post", url: "https://s.example/radio/pair")
        XCTAssertEqual(http.sent[0].method, "POST")
    }

    func testOther401sAreNotRetried() async throws {
        for words in [#"{"error":"Bad signature"}"#, #"{"error":"Replayed"}"#] {
            let http = FakeHTTP([answer(401, words, date: Self.tenMinutesLater), answer(200)])
            let a = try await signer(http).send(method: "GET", url: "https://s.example/radio/channels")
            XCTAssertEqual(a.status, 401, words)
            XCTAssertEqual(http.sent.count, 1, words)
        }
    }

    func testA410MakesANewKey() async throws {
        let store = InMemoryRadioKeyStore()
        let http = FakeHTTP([answer(410, #"{"error":"Removed"}"#), answer(200)])
        let s = signer(http, store: store)
        let a = try await s.send(method: "GET", url: "https://s.example/radio/channels")
        XCTAssertEqual(a.status, 410, "the caller still sees the 410, to show the pairing screen")
        let old = params(http.sent[0].url)["key"]
        _ = try await s.send(method: "POST", url: "https://s.example/radio/pair")
        let new = params(http.sent[1].url)["key"]
        XCTAssertNotEqual(new, old)
        XCTAssertEqual(new, try store.read().map { try Curve25519.Signing.PrivateKey(rawRepresentation: $0) }
            .map { Base64URL.encode($0.publicKey.rawRepresentation) })
    }

    func testASignedURLForTheJoinUsesTheClockAndTheKey() throws {
        let s = signer(FakeHTTP([]))
        s.learn(date: Self.tenMinutesLater)
        let url = try s.signedURL(method: "GET", url: "wss://s.example/ref/abc/ws?token=t")
        XCTAssertTrue(url.hasPrefix("wss://s.example/ref/abc/ws?token=t&key="), url)
        XCTAssertEqual(params(url)["ts"], "1764792600000")
    }

    func testA410SeenElsewhereRenewsTheKey() throws {
        let s = signer(FakeHTTP([]))
        let before = params(try s.signedURL(method: "GET", url: "wss://s.example/ref/abc/ws"))["key"]
        try s.removed()
        XCTAssertNotEqual(params(try s.signedURL(method: "GET", url: "wss://s.example/ref/abc/ws"))["key"], before)
    }

    func testHeadersAndBodyArePassedThrough() async throws {
        let http = FakeHTTP([answer(304)])
        _ = try await signer(http).send(method: "GET", url: "https://s.example/radio/channels",
                                        headers: ["If-None-Match": "\"e1\""])
        XCTAssertEqual(http.sent[0].headers["If-None-Match"], "\"e1\"")
        XCTAssertEqual(http.sent[0].method, "GET")
        XCTAssertNil(http.sent[0].body)
    }

    func testTheErrorWordsOfAnAnswer() {
        XCTAssertEqual(answer(401, #"{"error":"Clock"}"#).errorWords, "clock")
        XCTAssertEqual(answer(401, "Clock\n").errorWords, "clock")
        XCTAssertEqual(answer(403, #"{"error":"Not paired"}"#).errorWords, "not paired")
        XCTAssertNil(answer(200, "").errorWords)
    }
}

/// The service's clock (docs/protocol.md, "Clocks"): ours plus the difference from the
/// last HTTP `Date` seen.
final class ServiceClockTests: XCTestCase {
    let ours = Date(timeIntervalSince1970: 1_764_792_000)

    func testItStartsAsOurs() {
        XCTAssertEqual(ServiceClock().ts(now: ours), 1_764_792_000_000)
    }

    func testADateSetsTheOffset() {
        var clock = ServiceClock()
        XCTAssertTrue(clock.learn(date: "Wed, 03 Dec 2025 19:59:30 GMT", now: ours))
        XCTAssertEqual(clock.offsetMs, -30_000)
        XCTAssertEqual(clock.ts(now: ours), 1_764_791_970_000)
    }

    func testAMissingOrUnreadableDateLeavesItAlone() {
        var clock = ServiceClock()
        _ = clock.learn(date: "Wed, 03 Dec 2025 20:01:00 GMT", now: ours)
        XCTAssertFalse(clock.learn(date: nil, now: ours))
        XCTAssertFalse(clock.learn(date: "yesterday", now: ours))
        XCTAssertEqual(clock.offsetMs, 60_000)
    }

    func testTheOffsetIsKeptAsOurClockMoves() {
        var clock = ServiceClock()
        _ = clock.learn(date: "Wed, 03 Dec 2025 20:01:00 GMT", now: ours)
        XCTAssertEqual(clock.ts(now: ours.addingTimeInterval(5)), 1_764_792_065_000)
    }
}
