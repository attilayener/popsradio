import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
import XCTest
@testable import PopsRadioKit

/// A paired Kit's Channels against a running Channel service (#308): it pairs a new key,
/// claimed through the admin API with two new Channels, fetches its list, joins the first
/// by reference, then follows a reorder, a rename and an archive made through the admin API,
/// each told by `channels`. Needs a local `wrangler dev` with `--var ADMIN_PLACEHOLDER:on`,
/// and the same three variables as LiveChannelTests; skipped otherwise. Prints `LIVE-CHANNELS`
/// lines for the PR.
@MainActor
final class LiveChannelListTests: XCTestCase {
    var http = ""
    var token = ""

    func testAPairedKitJoinsItsFirstChannelByReferenceAndFollowsItsList() async throws {
        let env = ProcessInfo.processInfo.environment
        guard let base = env["POPSRADIO_LIVE_BASE"], let token = env["POPSRADIO_LIVE_TOKEN"], let channel = env["POPSRADIO_LIVE_CHANNEL"],
              !base.isEmpty, !token.isEmpty, !channel.isEmpty
        else { throw XCTSkip("No Channel service: set POPSRADIO_LIVE_BASE, POPSRADIO_LIVE_TOKEN and POPSRADIO_LIVE_CHANNEL") }
        let service = ChannelAddress.service(override: base)
        http = PairingController.httpBase(service)
        self.token = token
        XCTAssertTrue(http.hasPrefix("http://127.0.0.1") || http.hasPrefix("http://localhost"), "the admin API is local only")

        // Two new Channels, and a Radio added with both.
        let tag = Int.random(in: 1000...9999)
        let first = try await makeChannel("ios-308-a-\(tag)")
        let second = try await makeChannel("ios-308-b-\(tag)")
        let signer = ServiceSigner(keys: RadioKeys(store: InMemoryRadioKeyStore()), http: URLSessionServiceHTTP())
        let pairing = PairingController(signer: signer, service: service)
        await pairing.poll()
        guard let code = pairing.state.code else { return XCTFail("no Pairing code: \(pairing.state) \(pairing.problem ?? "")") }
        let name = "iPhone \(tag)"
        let claim = try await admin("/admin/radios", method: "POST", body: ["code": code.code, "name": name, "channels": [first, second]])
        XCTAssertEqual(claim.status, 201, String(decoding: claim.body, as: UTF8.self))
        print("LIVE-CHANNELS paired as \(name) with #ios-308-a-\(tag) and #ios-308-b-\(tag)")

        // Fetches its list and joins the first by reference.
        let c = ChannelsController(signer: signer, service: service, token: "", connector: URLSessionWebSocketConnector(),
                                   clock: DispatchSessionClock())
        var joins: [String] = []
        c.onSession = { s in joins.append(s.ref ?? "?") }
        c.start()
        try await waitUntil("on the first Channel") { c.current?.ref == first && c.session?.state == .onChannel }
        XCTAssertEqual(c.list?.radio, name)
        XCTAssertEqual(c.list?.list.map(\.ref), [first, second])
        XCTAssertTrue(c.session?.members.contains { $0.name == name } ?? false, "joined with the Radio's own name")
        print("LIVE-CHANNELS list: \(names(c)); joined #\(c.current!.name) by reference as \(name)")

        // A reorder: the picker changes, the connection doesn't.
        let session = c.session
        try await reorder(putting: second, before: first)
        try await waitUntil("the new order") { c.list?.list.map(\.ref) == [second, first] }
        XCTAssertTrue(c.session === session, "the connection is left alone")
        XCTAssertEqual(c.current?.ref, first)
        print("LIVE-CHANNELS after a reorder: \(names(c)); still on #\(c.current!.name), same connection")

        // A rename: shown, and the connection left alone.
        let renamed = "ios-308-c-\(tag)"
        let patch = try await admin("/admin/channels/\(first)", method: "PATCH", body: ["name": renamed])
        XCTAssertEqual(patch.status, 200, String(decoding: patch.body, as: UTF8.self))
        try await waitUntil("the new name") { c.current?.name == renamed }
        XCTAssertTrue(c.session === session, "the connection is left alone")
        print("LIVE-CHANNELS after a rename: \(names(c)); on #\(c.current!.name), same connection")

        // An archive: off it, and onto the first Channel left.
        let archive = try await admin("/admin/channels/\(first)", method: "PATCH", body: ["archived": true])
        XCTAssertEqual(archive.status, 200, String(decoding: archive.body, as: UTF8.self))
        try await waitUntil("on the other Channel") { c.current?.ref == second && c.session?.state == .onChannel }
        XCTAssertEqual(c.list?.list.map(\.ref), [second])
        XCTAssertEqual(joins, [first, second])
        print("LIVE-CHANNELS after an archive: \(names(c)); joined #\(c.current!.name)")

        c.stop()
    }

    private func names(_ c: ChannelsController) -> String {
        (c.list?.list ?? []).map { "#\($0.name)" }.joined(separator: ", ")
    }

    /// Waits, letting the main queue run, until `done` holds or 15 s pass.
    private func waitUntil(_ what: String, _ done: () -> Bool) async throws {
        let end = Date().addingTimeInterval(15)
        while !done() && Date() < end { try await Task.sleep(nanoseconds: 50_000_000) }
        XCTAssertTrue(done(), "timed out waiting until \(what)")
        if !done() { throw XCTSkip("stopping: \(what) never happened") }
    }

    private func makeChannel(_ name: String) async throws -> String {
        let made = try await admin("/admin/channels", method: "POST", body: ["name": name])
        XCTAssertEqual(made.status, 201, String(decoding: made.body, as: UTF8.self))
        guard let ref = (try JSONSerialization.jsonObject(with: made.body) as? [String: Any])?["ref"] as? String else {
            throw XCTSkip("no ref for the new Channel")
        }
        return ref
    }

    /// The Account's order, with `moved` just before `before`.
    private func reorder(putting moved: String, before: String) async throws {
        let got = try await admin("/admin/channels")
        let list = (try JSONSerialization.jsonObject(with: got.body) as? [String: Any])?["list"] as? [[String: Any]] ?? []
        var refs = list.compactMap { $0["ref"] as? String }.filter { $0 != moved }
        refs.insert(moved, at: refs.firstIndex(of: before) ?? 0)
        let put = try await admin("/admin/channels/order", method: "PUT", body: ["refs": refs])
        XCTAssertEqual(put.status, 200, String(decoding: put.body, as: UTF8.self))
    }

    private func admin(_ path: String, method: String = "GET", body: [String: Any]? = nil) async throws -> HTTPAnswer {
        var c = URLComponents(string: http + path)!
        c.queryItems = [URLQueryItem(name: "token", value: token)]
        let request = HTTPRequest(method: method, url: c.string!,
                                  body: try body.map { try JSONSerialization.data(withJSONObject: $0) },
                                  headers: body == nil ? [:] : ["Content-Type": "application/json"])
        return try await URLSessionServiceHTTP().send(request)
    }
}
