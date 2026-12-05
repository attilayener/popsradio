import XCTest
import PopsRadioKit

final class RadioTests: XCTestCase {
    func testTheRadioIsCalledPopsRadio() {
        XCTAssertEqual(Radio.name, "Pop's Radio")
    }
}
