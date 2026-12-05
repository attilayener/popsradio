import XCTest
@testable import PopsRadioKit

/// The Floor, ported case for case from core/test_core.c's ptt tests (docs/protocol.md,
/// "Turn-Taking"). Each expected list is in the order the actions must be carried out.
final class FloorTests: XCTestCase {
    private func linked() -> Floor {
        var f = Floor()
        XCTAssertEqual(f.handle(.linkUp).inOrder, [])
        XCTAssertEqual(f.state, .ready)
        return f
    }

    func testTheActionsAreCarriedOutInBitOrder() {
        // Stop capture before sending end; flush the Pre-roll before end or the chirp.
        let all: Floor.Actions = [.roger, .sendEnd, .flushPreRoll, .stopCapture, .sendFloor]
        XCTAssertEqual(all.inOrder, [.sendFloor, .stopCapture, .flushPreRoll, .sendEnd, .roger])
    }

    func testNormalTurn() {
        var f = linked()
        XCTAssertEqual(f.handle(.down).inOrder, [.sendFloor, .startCapture])
        XCTAssertEqual(f.state, .requesting)
        XCTAssertEqual(f.handle(.granted).inOrder, [.flushPreRoll, .chirp])
        XCTAssertEqual(f.state, .talking)
        XCTAssertEqual(f.handle(.up).inOrder, [.stopCapture, .sendEnd])
        XCTAssertEqual(f.state, .ready)
    }

    func testQuickTap() {
        var f = linked()
        _ = f.handle(.down)
        XCTAssertEqual(f.handle(.up).inOrder, [.stopCapture])
        XCTAssertEqual(f.state, .requesting)
        XCTAssertEqual(f.handle(.granted).inOrder, [.flushPreRoll, .sendEnd])
        XCTAssertEqual(f.state, .ready)
    }

    func testDeniedWhileHeld() {
        var f = linked()
        _ = f.handle(.down)
        XCTAssertEqual(f.handle(.denied).inOrder, [.stopCapture, .discardPreRoll, .busy])
        XCTAssertEqual(f.state, .wait)
        XCTAssertEqual(f.handle(.up).inOrder, [])
        XCTAssertEqual(f.state, .ready)
    }

    func testDeniedAfterRelease() {
        var f = linked()
        _ = f.handle(.down)
        _ = f.handle(.up)
        XCTAssertEqual(f.handle(.denied).inOrder, [.discardPreRoll, .busy])
        XCTAssertEqual(f.state, .ready)
    }

    func testListenThenRoger() {
        var f = linked()
        XCTAssertEqual(f.handle(.otherTalking).inOrder, [])
        XCTAssertEqual(f.state, .listening)
        XCTAssertEqual(f.handle(.endOther).inOrder, [.roger])
        XCTAssertEqual(f.state, .ready)
    }

    func testPressWhileListening() {
        var f = linked()
        _ = f.handle(.otherTalking)
        XCTAssertEqual(f.handle(.down).inOrder, [.sendFloor, .startCapture])
        XCTAssertEqual(f.handle(.denied).inOrder, [.stopCapture, .discardPreRoll, .busy])
        XCTAssertEqual(f.state, .wait)
        XCTAssertEqual(f.handle(.up).inOrder, [])
        XCTAssertEqual(f.state, .listening)
    }

    func testNoRogerForOwnTurn() {
        var f = linked()
        _ = f.handle(.down)
        _ = f.handle(.granted)
        XCTAssertEqual(f.handle(.endMine).inOrder, [.stopCapture])
        XCTAssertEqual(f.state, .ready)
        XCTAssertEqual(f.handle(.up).inOrder, [])
    }

    func testLinkDropsMidTurn() {
        var f = linked()
        _ = f.handle(.down)
        _ = f.handle(.granted)
        XCTAssertEqual(f.handle(.linkDown).inOrder, [.stopCapture])
        XCTAssertEqual(f.state, .noLink)
    }

    func testLinkDropsWhileRequesting() {
        var f = linked()
        _ = f.handle(.down)
        XCTAssertEqual(f.handle(.linkDown).inOrder, [.stopCapture, .discardPreRoll])
        XCTAssertEqual(f.state, .noLink)
    }

    func testPressWithoutLink() {
        var f = Floor()
        XCTAssertEqual(f.handle(.down).inOrder, [.noLink])
        XCTAssertEqual(f.state, .noLink)
    }

    func testOtherEndsWhileWaiting() {
        var f = linked()
        _ = f.handle(.otherTalking)
        _ = f.handle(.down)
        _ = f.handle(.denied)
        XCTAssertEqual(f.handle(.endOther).inOrder, [.roger])
        XCTAssertEqual(f.state, .wait)
        XCTAssertEqual(f.handle(.up).inOrder, [])
        XCTAssertEqual(f.state, .ready)
    }

    func testOwnEndEchoAfterNewPress() {
        // The service echoes our `end` back to us. Pressing again before the echo lands must
        // keep the new press: the echo arrives while REQUESTING and is ignored.
        var f = linked()
        _ = f.handle(.down)
        _ = f.handle(.granted)
        _ = f.handle(.up)
        XCTAssertEqual(f.handle(.down).inOrder, [.sendFloor, .startCapture])
        XCTAssertEqual(f.handle(.endMine).inOrder, [])
        XCTAssertEqual(f.state, .requesting)
        XCTAssertTrue(f.held)
        XCTAssertEqual(f.handle(.granted).inOrder, [.flushPreRoll, .chirp])
        XCTAssertEqual(f.state, .talking)
    }

    func testPressedAgainBeforeTheAnswer() {
        var f = linked()
        _ = f.handle(.down)
        XCTAssertEqual(f.handle(.up).inOrder, [.stopCapture])
        XCTAssertEqual(f.handle(.down).inOrder, [.startCapture])
        XCTAssertEqual(f.state, .requesting)
        XCTAssertTrue(f.held)
        XCTAssertEqual(f.handle(.granted).inOrder, [.flushPreRoll, .chirp])
        XCTAssertEqual(f.state, .talking)
    }

    func testNonsenseIgnored() {
        var f = linked()
        XCTAssertEqual(f.handle(.granted).inOrder, [])
        XCTAssertEqual(f.handle(.up).inOrder, [])
        XCTAssertEqual(f.handle(.endMine).inOrder, [])
        XCTAssertEqual(f.state, .ready)
    }
}
