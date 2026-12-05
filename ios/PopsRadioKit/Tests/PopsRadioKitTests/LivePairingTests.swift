import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
import XCTest
@testable import PopsRadioKit

/// Pairing against a running Channel service, as #206's scripted test does (#307): the
/// Kit registers a new key with `POST /radio/pair`, the admin API claims its code, and the
/// next ask is `paired`. Needs a local `wrangler dev` with `--var ADMIN_PLACEHOLDER:on`:
/// the admin API is local only. Skipped unless POPSRADIO_LIVE_BASE, POPSRADIO_LIVE_TOKEN
/// and POPSRADIO_LIVE_CHANNEL say where, as LiveChannelTests are.
@MainActor
final class LivePairingTests: XCTestCase {
    func testTheKitRegistersAndIsPairedOnceAnAdminClaimsItsCode() async throws {
        let env = ProcessInfo.processInfo.environment
        guard let base = env["POPSRADIO_LIVE_BASE"], let token = env["POPSRADIO_LIVE_TOKEN"], let channel = env["POPSRADIO_LIVE_CHANNEL"],
              !base.isEmpty, !token.isEmpty, !channel.isEmpty
        else { throw XCTSkip("No Channel service: set POPSRADIO_LIVE_BASE, POPSRADIO_LIVE_TOKEN and POPSRADIO_LIVE_CHANNEL") }
        let service = ChannelAddress.service(override: base)
        let http = PairingController.httpBase(service)
        XCTAssertTrue(http.hasPrefix("http://127.0.0.1") || http.hasPrefix("http://localhost"), "the admin API is local only")

        let pairing = PairingController(signer: ServiceSigner(keys: RadioKeys(store: InMemoryRadioKeyStore()), http: URLSessionServiceHTTP()),
                                        service: service)
        let first = await pairing.poll()
        XCTAssertNil(pairing.problem)
        guard let code = pairing.state.code else { return XCTFail("no Pairing code: \(pairing.state)") }
        XCTAssertEqual(first, 5)
        XCTAssertTrue(code.code.range(of: "^[2-9A-HJKMNP-TV-Z]{6}$", options: .regularExpression) != nil, code.code)
        XCTAssertTrue(code.qr.contains(code.code), code.qr)
        print("LIVE-PAIRING registered: state waiting, code \(code.shown), qr \(code.qr)")

        // The same code while it is live (one ask every 2 s per key).
        try await Task.sleep(nanoseconds: 2_100_000_000)
        await pairing.poll()
        XCTAssertEqual(pairing.state.code, code, "the same code and expires while it's live")

        // An Admin adds it, with the Channel, through /admin/radios.
        let ref = try await channelRef(http, token: token, name: channel)
        let name = "iPhone \(Int.random(in: 1000...9999))"
        let claim = try await admin(http, "/admin/radios", token: token, method: "POST",
                                    body: ["code": code.code, "name": name, "channels": [ref]])
        XCTAssertEqual(claim.status, 201, String(decoding: claim.body, as: UTF8.self))
        print("LIVE-PAIRING claimed: POST /admin/radios with the code, HTTP \(claim.status)")

        try await Task.sleep(nanoseconds: 2_100_000_000)
        var added: String?
        pairing.onPaired = { added = $0 }
        let next = await pairing.poll()
        XCTAssertNil(next, "no more asking")
        XCTAssertEqual(pairing.state, .paired(name: name))
        XCTAssertEqual(added, name)
        print("LIVE-PAIRING next ask: state paired, name \(name)")
    }

    private func channelRef(_ http: String, token: String, name: String) async throws -> String {
        let got = try await admin(http, "/admin/channels", token: token)
        let json = try JSONSerialization.jsonObject(with: got.body) as? [String: Any]
        let list = json?["list"] as? [[String: Any]] ?? []
        guard let ref = list.first(where: { $0["name"] as? String == name })?["ref"] as? String else {
            throw XCTSkip("No Channel #\(name) on the service")
        }
        return ref
    }

    private func admin(_ http: String, _ path: String, token: String, method: String = "GET",
                       body: [String: Any]? = nil) async throws -> HTTPAnswer {
        var c = URLComponents(string: http + path)!
        c.queryItems = [URLQueryItem(name: "token", value: token)]
        let request = HTTPRequest(method: method, url: c.string!,
                                  body: try body.map { try JSONSerialization.data(withJSONObject: $0) },
                                  headers: body == nil ? [:] : ["Content-Type": "application/json"])
        return try await URLSessionServiceHTTP().send(request)
    }
}
