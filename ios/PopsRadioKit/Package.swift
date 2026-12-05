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
    targets: [
        .target(name: "PopsRadioKit"),
        .testTarget(name: "PopsRadioKitTests", dependencies: ["PopsRadioKit"]),
    ]
)
