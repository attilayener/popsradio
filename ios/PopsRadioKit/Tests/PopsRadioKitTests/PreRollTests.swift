import XCTest
@testable import PopsRadioKit

/// The Pre-roll ring, ported from core/test_core.c (docs/protocol.md, "Pre-roll"). Each
/// Frame is filled with one byte value, so a Frame's identity is that value.
final class PreRollTests: XCTestCase {
    private func frame(_ v: UInt8) -> Data { Data(repeating: v, count: FrameHeader.pcm16PayloadBytes) }

    private func assertPops(_ r: inout PreRoll, _ v: UInt8, line: UInt = #line) {
        XCTAssertEqual(r.pop(), frame(v), line: line)
    }

    func testInOrder() {
        var r = PreRoll(capacity: 3)
        XCTAssertNil(r.pop())
        r.push(frame(1))
        r.push(frame(2))
        assertPops(&r, 1)
        assertPops(&r, 2)
        XCTAssertNil(r.pop())
    }

    func testDropsOldestWhenFull() {
        var r = PreRoll(capacity: 3)
        for v in UInt8(1)...5 { r.push(frame(v)) }
        XCTAssertEqual(r.count, 3)
        XCTAssertEqual(r.dropped, 2)
        assertPops(&r, 3)
        r.push(frame(6))
        assertPops(&r, 4)
        assertPops(&r, 5)
        assertPops(&r, 6)
        XCTAssertNil(r.pop())
    }

    func testClear() {
        var r = PreRoll(capacity: 3)
        for v in UInt8(1)...4 { r.push(frame(v)) }
        r.clear()
        XCTAssertNil(r.pop())
        r.push(frame(9))
        assertPops(&r, 9)
    }

    func testOneSecondIsFiftyFrames() {
        XCTAssertEqual(PreRoll.frames, 50)
        var r = PreRoll()
        for i in 0..<60 { r.push(frame(UInt8(i))) }
        for i in 10..<60 { assertPops(&r, UInt8(i)) }
        XCTAssertNil(r.pop())
    }
}
