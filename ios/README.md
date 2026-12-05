# Pop's Radio for iOS

The native iOS Radio (spec #293). Two parts:

| Folder | What it is | Where it runs |
|---|---|---|
| `PopsRadioKit/` | A Swift package with the Radio's logic: the wire, the Floor, playout, signing. No UIKit or AVFoundation, so it builds anywhere Swift does | Linux or macOS: `swift test` |
| `App/` + `project.yml` | The SwiftUI app, "Pop's Radio" (`nz.chrisbarlow.popsradio`, iOS 17 and later), which draws PopsRadioKit and drives the microphone and loudspeaker | macOS with Xcode only |

The decisions behind this shape are on #294: foreground first, structured so Apple's Push to Talk framework plugs in later; pure Swift in the package; XcodeGen rather than a checked-in `.xcodeproj`.

## There's no Mac in the usual setup

This project is worked on from Linux. **CI is the iOS build**: [`.github/workflows/ios.yml`](../.github/workflows/ios.yml) runs on every pull request that touches `ios/` or the workflow, and on pushes to `main`:

- **PopsRadioKit on Linux**: `swift test` in the `swift:6.4-noble` container.
- **App on the iOS simulator** (`macos-15`): `swift test` for the package again, then XcodeGen, `xcodebuild test` on an iPhone simulator, and a screenshot of the app. The screenshot and the test log are the run's `ios-simulator` artifact.

So an agent changes `App/` blind and reads the result off CI. Keep logic in PopsRadioKit, where it can be tested locally.

## PopsRadioKit on Linux

Install Swift 6 from [swift.org](https://www.swift.org/install/linux/) (for example with `swiftly`, or by unpacking the Ubuntu 24.04 tarball and putting its `usr/bin` on `PATH`), then:

```sh
cd ios/PopsRadioKit
swift test
```

On Arch (Omarchy), the Ubuntu 24.04 tarball looks for `libncurses.so.6` and `libxml2.so.2`, which Arch names differently. Link them into the toolchain's own lib folders and it works (`LD_LIBRARY_PATH` is not enough, because the build drops it):

```sh
T=/path/to/swift-6.x-RELEASE-ubuntu24.04/usr
for d in lib lib/swift/linux; do
  ln -sf /usr/lib/libncursesw.so.6 "$T/$d/libncurses.so.6"
  ln -sf /usr/lib/libxml2.so.16 "$T/$d/libxml2.so.2"
done
```

The Radio key and signed requests (#306) use CryptoKit on Apple platforms and `swift-crypto` on Linux, which has the same API: each file that needs them imports `CryptoKit` if it can, otherwise `Crypto`. The package depends on `swift-crypto` for Linux only, so the app doesn't link it. The first `swift test` fetches and builds it, which takes a few minutes.

CryptoKit's Ed25519 signatures may be randomised, unlike RFC 8032's, so the tests check the spec's signing vector by its signed text and by verifying signatures, never by comparing signature bytes. `SigningTests` prints a line starting `ED25519-REPORT` that says which this platform does.

The key itself lives in the Keychain (`App/Sources/KeychainRadioKeyStore.swift`), this device only and readable after first unlock; PopsRadioKit sees it through the `RadioKeyStore` protocol, with `InMemoryRadioKeyStore` for tests.

## The app, on a Mac

```sh
brew install xcodegen
cd ios
xcodegen generate              # makes PopsRadio.xcodeproj, which git ignores
open PopsRadio.xcodeproj       # or build and test from the command line:
xcodebuild test -project PopsRadio.xcodeproj -scheme PopsRadio \
  -destination 'platform=iOS Simulator,name=iPhone 16' CODE_SIGNING_ALLOWED=NO
```

Change targets, settings and Info.plist keys in `project.yml`, never in the generated project: it is thrown away on the next `xcodegen generate`.

## What needs a person

- **A Mac**, to run the app in Xcode or a simulator by hand.
- **An iPhone**, to hear real audio and try the talk button. Running on an iPhone needs signing, which is #309; TestFlight goes to family testers by email (#294).
