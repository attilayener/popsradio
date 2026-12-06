import Foundation
import XCTest
@testable import PopsRadioKit

/// The Channel's Transcribe / Private mode (#305; docs/protocol.md "Private";
/// docs/client-behaviour.md "Private"). The R1's `ChannelModeTest` is the model.
final class ChannelModeTests: XCTestCase {
    let t0 = Date(timeIntervalSince1970: 1_796_505_240)

    func flip(_ on: Bool, _ name: String = "Chris") -> ChannelMode.Flip {
        ChannelMode.Flip(on: on, who: 2, name: name)
    }

    // MARK: - The mode, and what the screen says when it changes

    func testTranscribeUntilToldOtherwise() {
        let m = ChannelMode()
        XCTAssertFalse(m.isPrivate)
        XCTAssertNil(m.banner(now: t0))
    }

    func testJoiningSetsTheModeWithNoLine() {
        var m = ChannelMode()
        m.joined(isPrivate: true)
        XCTAssertTrue(m.isPrivate)
        XCTAssertNil(m.banner(now: t0), "joining is not a flip")
        m.joined(isPrivate: false)
        XCTAssertFalse(m.isPrivate)
    }

    func testAFlipSaysWhoForFiveSeconds() {
        var m = ChannelMode()
        m.flipped(flip(true), at: t0)
        XCTAssertTrue(m.isPrivate)
        XCTAssertEqual(m.banner(now: t0), "Chris turned Private on")
        XCTAssertEqual(m.banner(now: t0 + 4.999), "Chris turned Private on")
        XCTAssertNil(m.banner(now: t0 + 5))
        m.flipped(flip(false, "Pop"), at: t0 + 7)
        XCTAssertFalse(m.isPrivate)
        XCTAssertEqual(m.banner(now: t0 + 7), "Pop turned transcripts back on")
    }

    func testANewFlipReplacesTheLineAndStartsItsFiveSecondsAgain() {
        var m = ChannelMode()
        m.flipped(flip(true), at: t0)
        m.flipped(flip(false, "Pop"), at: t0 + 4)
        XCTAssertEqual(m.banner(now: t0 + 8), "Pop turned transcripts back on")
    }

    func testJoiningAgainLeavesTheLineItsFiveSeconds() {
        var m = ChannelMode()
        m.flipped(flip(true), at: t0)
        m.joined(isPrivate: true)
        XCTAssertEqual(m.banner(now: t0 + 1), "Chris turned Private on")
    }

    func testAFlipWithoutANameSaysSomeone() {
        XCTAssertEqual(ChannelMode.Flip(on: true, who: nil, name: nil).line, "Someone turned Private on")
        XCTAssertEqual(ChannelMode.Flip(on: false, who: 1, name: "").line, "Someone turned transcripts back on")
    }

    func testTheChipSaysPrivateOnOrOff() {
        var m = ChannelMode()
        XCTAssertEqual(m.chip, "Private: off")
        m.joined(isPrivate: true)
        XCTAssertEqual(m.chip, "Private: on")
    }

    func testTappingTheChipAsksForTheOtherMode() {
        var m = ChannelMode()
        XCTAssertEqual(m.tap, .privateMode(on: true))
        XCTAssertEqual(m.tap.text, #"{"t":"private","on":true}"#)
        m.joined(isPrivate: true)
        XCTAssertEqual(m.tap, .privateMode(on: false))
        XCTAssertTrue(m.isPrivate, "the mode changes when the service says, not on the tap")
    }

    // MARK: - Whether our Turn goes for its Transcript

    func testATurnInTranscribeIsSent() {
        var m = ChannelMode()
        m.turnStarted()
        XCTAssertTrue(m.turnEnded())
    }

    func testPrivateBeforeThePress() {
        var m = ChannelMode()
        m.joined(isPrivate: true)
        m.turnStarted()
        XCTAssertFalse(m.turnEnded())
    }

    func testPrivateTurnedOnMidTurn() {
        var m = ChannelMode()
        m.turnStarted()
        m.flipped(flip(true), at: t0)
        XCTAssertFalse(m.turnEnded())
    }

    func testPrivateTurnedOffMidTurnIsStillNotSent() {
        var m = ChannelMode()
        m.joined(isPrivate: true)
        m.turnStarted()
        m.flipped(flip(false), at: t0)
        XCTAssertFalse(m.isPrivate)
        XCTAssertFalse(m.turnEnded(), "Private at the press, so not sent though it ends in Transcribe")
    }

    func testPrivateForAMomentMidTurnByAnotherMember() {
        var m = ChannelMode()
        m.turnStarted()
        m.flipped(flip(true, "Nana"), at: t0)
        m.flipped(flip(false, "Nana"), at: t0 + 1)
        XCTAssertFalse(m.turnEnded(), "Private while it was held")
    }

    func testARejoinThatSaysPrivateMarksTheTurnGoingOn() {
        var m = ChannelMode()
        m.turnStarted()
        m.joined(isPrivate: true)
        m.joined(isPrivate: false)
        XCTAssertFalse(m.turnEnded())
    }

    func testTheNextTurnStartsAfresh() {
        var m = ChannelMode()
        m.turnStarted()
        m.flipped(flip(true), at: t0)
        m.flipped(flip(false), at: t0)
        XCTAssertFalse(m.turnEnded())
        m.turnStarted()
        XCTAssertTrue(m.turnEnded(), "Transcribe all through this one")
    }

    func testPrivateBetweenTurnsDoesNotMarkTheNext() {
        var m = ChannelMode()
        m.turnStarted()
        XCTAssertTrue(m.turnEnded())
        m.flipped(flip(true), at: t0)
        m.flipped(flip(false), at: t0)
        m.turnStarted()
        XCTAssertTrue(m.turnEnded())
    }

    func testATurnThatEndsWithoutAStartGoesByTheModeNow() {
        var m = ChannelMode()
        XCTAssertTrue(m.turnEnded())
        m.joined(isPrivate: true)
        XCTAssertFalse(m.turnEnded())
    }
}
