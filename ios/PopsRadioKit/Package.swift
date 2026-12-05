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
        // libopus 1.5.2 for codec 1 (#303, RFC 0002), BSD-3, vendored: its portable C, the
        // floating-point build with no SIMD and none of 1.5's optional neural network parts,
        // so the same sources build on Linux and iOS. See Sources/COpus/README.md.
        .target(
            name: "COpus",
            exclude: ["COPYING", "README.md"],
            cSettings: [
                .headerSearchPath("."),
                .headerSearchPath("celt"),
                .headerSearchPath("silk"),
                .headerSearchPath("silk/float"),
                .define("OPUS_BUILD"),
                .define("PACKAGE_VERSION", to: "\"1.5.2\""),
                .define("VAR_ARRAYS"),
                .define("HAVE_LRINT"),
                .define("HAVE_LRINTF"),
            ]
        ),
        // opus_encoder_ctl is variadic, which Swift can't call: three small C wrappers.
        .target(name: "COpusControl", dependencies: ["COpus"]),
        .target(
            name: "PopsRadioKit",
            dependencies: [
                "COpus",
                "COpusControl",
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
