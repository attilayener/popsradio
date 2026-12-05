import XCTest
import PopsRadioKit

/// Runs inside the app on the simulator: checks what project.yml puts in the built app.
final class AppBundleTests: XCTestCase {
    private func infoValue(_ key: String) -> String? {
        Bundle.main.object(forInfoDictionaryKey: key) as? String
    }

    func testTheHomeScreenNameIsPopsRadio() {
        XCTAssertEqual(infoValue("CFBundleDisplayName"), "Pop's Radio")
        XCTAssertEqual(infoValue("CFBundleDisplayName"), Radio.name)
    }

    func testTheBundleIdIsTheAppStoreOne() {
        XCTAssertEqual(Bundle.main.bundleIdentifier, "nz.chrisbarlow.popsradio")
    }

    func testItSaysWhyItWantsTheMicrophone() {
        XCTAssertEqual(
            infoValue("NSMicrophoneUsageDescription"),
            "Pop's Radio uses the microphone while you hold the talk button, to send your voice to the Channel."
        )
    }
}
