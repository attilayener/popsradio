import XCTest
@testable import PopsRadioKit

/// One connection to one Channel, joined by name (docs/protocol.md "Connecting",
/// "Keeping the Connection Alive", "Reconnecting"; docs/client-behaviour.md), driven
/// through a fake WebSocket and a fake clock.
final class ChannelSessionTests: XCTestCase {
    var connector: FakeConnector!
    var clock: FakeClock!
    var jitter = 0.0

    override func setUp() {
        connector = FakeConnector()
        clock = FakeClock()
        jitter = 0
    }

    func session(channel: String = "kitchen", name: String = "Pop") -> ChannelSession {
        let address = ChannelAddress(base: URL(string: "wss://pops-api.chrisbarlow.nz")!, channel: channel, name: name, token: "t0k")
        return ChannelSession(address: address, connector: connector, clock: clock, jitter: { [unowned self] in jitter })
    }

    func testStartingOpensTheNameUrlOfferingOverlineV1AndShowsConnecting() {
        let s = session()
        s.start()
        XCTAssertEqual(connector.sockets.count, 1)
        XCTAssertEqual(connector.last.url.absoluteString, "wss://pops-api.chrisbarlow.nz/channel/kitchen/ws?token=t0k&name=Pop")
        XCTAssertEqual(connector.last.protocols, ["overline.v1"])
        XCTAssertEqual(s.state, .connecting)
        XCTAssertEqual(s.screen, .connecting)
    }

    func testJoinedShowsReadyWithTheMembersOnTheChannel() {
        let s = session()
        s.start()
        connector.last.open()
        connector.last.join(you: 3, [(1, "Nana"), (3, "Pop")])
        XCTAssertEqual(s.state, .onChannel)
        XCTAssertEqual(s.you, 3)
        XCTAssertEqual(s.screen, .ready)
        XCTAssertEqual(s.members.map(\.name), ["Nana", "Pop"])
    }

    func testMemberMessagesKeepTheListUpToDate() {
        let s = session()
        s.start()
        connector.last.open()
        connector.last.join(you: 3, [(1, "Nana"), (3, "Pop")])
        connector.last.say(#"{"t":"member","id":2,"name":"Aunty Jo","present":true}"#)
        XCTAssertEqual(s.members.map(\.name), ["Nana", "Aunty Jo", "Pop"])
        connector.last.say(#"{"t":"member","id":1,"name":"Nana","present":false}"#)
        XCTAssertEqual(s.members.map(\.name), ["Aunty Jo", "Pop"])
        // A Member's name is the last one seen for that sender id, even after they go off.
        XCTAssertEqual(s.name(of: 1), "Nana")
        XCTAssertNil(s.name(of: 9))
    }

    func testEveryChangeIsReported() {
        let s = session()
        var changes = 0
        s.onChange = { changes += 1 }
        s.start()
        connector.last.open()
        connector.last.join()
        connector.last.say(#"{"t":"member","id":2,"name":"Jo","present":true}"#)
        XCTAssertEqual(changes, 3)
    }

    // MARK: Reconnecting: 1 s, doubling to 30 s, plus up to 1 s of jitter

    /// Drops the current socket, then returns how long the session waited before opening the next.
    func waitAfterDrop(_ drop: (FakeSocket) -> Void) -> TimeInterval {
        let before = connector.sockets.count
        drop(connector.last)
        let start = clock.now
        for _ in 0..<400 where connector.sockets.count == before { clock.advance(by: 0.125) }
        XCTAssertEqual(connector.sockets.count, before + 1, "never reconnected")
        return clock.now - start
    }

    func testReconnectsAfter1sDoublingTo30s() {
        let s = session()
        s.start()
        var waits: [TimeInterval] = []
        for _ in 0..<7 { waits.append(waitAfterDrop { $0.refuse(nil) }) }
        XCTAssertEqual(waits, [1, 2, 4, 8, 16, 30, 30])
        XCTAssertEqual(s.state, .connecting)
    }

    func testEachWaitHasUpToASecondOfJitter() {
        let s = session()
        s.start()
        jitter = 0.5
        XCTAssertEqual(waitAfterDrop { $0.drop() }, 1.5)
        jitter = 0.999
        XCTAssertEqual(waitAfterDrop { $0.drop() }, 3, accuracy: 0.125)
    }

    func testOnlyAGoodJoinedResetsTheWait() {
        let s = session()
        s.start()
        XCTAssertEqual(waitAfterDrop { $0.refuse(nil) }, 1)
        connector.last.open() // opened, but no joined yet
        XCTAssertEqual(waitAfterDrop { $0.drop() }, 2)
        connector.last.open()
        connector.last.join()
        XCTAssertEqual(s.state, .onChannel)
        XCTAssertEqual(waitAfterDrop { $0.drop() }, 1)
    }

    func testWhileWaitingItSaysItIsReconnecting() {
        let s = session()
        s.start()
        connector.last.open()
        connector.last.join()
        connector.last.drop()
        XCTAssertEqual(s.state, .reconnecting)
        XCTAssertNil(s.you)
        clock.advance(by: 1)
        XCTAssertEqual(s.state, .connecting)
    }

    func testALateEventFromAnOldSocketIsIgnored() {
        let s = session()
        s.start()
        let old = connector.last
        old.drop()
        clock.advance(by: 1)
        connector.last.open()
        connector.last.join(you: 4, [(4, "Pop")])
        old.join(you: 9, [(9, "Ghost")])
        old.drop()
        XCTAssertEqual(s.state, .onChannel)
        XCTAssertEqual(s.members.map(\.name), ["Pop"])
    }

    // MARK: A short drop keeps the screen for up to 2 s (docs/client-behaviour.md)

    func joinedSession() -> ChannelSession {
        let s = session()
        s.start()
        connector.last.open()
        connector.last.join(you: 1, [(1, "Nana"), (2, "Pop")])
        return s
    }

    func testAShortDropKeepsReadyAndTheNamesFor2s() {
        let s = joinedSession()
        jitter = 0.9
        connector.last.drop()
        clock.advance(by: 1.9) // retried at 1.9 s; still not joined
        XCTAssertEqual(s.state, .connecting)
        XCTAssertEqual(s.screen, .ready)
        XCTAssertEqual(s.members.map(\.name), ["Nana", "Pop"])
        clock.advance(by: 0.1)
        XCTAssertEqual(s.screen, .connecting)
        XCTAssertEqual(s.members, [])
    }

    func testTheGraceEndingIsReportedOnTheDot() {
        let s = joinedSession()
        jitter = 0.5
        connector.last.drop()
        var connectingAt: [TimeInterval] = []
        s.onChange = { if s.screen == .connecting { connectingAt.append(self.clock.now) } }
        clock.advance(by: 3)
        XCTAssertEqual(connectingAt, [2])
    }

    func testRejoiningWithinTheGraceNeverShowsConnecting() {
        let s = joinedSession()
        connector.last.drop()
        var seen: [ChannelSession.Screen] = []
        s.onChange = { seen.append(s.screen) }
        clock.advance(by: 1)
        connector.last.open()
        connector.last.join(you: 1, [(1, "Nana")])
        clock.advance(by: 5)
        XCTAssertFalse(seen.contains(.connecting))
        XCTAssertEqual(s.members.map(\.name), ["Nana"])
    }

    func testAFailedRejoinDoesNotBuyMoreGrace() {
        let s = joinedSession()
        connector.last.drop()
        clock.advance(by: 1)
        connector.last.refuse(nil) // the retry failed at 1 s
        clock.advance(by: 1)
        XCTAssertEqual(s.screen, .connecting)
    }

    // MARK: Keeping the connection alive: ping every 30 s, down with no pong in 10 s

    func testPingsEvery30sOnceOpen() {
        let s = joinedSession()
        let socket = connector.last
        clock.advance(by: 29.5)
        XCTAssertEqual(socket.sentText, [])
        clock.advance(by: 0.5)
        XCTAssertEqual(socket.sentText, [#"{"t":"ping"}"#])
        socket.say(#"{"t":"pong"}"#)
        clock.advance(by: 30)
        XCTAssertEqual(socket.sentText.count, 2)
        XCTAssertEqual(s.state, .onChannel)
        socket.say(#"{"t":"pong"}"#)
        clock.advance(by: 15)
        XCTAssertEqual(connector.sockets.count, 1, "answered pings keep the connection")
    }

    func testNoPongIn10sTakesTheLinkDownAndReconnects() {
        let s = joinedSession()
        let socket = connector.last
        clock.advance(by: 39.5)
        XCTAssertEqual(s.state, .onChannel)
        XCTAssertNil(socket.closedWith)
        clock.advance(by: 0.5)
        XCTAssertNotNil(socket.closedWith)
        XCTAssertEqual(s.state, .reconnecting)
        clock.advance(by: 1)
        XCTAssertEqual(connector.sockets.count, 2)
        clock.advance(by: 60)
        XCTAssertEqual(socket.sentText.count, 1, "the old socket's pings stop")
    }

    func testStartingShowsConnectingAtOnceWithNoGrace() {
        let s = session()
        s.start()
        XCTAssertEqual(s.screen, .connecting)
        connector.last.refuse(nil)
        XCTAssertEqual(s.screen, .connecting)
    }

    // MARK: The subprotocol (docs/protocol.md "When they disagree")

    func testASubprotocolNotOfferedFailsTheConnectionAndRetries() {
        let s = session()
        s.start()
        let socket = connector.last
        socket.open(selecting: "chat")
        XCTAssertNotNil(socket.closedWith)
        XCTAssertEqual(s.state, .reconnecting)
        clock.advance(by: 1)
        XCTAssertEqual(connector.sockets.count, 2)
    }

    func testJoinedWithTheWrongVersionClosesWith1002AndRetries() {
        let s = session()
        s.start()
        let socket = connector.last
        socket.open()
        socket.say(#"{"t":"joined","v":2,"you":1,"members":[],"talking":null,"private":false}"#)
        XCTAssertEqual(socket.closedWith?.code, 1002)
        XCTAssertEqual(s.state, .reconnecting)
        XCTAssertNil(s.you)
    }

    func testNoSubprotocolBackIsFineWhenJoinedSaysV1() {
        let s = session()
        s.start()
        connector.last.open(selecting: nil)
        connector.last.join()
        XCTAssertEqual(s.state, .onChannel)
    }

    // MARK: Closed for good: reconnecting won't mend it

    func testRefusalsThatNeedAPersonEndIt() {
        for (status, why) in [(400, ChannelSession.Refusal.noSuchChannel), (401, .wrongToken), (404, .noSuchChannel)] {
            setUp()
            let s = session()
            s.start()
            connector.last.refuse(status)
            XCTAssertEqual(s.state, .closed(why), "HTTP \(status)")
            clock.advance(by: 120)
            XCTAssertEqual(connector.sockets.count, 1, "HTTP \(status) shouldn't retry")
        }
    }

    func testAFullChannelIsTriedAgain() {
        let s = session()
        s.start()
        connector.last.refuse(409)
        XCTAssertEqual(s.state, .reconnecting)
    }

    func testArchivedOrDeletedEndsIt() {
        for reason in ["archived", "deleted"] {
            setUp()
            let s = joinedSession()
            connector.last.drop(code: 1000, reason: reason)
            XCTAssertEqual(s.state, .closed(.channelGone))
            XCTAssertEqual(s.screen, .closed(.channelGone))
            clock.advance(by: 120)
            XCTAssertEqual(connector.sockets.count, 1)
        }
    }

    // MARK: Leaving and coming back (foreground only, #293)

    func testStoppingLeavesTheChannelAndStopsEverything() {
        let s = joinedSession()
        let socket = connector.last
        s.stop()
        XCTAssertEqual(socket.closedWith?.code, 1000)
        XCTAssertEqual(s.state, .stopped)
        XCTAssertEqual(s.screen, .connecting)
        XCTAssertEqual(s.members, [])
        clock.advance(by: 120)
        XCTAssertEqual(connector.sockets.count, 1)
        XCTAssertEqual(socket.sentText, [])
        XCTAssertEqual(clock.pending, 0)
    }

    func testStartingAgainJoinsAtOnceWithTheFirstWait() {
        let s = session()
        s.start()
        for _ in 0..<4 { _ = waitAfterDrop { $0.refuse(nil) } }
        s.stop()
        s.start()
        XCTAssertEqual(connector.sockets.count, 6)
        XCTAssertEqual(waitAfterDrop { $0.refuse(nil) }, 1)
    }

    func testStartingWhileOnIsANoOp() {
        let s = joinedSession()
        s.start()
        XCTAssertEqual(connector.sockets.count, 1)
        XCTAssertEqual(s.state, .onChannel)
    }

    // MARK: The rest of the wire, for the Floor and audio (#300, #301)

    func testTheRestOfTheWireIsPassedOn() {
        let s = joinedSession()
        var heard: [ServiceMessage] = []
        var frames: [Frame] = []
        s.onMessage = { heard.append($0) }
        s.onFrame = { frames.append($0) }
        connector.last.say(#"{"t":"talking","who":2}"#)
        connector.last.say(#"{"t":"pong"}"#)
        connector.last.events(.binary(Data([1, 0, 0, 2, 0, 7, 0, 0, 0xAA])))
        connector.last.events(.binary(Data([1, 0, 0]))) // too short: dropped
        XCTAssertEqual(heard, [.talking(who: 2)])
        XCTAssertEqual(frames.map(\.header), [FrameHeader(codec: .pcm16, sender: 2, spurt: 7, seq: 0)])
        XCTAssertEqual(frames.first?.payload, Data([0xAA]))
    }

    func testSendsControlMessagesAndFramesWhileOn() {
        let s = session()
        XCTAssertFalse(s.send(.floor))
        s.start()
        let frame = Frame(header: FrameHeader(codec: .pcm16, sender: 1, spurt: 0, seq: 0), payload: Data([0xAB]))
        XCTAssertFalse(s.send(frame), "no Frames before joined")
        connector.last.open()
        connector.last.join()
        XCTAssertTrue(s.send(.floor))
        XCTAssertTrue(s.send(frame))
        XCTAssertEqual(connector.last.sentText, [#"{"t":"floor"}"#])
        XCTAssertEqual(connector.last.sentData, [Data([1, 0, 0, 1, 0, 0, 0, 0, 0xAB])])
    }

    func testStartingAfterARefusalTriesAgain() {
        let s = session()
        s.start()
        connector.last.refuse(401)
        s.start() // a person fixed the token
        XCTAssertEqual(connector.sockets.count, 2)
        XCTAssertEqual(s.state, .connecting)
    }

    // MARK: - A closed Account (RFC 0008; docs/protocol.md "Closed Accounts")

    func testAnUnknownCloseReasonIsADrop() {
        let s = session()
        s.start()
        connector.last.open()
        connector.last.join()
        connector.last.drop(code: 1000, reason: "frobbed")
        XCTAssertEqual(s.state, .reconnecting)
        clock.advance(by: 1)
        XCTAssertEqual(connector.sockets.count, 2, "rejoined with the usual backoff")
    }

    func testClosedShowsTheAccountClosedAndJoinsAgainNoSoonerThan60s() {
        let s = session()
        var why: [ChannelSession.Refusal] = []
        s.onClosed = { why.append($0) }
        s.start()
        connector.last.open()
        connector.last.join()
        connector.last.drop(code: 1000, reason: "closed")
        XCTAssertEqual(s.state, .closed(.accountClosed))
        XCTAssertEqual(s.screen, .closed(.accountClosed))
        XCTAssertEqual(why, [.accountClosed])
        clock.advance(by: 59.9)
        XCTAssertEqual(connector.sockets.count, 1, "nothing sent for 60 s")
        clock.advance(by: 0.1)
        XCTAssertEqual(connector.sockets.count, 2, "joined by name, it checks again by joining")
        XCTAssertEqual(s.screen, .closed(.accountClosed), "still CLOSED while it checks")
        connector.last.open()
        connector.last.join()
        XCTAssertEqual(s.screen, .ready, "open again: back on its Channel")
    }

    func testA423JoinIsTheAccountClosedAndChecksAgainEvery60s() {
        let s = session()
        s.start()
        connector.last.refuse(423)
        XCTAssertEqual(s.screen, .closed(.accountClosed))
        for n in 2...4 {
            clock.advance(by: 59)
            XCTAssertEqual(connector.sockets.count, n - 1, "never sooner than 60 s")
            clock.advance(by: 1)
            XCTAssertEqual(connector.sockets.count, n)
            connector.last.refuse(423)
            XCTAssertEqual(s.screen, .closed(.accountClosed))
        }
    }

    func testStartingAgainWhileClosedWaitsOutThe60s() {
        let s = session()
        s.start()
        connector.last.refuse(423)
        clock.advance(by: 20)
        s.stop()
        clock.advance(by: 10)
        s.start() // back to the front 30 s after the 423
        XCTAssertEqual(connector.sockets.count, 1, "never sooner than the wait")
        XCTAssertEqual(s.screen, .closed(.accountClosed))
        clock.advance(by: 30)
        XCTAssertEqual(connector.sockets.count, 2)
        connector.last.refuse(423)
        s.stop()
        clock.advance(by: 300)
        s.start() // back after the wait: checks at once
        XCTAssertEqual(connector.sockets.count, 3)
    }
}
