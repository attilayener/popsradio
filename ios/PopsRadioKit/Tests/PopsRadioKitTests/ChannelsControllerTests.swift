import Foundation
import XCTest
@testable import PopsRadioKit

/// A paired Radio's Channels (#308; docs/protocol.md "The Channel List" and "Connecting";
/// docs/client-behaviour.md "The Channel list"): fetch the list with its ETag, join the
/// first Channel by reference (or the one last chosen), follow renames, reorders and
/// removals, and go back to the pairing screen on an empty list, `Not paired` or `Removed`.
@MainActor
final class ChannelsControllerTests: XCTestCase {
    typealias FakeHTTP = PairingControllerTests.FakeHTTP
    typealias FakeSleep = PairingControllerTests.FakeSleep

    let service = URL(string: "wss://pops-api.chrisbarlow.nz")!
    let kitchen = ListedChannel(ref: "kitchen0ref", name: "kitchen")
    let family = ListedChannel(ref: "family0ref", name: "family")
    let garden = ListedChannel(ref: "garden0ref", name: "garden")

    var connector: FakeConnector!
    var clock: FakeClock!
    var sleep: FakeSleep!
    var store: InMemoryRadioKeyStore!
    /// The controller's clock, which a test may move.
    var seconds: Double = 1_764_792_000

    override func setUp() async throws {
        connector = FakeConnector()
        clock = FakeClock()
        sleep = FakeSleep()
        store = InMemoryRadioKeyStore()
    }

    func listed(_ channels: [ListedChannel], etag: String = #""1""#, radio: String = "Pop's iPhone") -> HTTPAnswer {
        let list = channels.map { #"{"ref":"\#($0.ref)","name":"\#($0.name)"}"# }.joined(separator: ",")
        return HTTPAnswer(status: 200, body: Data(#"{"radio":"\#(radio)","list":[\#(list)]}"#.utf8), headers: ["etag": etag])
    }

    func error(_ status: Int, _ words: String, headers: [String: String] = [:]) -> HTTPAnswer {
        HTTPAnswer(status: status, body: Data(#"{"error":"\#(words)"}"#.utf8), headers: headers)
    }

    func controller(_ http: FakeHTTP, remembered: String? = nil) -> ChannelsController {
        let signer = ServiceSigner(keys: RadioKeys(store: store), http: http)
        return ChannelsController(signer: signer, service: service, token: "t0k", connector: connector, clock: clock,
                                  remembered: remembered, jitter: { 0 }, now: { [unowned self] in Date(timeIntervalSince1970: self.seconds) }, sleep: { [sleep] in try await sleep!.sleep($0) })
    }

    func params(_ url: String) -> [String: String] {
        Dictionary((URLComponents(string: url)?.queryItems ?? []).map { ($0.name, $0.value ?? "") }, uniquingKeysWith: { a, _ in a })
    }

    /// Lets other tasks run until `done` holds, or fails.
    func settle(_ what: String, _ done: @escaping () -> Bool) async {
        var tries = 0
        while !done() && tries < 2_000 {
            await Task.yield()
            tries += 1
        }
        XCTAssertTrue(done(), "timed out waiting until \(what)")
    }

    /// Started, with the first list answered and the first Channel joined.
    func started(_ http: FakeHTTP, remembered: String? = nil) async -> ChannelsController {
        let c = controller(http, remembered: remembered)
        c.start()
        await settle("the list is fetched and the Radio asleep till the next") { self.sleep.sleepers == 1 }
        return c
    }

    // MARK: - Fetching and joining

    func testItFetchesItsListSignedWithNoTokenAndJoinsTheFirstChannelByReference() async throws {
        let http = FakeHTTP([listed([kitchen, family])])
        let c = controller(http)
        var made: [ChannelSession] = []
        c.onSession = { s in
            XCTAssertEqual(s.state, .stopped, "told before it starts, so the app can wire it")
            made.append(s)
        }
        XCTAssertEqual(c.state, .starting)
        c.start()
        await settle("asleep") { self.sleep.sleepers == 1 }

        let r = http.sent[0]
        XCTAssertEqual(r.method, "GET")
        XCTAssertTrue(r.url.hasPrefix("https://pops-api.chrisbarlow.nz/radio/channels?key="), r.url)
        XCTAssertFalse(r.url.contains("token="), "the signature is enough")
        XCTAssertNil(r.headers["If-None-Match"], "no ETag yet")

        XCTAssertEqual(c.state, .channels)
        XCTAssertEqual(c.list, ChannelList(radio: "Pop's iPhone", list: [kitchen, family]))
        XCTAssertEqual(c.current, kitchen)
        XCTAssertEqual(made.count, 1)
        let url = connector.last.url.absoluteString
        XCTAssertTrue(url.hasPrefix("wss://pops-api.chrisbarlow.nz/ref/kitchen0ref/ws?token=t0k&key="), url)
        XCTAssertNil(params(url)["name"], "the service takes the Radio's own name")
        for p in ["ts", "nonce", "sig"] { XCTAssertNotNil(params(url)[p], p) }
        XCTAssertEqual(sleep.requests, [3600], "at least hourly while running")
    }

    func testItKeepsTheChannelLastChosenWhileItIsListed() async {
        let c = await started(FakeHTTP([listed([kitchen, family])]), remembered: family.ref)
        XCTAssertEqual(c.current, family)
    }

    func testTheChannelLastChosenNoLongerListedGivesTheFirst() async {
        let c = await started(FakeHTTP([listed([kitchen, family])]), remembered: "gone0ref")
        XCTAssertEqual(c.current, kitchen)
    }

    func testTheNextFetchSendsTheETagAnd304KeepsEverything() async {
        let http = FakeHTTP([listed([kitchen, family], etag: #""7""#), HTTPAnswer(status: 304)])
        let c = await started(http)
        connector.last.open()
        connector.last.join()
        sleep.wake()
        await settle("asked again") { http.sent.count == 2 && self.sleep.sleepers == 1 }
        XCTAssertEqual(http.sent[1].headers["If-None-Match"], #""7""#)
        XCTAssertEqual(connector.sockets.count, 1, "the connection is left alone")
        XCTAssertEqual(c.current, kitchen)
        XCTAssertEqual(c.state, .channels)
    }

    // MARK: - A new list

    /// Delivers `channels` on the joined connection and lets the fetch it causes finish.
    func channelsMessage(_ http: FakeHTTP) async {
        let before = http.sent.count
        connector.last.say(#"{"t":"channels"}"#)
        await settle("fetched again") { http.sent.count == before + 1 && self.sleep.sleepers == 1 }
    }

    func testARenameIsShownAndTheConnectionLeftAlone() async {
        let http = FakeHTTP([listed([kitchen, family]), listed([ListedChannel(ref: kitchen.ref, name: "cooking"), family], etag: #""2""#)])
        let c = await started(http)
        connector.last.open()
        connector.last.join()
        await channelsMessage(http)
        XCTAssertEqual(c.current, ListedChannel(ref: kitchen.ref, name: "cooking"))
        XCTAssertEqual(connector.sockets.count, 1)
        XCTAssertNil(connector.last.closedWith)
    }

    func testANewOrderChangesThePickerAndNothingElse() async {
        let http = FakeHTTP([listed([kitchen, family, garden]), listed([garden, family, kitchen], etag: #""2""#)])
        let c = await started(http)
        connector.last.open()
        connector.last.join()
        await channelsMessage(http)
        XCTAssertEqual(c.list?.list, [garden, family, kitchen])
        XCTAssertEqual(c.current, kitchen, "still on it, though it's now last")
        XCTAssertEqual(connector.sockets.count, 1)
    }

    func testItsChannelGoneFromTheListLeavesItAndJoinsTheFirst() async {
        let http = FakeHTTP([listed([kitchen, family]), listed([family, garden], etag: #""2""#)])
        let c = await started(http)
        var chosen: [String] = []
        c.onChosen = { chosen.append($0) }
        let old = connector.last
        old.open()
        old.join()
        await channelsMessage(http)
        XCTAssertNotNil(old.closedWith, "left the old Channel")
        XCTAssertEqual(c.current, family)
        XCTAssertTrue(connector.last.url.absoluteString.contains("/ref/family0ref/ws?"))
        XCTAssertEqual(chosen, [family.ref])
    }

    func testAnEmptyListGoesBackToThePairingScreen() async {
        let http = FakeHTTP([listed([kitchen]), listed([], etag: #""2""#)])
        let c = await started(http)
        var unpaired = 0
        c.onUnpaired = { unpaired += 1 }
        let old = connector.last
        old.open()
        old.join()
        connector.last.say(#"{"t":"channels"}"#)
        await settle("the pairing screen") { c.state == .pairing }
        XCTAssertNotNil(old.closedWith)
        XCTAssertNil(c.session)
        XCTAssertNil(c.current)
        XCTAssertEqual(unpaired, 1)
        await settle("no more asking") { !c.isAsking }
    }

    // MARK: - Refusals of the list

    func testNotPairedGoesToThePairingScreen() async {
        let c = controller(FakeHTTP([error(403, "Not paired")]))
        var unpaired = 0
        c.onUnpaired = { unpaired += 1 }
        c.start()
        await settle("the pairing screen") { c.state == .pairing }
        XCTAssertEqual(unpaired, 1)
        XCTAssertEqual(connector.sockets.count, 0)
        await settle("no more asking") { !c.isAsking }
    }

    func testRemovedMakesANewKeyAndGoesToThePairingScreen() async throws {
        let http = FakeHTTP([error(410, "Removed")])
        let c = controller(http)
        c.start()
        await settle("the pairing screen") { c.state == .pairing }
        let old = params(http.sent[0].url)["key"]
        let signer = ServiceSigner(keys: RadioKeys(store: store), http: http)
        XCTAssertNotEqual(params(try signer.signedURL(method: "GET", url: "https://x/radio/pair"))["key"], old)
    }

    func testTooManyWaitsForRetryAfter() async {
        let http = FakeHTTP([error(429, "Too many", headers: ["retry-after": "7"]), listed([kitchen])])
        let c = controller(http)
        c.start()
        await settle("asleep") { self.sleep.sleepers == 1 }
        XCTAssertEqual(sleep.requests, [7])
        sleep.wake()
        await settle("joined") { c.current == self.kitchen }
    }

    func testNoAnswerShowsWhyAndTriesAgainBackingOff() async {
        let http = FakeHTTP([nil, nil, listed([kitchen])])
        let c = controller(http)
        c.start()
        await settle("asleep") { self.sleep.sleepers == 1 }
        XCTAssertEqual(c.problem, "Can't reach the Channel service")
        XCTAssertEqual(c.state, .starting)
        sleep.wake()
        await settle("asleep again") { self.sleep.requests.count == 2 && self.sleep.sleepers == 1 }
        sleep.wake()
        await settle("joined and asleep") { c.current == self.kitchen && self.sleep.requests.count == 3 }
        XCTAssertEqual(sleep.requests, [5, 10, 3600])
        XCTAssertNil(c.problem)
    }

    // MARK: - Refusals of the join, and closing reasons

    func testAJoinRefusedWith404FetchesTheListAgain() async {
        let http = FakeHTTP([listed([kitchen, family]), listed([family], etag: #""2""#)])
        let c = await started(http)
        connector.last.refuse(404)
        await settle("on the first Channel of the new list") { c.current == self.family }
        XCTAssertEqual(http.sent.count, 2)
    }

    func testAJoinRefusedAgainAndAgainWithTheSameListBacksOff() async {
        let http = FakeHTTP([listed([kitchen]), HTTPAnswer(status: 304), HTTPAnswer(status: 304)])
        let c = await started(http)
        connector.last.refuse(404)
        await settle("joined again at once") { self.connector.sockets.count == 2 && self.sleep.sleepers == 1 }
        connector.last.refuse(404)
        await settle("waiting before the next try") { self.sleep.requests.count == 3 && self.sleep.sleepers == 1 }
        XCTAssertEqual(sleep.requests, [3600, 3600, 5], "the second refusal waits 5 s")
        XCTAssertEqual(http.sent.count, 2)
        sleep.wake()
        await settle("tried again") { self.connector.sockets.count == 3 }
        XCTAssertEqual(c.current, kitchen)
    }

    func testAChannelArchivedUnderItFetchesTheListAgain() async {
        let http = FakeHTTP([listed([kitchen, family]), listed([family], etag: #""2""#)])
        let c = await started(http)
        connector.last.open()
        connector.last.join()
        connector.last.drop(code: 1000, reason: "archived")
        await settle("on the first Channel of the new list") { c.current == self.family }
    }

    func testAJoinRefusedNotPairedGoesToThePairingScreen() async {
        let c = await started(FakeHTTP([listed([kitchen])]))
        connector.last.refuse(403)
        await settle("the pairing screen") { c.state == .pairing }
    }

    func testAJoinRefusedRemovedMakesANewKeyAndGoesToThePairingScreen() async throws {
        let http = FakeHTTP([listed([kitchen])])
        let c = await started(http)
        let old = params(connector.last.url.absoluteString)["key"]
        connector.last.refuse(410)
        await settle("the pairing screen") { c.state == .pairing }
        let signer = ServiceSigner(keys: RadioKeys(store: store), http: http)
        XCTAssertNotEqual(params(try signer.signedURL(method: "GET", url: "https://x/radio/pair"))["key"], old)
    }

    func testPairedAgainFetchesTheListAndJoins() async {
        let http = FakeHTTP([error(403, "Not paired"), listed([kitchen])])
        let c = controller(http)
        c.start()
        await settle("the pairing screen") { c.state == .pairing }
        c.paired()
        await settle("joined") { c.current == self.kitchen }
        XCTAssertEqual(c.state, .channels)
    }

    // MARK: - Choosing a Channel

    func testSwipingMovesThroughTheListInOrder() async {
        let c = await started(FakeHTTP([listed([kitchen, family, garden])]))
        var chosen: [String] = []
        c.onChosen = { chosen.append($0) }
        c.swipe(by: 1)
        XCTAssertEqual(c.current, family)
        XCTAssertTrue(connector.last.url.absoluteString.contains("/ref/family0ref/ws?"))
        XCTAssertNotNil(connector.sockets[0].closedWith, "one connection is one Channel")
        c.swipe(by: -1)
        c.swipe(by: -1)
        XCTAssertEqual(c.current, garden, "wrapping round")
        XCTAssertEqual(chosen, [family.ref, kitchen.ref, garden.ref])
    }

    func testChoosingFromTheWholeList() async {
        let c = await started(FakeHTTP([listed([kitchen, family, garden])]))
        c.choose(garden.ref)
        XCTAssertEqual(c.current, garden)
        let sockets = connector.sockets.count
        c.choose(garden.ref)
        XCTAssertEqual(connector.sockets.count, sockets, "already on it")
        c.choose("not0listed")
        XCTAssertEqual(c.current, garden)
    }

    func testASwipeWithOneChannelStaysPut() async {
        let c = await started(FakeHTTP([listed([kitchen])]))
        c.swipe(by: 1)
        XCTAssertEqual(connector.sockets.count, 1)
        XCTAssertEqual(c.current, kitchen)
    }

    // MARK: - Foreground and background

    func testStoppingLeavesTheChannelAndStopsAskingAndStartingComesBack() async {
        let http = FakeHTTP([listed([kitchen]), HTTPAnswer(status: 304)])
        let c = await started(http)
        connector.last.open()
        connector.last.join()
        c.stop()
        XCTAssertEqual(c.session?.state, .stopped)
        await settle("no more asking") { !c.isAsking }
        c.start()
        XCTAssertEqual(c.session?.state, .connecting)
        await settle("fetched on coming back") { http.sent.count == 2 }
    }

    // MARK: - A closed Account (#450; docs/protocol.md "Closed Accounts")

    func closed(_ retryAfter: String? = "60") -> HTTPAnswer {
        error(423, "Account closed", headers: retryAfter.map { ["retry-after": $0] } ?? [:])
    }

    /// Joined to kitchen, then the next fetches answer `answers`.
    func onKitchen(then answers: HTTPAnswer?...) async -> (ChannelsController, FakeHTTP) {
        let http = FakeHTTP([listed([kitchen, family])] + answers)
        let c = await started(http)
        connector.last.open()
        connector.last.join()
        return (c, http)
    }

    /// The Account is closed, and nothing else: its key, list and Channel are kept.
    func assertClosedKeepingEverything(_ c: ChannelsController, key: String?, file: StaticString = #filePath, line: UInt = #line) throws {
        XCTAssertEqual(c.state, .closed, file: file, line: line)
        XCTAssertEqual(c.current, kitchen, "its Channel is kept", file: file, line: line)
        XCTAssertEqual(c.list?.list, [kitchen, family], "its list is kept", file: file, line: line)
        XCTAssertNil(c.problem, "no reason, no date", file: file, line: line)
        let signer = ServiceSigner(keys: RadioKeys(store: store), http: FakeHTTP([]))
        XCTAssertEqual(params(try signer.signedURL(method: "GET", url: "https://x/radio/channels"))["key"], key, "its key is kept", file: file, line: line)
    }

    func testClosedKeepsEverythingAndSendsNothingFor60s() async throws {
        let (c, http) = await onKitchen(then: listed([kitchen, family]))
        var unpaired = 0
        c.onUnpaired = { unpaired += 1 }
        let key = params(http.sent[0].url)["key"]
        connector.last.drop(code: 1000, reason: "closed")
        await settle("waiting to check") { self.sleep.requests.count == 2 && self.sleep.sleepers == 1 }
        try assertClosedKeepingEverything(c, key: key)
        XCTAssertEqual(sleep.requests.last, 60, "a close carries no Retry-After: 60 s")
        XCTAssertEqual(http.sent.count, 1, "nothing sent meanwhile")
        XCTAssertEqual(connector.sockets.count, 1)
        XCTAssertEqual(unpaired, 0, "never the pairing screen")

        sleep.wake() // 60 s on: the check is a fetch of its list, which says it's open again
        await settle("back on its Channel") { c.state == .channels && self.connector.sockets.count == 2 }
        XCTAssertEqual(c.current, kitchen)
        XCTAssertTrue(connector.last.url.absoluteString.contains("/ref/kitchen0ref/ws"), "quietly back on its Channel")
    }

    func testA423ListWaitsItsRetryAfterAndChecksEveryRetryAfter() async throws {
        let (c, http) = await onKitchen(then: closed("120"), closed("90"), listed([kitchen, family], etag: #""2""#))
        let key = params(http.sent[0].url)["key"]
        sleep.wake()
        await settle("closed") { c.state == .closed && self.sleep.requests.count == 2 && self.sleep.sleepers == 1 }
        try assertClosedKeepingEverything(c, key: key)
        XCTAssertNotNil(connector.last.closedWith, "off the Channel")
        XCTAssertEqual(sleep.requests.last, 120)
        sleep.wake()
        await settle("still closed") { self.sleep.requests.count == 3 && self.sleep.sleepers == 1 }
        XCTAssertEqual(sleep.requests.last, 90, "each 423's own Retry-After")
        XCTAssertEqual(c.state, .closed)
        XCTAssertEqual(connector.sockets.count, 1, "no join while closed")
        sleep.wake()
        await settle("open again") { c.state == .channels && self.connector.sockets.count == 2 }
        XCTAssertEqual(c.current, kitchen)
    }

    func testA423WithNoRetryAfterWaits60s() async {
        let (c, _) = await onKitchen(then: closed(nil))
        sleep.wake()
        await settle("closed") { c.state == .closed && self.sleep.requests.count == 2 && self.sleep.sleepers == 1 }
        XCTAssertEqual(sleep.requests.last, 60)
    }

    func testErasedWhileClosedGoesToThePairingScreen() async {
        let (c, _) = await onKitchen(then: closed(), error(403, "Not paired"))
        var unpaired = 0
        c.onUnpaired = { unpaired += 1 }
        sleep.wake()
        await settle("closed") { c.state == .closed && self.sleep.sleepers == 1 }
        sleep.wake()
        await settle("the pairing screen") { c.state == .pairing }
        XCTAssertEqual(unpaired, 1)
    }

    func testComingBackToTheFrontChecksOnceButNeverSoonerThanRetryAfter() async {
        let (c, http) = await onKitchen(then: closed("60"), listed([kitchen, family]))
        sleep.wake()
        await settle("closed") { c.state == .closed && self.sleep.sleepers == 1 }
        c.stop()
        await settle("no more asking") { !c.isAsking }
        seconds += 20
        c.start()
        await settle("waiting out the rest") { self.sleep.requests.count == 3 && self.sleep.sleepers == 1 }
        XCTAssertEqual(sleep.requests.last, 40, "the rest of the Retry-After")
        XCTAssertEqual(http.sent.count, 2)
        XCTAssertEqual(connector.sockets.count, 1, "the session isn't started while closed")
        c.stop()
        await settle("no more asking") { !c.isAsking }
        seconds += 100
        c.start()
        await settle("checked at once") { http.sent.count == 3 && c.state == .channels }
    }

    func testAnother423WhileClosedDoesNotPutTheCheckOff() async {
        let (c, http) = await onKitchen(then: closed("60"))
        sleep.wake()
        await settle("closed") { c.state == .closed && self.sleep.requests.count == 2 && self.sleep.sleepers == 1 }
        c.accountClosed(wait: 120) // say, scrolling back through the Transcripts got a 423
        for _ in 0..<50 { await Task.yield() }
        XCTAssertEqual(sleep.requests.count, 2, "the check already waiting stands")
        XCTAssertEqual(http.sent.count, 2)
    }

    func testNoAnswerWhileClosedStaysClosedAndWaitsAMinuteNotFiveSeconds() async {
        let (c, _) = await onKitchen(then: closed("60"), nil)
        sleep.wake()
        await settle("closed") { c.state == .closed && self.sleep.requests.count == 2 && self.sleep.sleepers == 1 }
        sleep.wake()
        await settle("no answer") { self.sleep.requests.count == 3 && self.sleep.sleepers == 1 }
        XCTAssertEqual(sleep.requests.last, 60)
        XCTAssertEqual(c.state, .closed)
        XCTAssertNil(c.problem, "no reason shown")
    }

    func testAPressChecksAtMostOnceAMinuteAndNeverSoonerThanRetryAfter() async {
        let (c, http) = await onKitchen(then: closed("60"), closed("60"), listed([kitchen, family]))
        sleep.wake()
        await settle("closed") { c.state == .closed && self.sleep.sleepers == 1 }
        seconds += 30
        c.pressed()
        for _ in 0..<50 { await Task.yield() }
        XCTAssertEqual(http.sent.count, 2, "too soon after the 423")
        seconds += 30
        c.pressed()
        await settle("checked") { http.sent.count == 3 && self.sleep.sleepers == 1 }
        seconds += 30
        c.pressed()
        for _ in 0..<50 { await Task.yield() }
        XCTAssertEqual(http.sent.count, 3, "at most once a minute")
        seconds += 30
        c.pressed()
        await settle("checked again") { http.sent.count == 4 && c.state == .channels }
        c.pressed()
        XCTAssertEqual(http.sent.count, 4, "open: a press is just a press")
    }
}
