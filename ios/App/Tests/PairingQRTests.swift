import XCTest
import CoreImage
@testable import PopsRadio

/// Runs inside the app on the simulator: the pairing screen's QR code (#307) carries the
/// service's `qr` string exactly as given.
final class PairingQRTests: XCTestCase {
    func testTheQRCodeReadsBackAsThePortalsAddLink() throws {
        let link = "https://popsradio.chrisbarlow.nz/portal/add?code=K7P2XM"
        let image = try XCTUnwrap(QRCode.image(link))
        XCTAssertEqual(image.size.width, image.size.height)
        XCTAssertGreaterThanOrEqual(image.size.width, 200, "big enough to scan from the screen")

        let detector = try XCTUnwrap(CIDetector(ofType: CIDetectorTypeQRCode, context: nil,
                                                options: [CIDetectorAccuracy: CIDetectorAccuracyHigh]))
        let found = detector.features(in: CIImage(cgImage: try XCTUnwrap(image.cgImage)))
            .compactMap { ($0 as? CIQRCodeFeature)?.messageString }
        XCTAssertEqual(found, [link])
    }
}
