import Foundation
import PopsRadioKit

/// The pairing screen's state for SwiftUI (#307): PopsRadioKit's PairingController, signing
/// with the Radio key from the Keychain. It asks the service only while the pairing screen is
/// on screen and the app is active (docs/protocol.md "Learning it was added").
@MainActor
final class PairingModel: ObservableObject {
    @Published private(set) var state: PairingController.State = .starting
    @Published private(set) var problem: String?

    private let controller: PairingController
    private var onScreen = false
    private var active = false

    /// `service` is the Channel service, as `ChannelAddress.service(override:)` gives it.
    init(service: URL) {
        let signer = ServiceSigner(keys: RadioKeys(store: KeychainRadioKeyStore()), http: URLSessionServiceHTTP())
        controller = PairingController(signer: signer, service: service, model: "iPhone")
        controller.onChange = { [weak self] in self?.refresh() }
    }

    /// The pairing screen came on screen, or went.
    func shown(_ shown: Bool) {
        onScreen = shown
        update()
    }

    /// The app became active, or stopped being: in the background, or the screen off.
    func appActive(_ isActive: Bool) {
        active = isActive
        update()
    }

    private func update() {
        controller.setVisible(onScreen && active)
    }

    private func refresh() {
        state = controller.state
        problem = controller.problem
        #if DEBUG
        // CI reads the code from here to add this Radio through the admin API (#307).
        switch state {
        case let .waiting(code): Self.log("PAIRING waiting \(code.code)")
        case let .paired(name): Self.log("PAIRING paired \(name)")
        case .starting: Self.log("PAIRING starting \(problem ?? "")")
        }
        #endif
    }

    #if DEBUG
    private static func log(_ line: String) {
        FileHandle.standardError.write(Data((line + "\n").utf8))
    }
    #endif
}
