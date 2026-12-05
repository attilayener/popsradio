import Foundation

/// A Pairing code as `POST /radio/pair` gave it (docs/protocol.md "Pairing").
public struct PairingCode: Equatable, Sendable {
    /// Six characters, as `K7P2XM`.
    public var code: String
    /// When it stops working, in milliseconds since 1970 by the service's clock.
    public var expires: Int64
    /// What the QR code carries, to be encoded exactly as given: the Portal's add link.
    public var qr: String

    public init(code: String, expires: Int64, qr: String) {
        self.code = code
        self.expires = expires
        self.qr = qr
    }

    /// The code as the screen shows it: two groups of three, `K7P 2XM`.
    public var shown: String { Self.show(code) }

    /// `K7P2XM` as `K7P 2XM`; anything but six characters as it came.
    public static func show(_ code: String) -> String {
        guard code.count == 6 else { return code }
        return "\(code.prefix(3)) \(code.suffix(3))"
    }
}

/// The pairing screen's logic (#307; docs/protocol.md "Pairing", RFC 0003). It registers
/// the Radio key with a signed `POST /radio/pair`, carrying no token, and asks again
/// every 5 s while the screen is in front, until an Admin adds the Radio:
///
/// - **waiting:** shows the Pairing code and its QR code; a new code when the old expires;
/// - **paired:** stops asking and tells `onPaired` the Radio's name, so the app goes on to
///   its Channels (#308);
/// - **410 `Removed`:** the ServiceSigner has made a new key; registers that one at once
///   (in 5 s if that one is refused too);
/// - **429:** asks no sooner than its `Retry-After`, even if the screen comes back meanwhile;
/// - anything else (no answer, a 400, a 401 the signer couldn't fix): shows why and asks
///   again in 5 s, keeping the code up while it still works.
///
/// `setVisible` starts and stops the asking: true while the pairing screen is in front and
/// the app active, false otherwise. Coming back asks once straight away.
@MainActor
public final class PairingController {
    public enum State: Equatable, Sendable {
        /// No code yet: asking the service for one.
        case starting
        case waiting(PairingCode)
        /// An Admin added this Radio, with this name.
        case paired(name: String)

        /// The code on the screen, if there is one.
        public var code: PairingCode? {
            if case let .waiting(code) = self { return code }
            return nil
        }
    }

    /// How often the pairing screen asks (docs/protocol.md "Learning it was added").
    public static let interval: Double = 5

    public private(set) var state: State = .starting
    /// Why the last ask failed, in sentence case for the screen; nil after a good answer.
    public private(set) var problem: String?
    /// Called on every change to `state` or `problem`.
    public var onChange: (() -> Void)?
    /// Called once an Admin has added this Radio, with its name.
    public var onPaired: ((String) -> Void)?

    /// What this Radio is, shown to the Admin in the Portal.
    public let model: String

    private let signer: ServiceSigner
    private let pairURL: String
    private let now: () -> Date
    private let sleep: @Sendable (Double) async throws -> Void
    private var asking: Task<Void, Never>?
    /// Not before this, by our clock: a 429's `Retry-After`.
    private var notBefore: Date?
    /// The last answer was a 410: a second one straight after waits, rather than make keys as fast as it can.
    private var justRenewed = false

    /// - Parameters:
    ///   - service: the Channel service, as `wss://host` or `ws://127.0.0.1:8787`, as
    ///     `ChannelAddress.service(override:)` gives it. Asked over `https` or `http`.
    ///   - sleep: waits that many seconds, throwing if the task is cancelled.
    public init(signer: ServiceSigner, service: URL, model: String = "iPhone",
                now: @escaping () -> Date = Date.init,
                sleep: @escaping @Sendable (Double) async throws -> Void = { try await Task.sleep(nanoseconds: UInt64($0 * 1e9)) }) {
        self.signer = signer
        self.model = model
        self.now = now
        self.sleep = sleep
        self.pairURL = Self.httpBase(service) + "/radio/pair"
    }

    /// True while it is asking every 5 s.
    public var isAsking: Bool { asking != nil }

    /// The pairing screen is in front with the app active (true), or not (false). Asking
    /// stops while it isn't, and starts again with one ask straight away when it is.
    public func setVisible(_ visible: Bool) {
        if !visible {
            asking?.cancel()
            asking = nil
            return
        }
        guard asking == nil, !isPaired else { return }
        asking = Task { [weak self] in
            await self?.ask()
        }
    }

    /// The Radio isn't paired after all, such as when its Channel list or a join says
    /// `Not paired` or `Removed`: show the pairing screen from the start again.
    public func unpaired() {
        notBefore = nil
        set(.starting, problem: nil)
    }

    /// Asks once. Gives the seconds to wait before asking again, or nil once paired.
    @discardableResult
    public func poll() async -> Double? {
        let answer: HTTPAnswer
        do {
            answer = try await signer.send(method: "POST", url: pairURL, body: Self.body(model),
                                           headers: ["Content-Type": "application/json"])
        } catch {
            if Task.isCancelled { return Self.interval } // hidden while it asked: say nothing
            return trouble("Can't reach the Channel service")
        }
        notBefore = nil
        let renewedBefore = justRenewed
        justRenewed = answer.status == 410
        switch answer.status {
        case 200:
            switch Self.read(answer.body) {
            case let .waiting(code)?:
                set(.waiting(code), problem: nil)
                return Self.interval
            case let .paired(name)?:
                set(.paired(name: name), problem: nil)
                onPaired?(name)
                return nil
            default:
                return trouble("The service's answer wasn't a Pairing code")
            }
        case 410:
            // The signer has forgotten the removed key and made a new one: register it now,
            // unless the new key was refused too.
            set(.starting, problem: nil)
            return renewedBefore ? Self.interval : 0
        case 429:
            let wait = Double(answer.headers["retry-after"]?.trimmingCharacters(in: .whitespaces) ?? "")
                .flatMap { $0 >= 0 ? $0 : nil } ?? Self.interval
            notBefore = now().addingTimeInterval(wait)
            return wait
        default:
            return trouble(Self.words(answer).map { "\(answer.status) \($0)" } ?? "HTTP \(answer.status)")
        }
    }

    // MARK: - Inside

    private var isPaired: Bool {
        if case .paired = state { return true }
        return false
    }

    /// Asks, then waits and asks again, until paired or cancelled.
    private func ask() async {
        defer { if !Task.isCancelled { asking = nil } }
        if let notBefore {
            let left = notBefore.timeIntervalSince(now())
            if left > 0 {
                do { try await sleep(left) } catch { return }
            }
        }
        while !Task.isCancelled {
            guard let next = await poll() else { return }
            if Task.isCancelled { return }
            if next > 0 {
                do { try await sleep(next) } catch { return }
            }
        }
    }

    /// A failed ask: keep the code up while it still works, and ask again in 5 s.
    private func trouble(_ why: String) -> Double {
        var next = state
        if let code = state.code, signer.offsetMs + Int64((now().timeIntervalSince1970 * 1000).rounded()) >= code.expires {
            next = .starting
        }
        set(next, problem: why)
        return Self.interval
    }

    private func set(_ new: State, problem why: String?) {
        guard new != state || why != problem else { return }
        state = new
        problem = why
        onChange?()
    }

    private static func body(_ model: String) -> Data {
        // JSONSerialization would escape the model's slashes; the model is our own word.
        Data(#"{"alg":"Ed25519","model":"\#(model)"}"#.utf8)
    }

    private enum Answer {
        case waiting(PairingCode)
        case paired(String)
    }

    private static func read(_ body: Data) -> Answer? {
        guard let json = try? JSONSerialization.jsonObject(with: body) as? [String: Any] else { return nil }
        switch json["state"] as? String {
        case "waiting":
            guard let code = json["code"] as? String, !code.isEmpty,
                  let expires = (json["expires"] as? NSNumber)?.int64Value,
                  let qr = json["qr"] as? String, !qr.isEmpty else { return nil }
            return .waiting(PairingCode(code: code, expires: expires, qr: qr))
        case "paired":
            return .paired(json["name"] as? String ?? "")
        default:
            return nil
        }
    }

    /// An error answer's words as the service wrote them, `{"error":"Bad body"}`.
    private static func words(_ answer: HTTPAnswer) -> String? {
        if let json = try? JSONSerialization.jsonObject(with: answer.body) as? [String: Any],
           let error = json["error"] as? String, !error.isEmpty { return error }
        return nil
    }

    /// `wss://host` as `https://host`, and `ws://` as `http://`. Transcripts (#304) ask the same way.
    nonisolated static func httpBase(_ service: URL) -> String {
        var c = URLComponents(url: service, resolvingAgainstBaseURL: false) ?? URLComponents()
        switch c.scheme?.lowercased() {
        case "ws": c.scheme = "http"
        case "wss": c.scheme = "https"
        default: break
        }
        c.path = ""
        c.query = nil
        return c.string ?? service.absoluteString
    }
}
