import Foundation
import XCTest
@testable import PopsRadioKit

/// Answers in turn (a nil throws, as no answer would), and keeps every request.
final class TranscriptsFakeHTTP: ServiceHTTP, @unchecked Sendable {
    private let lock = NSLock()
    private var answers: [HTTPAnswer?]
    private var kept: [HTTPRequest] = []
    init(_ answers: [HTTPAnswer?] = []) { self.answers = answers }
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

    static func json(_ status: Int, _ body: String, headers: [String: String] = [:]) -> HTTPAnswer {
        HTTPAnswer(status: status, body: Data(body.utf8), headers: headers)
    }
}

/// A request's query, by name.
func queryOf(_ url: String) -> [String: String] {
    var out: [String: String] = [:]
    for item in URLComponents(string: url)?.queryItems ?? [] { out[item.name] = item.value ?? "" }
    return out
}

/// `/transcribe` and `/transcripts` (#304; docs/protocol.md "Transcripts", "Transcripts Paused"):
/// by name with the token for now, signed by reference once #308 joins that way.
final class TranscriptsServiceTests: XCTestCase {
    let turn = OwnTurn(who: 3, spurt: 12, samples: [1, 2, 3, 4])

    func byName(_ http: TranscriptsFakeHTTP, service: String = "ws://127.0.0.1:8787") -> TranscriptsService {
        TranscriptsService(service: URL(string: service)!, channel: .name("kitchen"), token: "t&k n", http: http)
    }

    func testATurnByNameIsPostedAsAWAVWithTheTokenChannelWhoAndSpurt() async throws {
        let http = TranscriptsFakeHTTP([.init(status: 200, body: Data(#"{"text":" Dinner's at six "}"#.utf8))])
        let answer = await byName(http).transcribe(turn)
        XCTAssertEqual(answer, .transcribed("Dinner's at six"))
        let r = try XCTUnwrap(http.sent.first)
        XCTAssertEqual(r.method, "POST")
        XCTAssertTrue(r.url.hasPrefix("http://127.0.0.1:8787/transcribe?"), r.url)
        XCTAssertEqual(queryOf(r.url), ["token": "t&k n", "channel": "kitchen", "who": "3", "spurt": "12"])
        XCTAssertEqual(r.headers["Content-Type"], "audio/wav")
        XCTAssertEqual(r.body, turn.wav)
    }

    func testTheLiveServiceIsAskedOverHTTPS() async {
        let http = TranscriptsFakeHTTP([.init(status: 200, body: Data(#"{"text":"Hi"}"#.utf8))])
        _ = await byName(http, service: "wss://pops-api.chrisbarlow.nz").transcribe(turn)
        XCTAssertTrue(http.sent[0].url.hasPrefix("https://pops-api.chrisbarlow.nz/transcribe?"))
    }

    func testByReferenceItIsSignedWithTheWAVAndCarriesTheTokenAndRef() async throws {
        let http = TranscriptsFakeHTTP([.init(status: 200, body: Data(#"{"text":"Hi"}"#.utf8))])
        let keys = RadioKeys(store: InMemoryRadioKeyStore())
        let signer = ServiceSigner(keys: keys, http: http)
        let service = TranscriptsService(service: URL(string: "wss://pops-api.chrisbarlow.nz")!,
                                         channel: .reference("0123abcd"), token: "tok", signer: signer)
        do { let got = await service.transcribe(turn); XCTAssertEqual(got, .transcribed("Hi")) }
        let r = try XCTUnwrap(http.sent.first)
        let q = queryOf(r.url)
        XCTAssertEqual(q["ref"], "0123abcd")
        XCTAssertEqual(q["token"], "tok")
        XCTAssertNil(q["channel"])
        XCTAssertEqual(q["who"], "3")
        XCTAssertEqual(q["spurt"], "12")
        XCTAssertEqual(q["key"], try keys.publicKey())
        XCTAssertNotNil(q["sig"])
        XCTAssertEqual(r.body, turn.wav, "the WAV is the body the signature covers")
    }

    func testPrivateIs409() async {
        let http = TranscriptsFakeHTTP([TranscriptsFakeHTTP.json(409, #"{"error":"The Channel is Private"}"#)])
        do { let got = await byName(http).transcribe(turn); XCTAssertEqual(got, .privateChannel) }
    }

    func testPausedIsA429WithResumes() async {
        let http = TranscriptsFakeHTTP([TranscriptsFakeHTTP.json(429, #"{"error":"Transcripts paused","resumes":1796515200000}"#,
                                                                  headers: ["retry-after": "3600"])])
        do { let got = await byName(http).transcribe(turn); XCTAssertEqual(got, .paused(resumes: 1_796_515_200_000)) }
    }

    func testAnyOther429IsAFailure() async {
        let http = TranscriptsFakeHTTP([TranscriptsFakeHTTP.json(429, #"{"error":"Slow down"}"#)])
        do { let got = await byName(http).transcribe(turn); XCTAssertEqual(got, .failed("429 Slow down")) }
    }

    func testOtherAnswersAndNoAnswerAreFailures() async {
        let http = TranscriptsFakeHTTP([TranscriptsFakeHTTP.json(502, #"{"error":"Transcription failed"}"#),
                                        .init(status: 418), nil])
        let s = byName(http)
        do { let got = await s.transcribe(turn); XCTAssertEqual(got, .failed("502 Transcription failed")) }
        do { let got = await s.transcribe(turn); XCTAssertEqual(got, .failed("HTTP 418")) }
        do { let got = await s.transcribe(turn); XCTAssertEqual(got, .failed("Can't reach the Channel service")) }
        XCTAssertEqual(http.sent.count, 3, "one try each: a refused Turn is never sent again")
    }

    func testAnAnswerDateSetsTheServiceClock() async {
        let http = TranscriptsFakeHTTP([.init(status: 200, body: Data(#"{"text":"Hi"}"#.utf8),
                                              headers: ["date": "Sat, 05 Dec 2026 21:14:00 GMT"])])
        // Our clock is an hour behind the service's.
        let ours = Date(timeIntervalSince1970: 1_796_501_640)
        let s = TranscriptsService(service: URL(string: "ws://127.0.0.1:8787")!, channel: .name("kitchen"), token: "t",
                                   http: http, now: { ours })
        XCTAssertEqual(s.serviceNow(), 1_796_501_640_000, "ours until a Date comes")
        _ = await s.transcribe(turn)
        XCTAssertEqual(s.serviceNow(), 1_796_505_240_000)
    }

    // MARK: - Older Transcripts

    func testOlderOnesByNameAskBeforeAnAt() async throws {
        let http = TranscriptsFakeHTTP([TranscriptsFakeHTTP.json(200, #"{"list":[{"who":1,"name":"Alice","spurt":2,"text":"Hi","at":100},{"who":1,"spurt":3,"text":"Yo","at":200}]}"#)])
        let list = try await byName(http).older(before: 300).get()
        XCTAssertEqual(list.map(\.text), ["Hi", "Yo"])
        let r = http.sent[0]
        XCTAssertEqual(r.method, "GET")
        XCTAssertTrue(r.url.hasPrefix("http://127.0.0.1:8787/transcripts?"), r.url)
        XCTAssertEqual(queryOf(r.url), ["token": "t&k n", "channel": "kitchen", "before": "300"])
    }

    func testOlderOnesFailWithTheWords() async {
        let http = TranscriptsFakeHTTP([TranscriptsFakeHTTP.json(400, #"{"error":"No such Channel"}"#),
                                        TranscriptsFakeHTTP.json(200, "nonsense")])
        let s = byName(http)
        if case .failure(let f) = await s.older(before: 1) { XCTAssertEqual(f.words, "400 No such Channel") } else { XCTFail() }
        if case .failure(let f) = await s.older(before: 1) { XCTAssertEqual(f.words, "The service's answer wasn't a list") } else { XCTFail() }
    }
}
