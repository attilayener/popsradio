import XCTest
@testable import PopsRadioKit

/// Where the Transcripts list scrolls when its lines change (#408): the newest at the bottom is
/// followed while the person is there, older ones going in at the top don't move what they're
/// reading, and a new list starts at the bottom.
final class TranscriptsScrollTests: XCTestCase {
    let paused = TranscriptsLine.pausedID

    func testTheFirstListStartsAtTheBottom() {
        XCTAssertEqual(TranscriptsScroll.after(["1", "2", "3"], were: [], atBottom: true), .bottom)
        XCTAssertEqual(TranscriptsScroll.after(["1", "2", "3"], were: [], atBottom: false), .bottom)
    }

    func testANewTranscriptIsFollowedFromTheBottom() {
        XCTAssertEqual(TranscriptsScroll.after(["1", "2", "3"], were: ["1", "2"], atBottom: true), .bottom)
    }

    func testANewTranscriptLeavesSomeoneWhoScrolledUpWhereTheyAre() {
        XCTAssertNil(TranscriptsScroll.after(["1", "2", "3"], were: ["1", "2"], atBottom: false))
    }

    func testThePausedLineArrivingIsFollowedFromTheBottom() {
        XCTAssertEqual(TranscriptsScroll.after(["1", "2", paused], were: ["1", "2"], atBottom: true), .bottom)
        XCTAssertNil(TranscriptsScroll.after(["1", "2", paused], were: ["1", "2"], atBottom: false))
    }

    func testANewTranscriptWhilePausedIsFollowedToo() {
        XCTAssertEqual(TranscriptsScroll.after(["1", "2", paused], were: ["1", paused], atBottom: true), .bottom)
    }

    func testOlderOnesAtTheTopKeepTheOneThatWasFirstInPlace() {
        XCTAssertEqual(TranscriptsScroll.after(["a", "b", "1", "2"], were: ["1", "2"], atBottom: false), .keep("1"))
    }

    func testOlderOnesAtTheTopOfAShortListStayAtTheBottom() {
        XCTAssertEqual(TranscriptsScroll.after(["a", "b", "1", "2"], were: ["1", "2"], atBottom: true), .bottom)
    }

    func testANewListAfterAJoinStartsAtTheBottom() {
        XCTAssertEqual(TranscriptsScroll.after(["7", "8"], were: ["1", "2"], atBottom: false), .bottom)
    }

    func testANewListWhilePausedStartsAtTheBottomThoughThePausedLineStays() {
        XCTAssertEqual(TranscriptsScroll.after(["7", "8", paused], were: ["1", "2", paused], atBottom: false), .bottom)
    }

    func testTheLineGoingOrNothingChangingDoesNotScroll() {
        XCTAssertNil(TranscriptsScroll.after(["1", "2"], were: ["1", "2", paused], atBottom: true))
        XCTAssertNil(TranscriptsScroll.after(["1", "2"], were: ["1", "2"], atBottom: true))
        XCTAssertNil(TranscriptsScroll.after([], were: ["1", "2"], atBottom: true), "an emptied list has nowhere to go")
    }
}
