import Foundation
import PopsRadioKit

/// The pairing screen's state for SwiftUI (#307): PopsRadioKit's PairingController, signing
/// with the Radio key from the Keychain. It asks the service only while the pairing screen is
/// on screen and the app is active (docs/protocol.md "Learning it was added").
@MainActor
final class PairingModel: ObservableObject {
    @Published private(set) var state: PairingController.State = .starting
    @Published private(set) var problem: String?

    /// An Admin added this Radio: fetch its Channel list (#308).
    var onPaired: ((String) -> Void)?

    private let controller: PairingController
    private var onScreen = false
    private var active = false

    /// `service` is the Channel service, as `ChannelAddress.service(override:)` gives it. The
    /// signer is the one the Channel list and the joins use, so they share the key and the clock.
    init(signer: ServiceSigner, service: URL) {
        controller = PairingController(signer: signer, service: service, model: "iPhone")
        controller.onChange = { [weak self] in self?.refresh() }
        controller.onPaired = { [weak self] name in self?.onPaired?(name) }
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

    /// No Channels after all (#308): the pairing screen from the start, asking again if it's up.
    func unpaired() {
        controller.unpaired()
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
