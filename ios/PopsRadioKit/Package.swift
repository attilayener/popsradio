// swift-tools-version:5.9
// PopsRadioKit: the iOS Radio's logic (the wire, the Floor, playout, signing),
// with no UIKit or AVFoundation in it, so `swift test` runs on Linux as well
// as macOS (#297). The app in ../App only draws it and drives the hardware.
import PackageDescription

let package = Package(
    name: "PopsRadioKit",
    platforms: [.iOS(.v17), .macOS(.v14)],
    products: [
        .library(name: "PopsRadioKit", targets: ["PopsRadioKit"]),
    ],
    dependencies: [
        // Ed25519 and SHA-256 for the Radio key (#306). On Apple platforms the code
        // imports CryptoKit itself; swift-crypto is CryptoKit's API on Linux.
        .package(url: "https://github.com/apple/swift-crypto.git", "3.0.0"..<"5.0.0"),
    ],
    targets: [
        .target(
            name: "PopsRadioKit",
            dependencies: [
                .product(name: "Crypto", package: "swift-crypto", condition: .when(platforms: [.linux])),
            ]
        ),
        .testTarget(
            name: "PopsRadioKitTests",
            dependencies: [
                "PopsRadioKit",
                .product(name: "Crypto", package: "swift-crypto", condition: .when(platforms: [.linux])),
            ]
        ),
    ]
)
