import Foundation

/// How `/transcribe` and `/transcripts` name the Channel (docs/protocol.md, "Transcripts").
public enum TranscriptsChannel: Equatable, Sendable {
    /// A Radio that isn't paired: `channel=<name>`, with the token, unsigned.
    case name(String)
    /// A paired Radio: `ref=<ref>`, signed with the Radio key (#308).
    case reference(String)
}

/// What `/transcribe` said to a Turn (docs/protocol.md, "/transcribe answers"). Whatever it
/// said, the Turn is never sent again.
public enum TranscribeAnswer: Equatable, Sendable {
    /// 200: the Turn's words. The service sends them to every Member as a `transcript` too.
    case transcribed(String)
    /// 409: the Channel is Private.
    case privateChannel
    /// 429 `Transcripts paused`: the Account's Transcripts are paused until `resumes`
    /// (milliseconds since 1970, by the service's clock).
    case paused(resumes: Int64)
    /// 423 `Account closed` (#450): no request sooner than `wait` seconds, its `Retry-After`.
    case accountClosed(wait: Double)
    /// Anything else, or no answer: the Turn has no Transcript. The words are for the log,
    /// in sentence case: "502 Transcription failed".
    case failed(String)
}

/// Why fetching older Transcripts failed, in sentence case for the log.
public struct TranscriptsFailure: Error, Equatable, Sendable {
    public var words: String
    /// The HTTP status, or nil if no answer came.
    public var status: Int?
    /// On 423 `Account closed` (#450): its `Retry-After`, in seconds.
    public var accountClosedWait: Double?
}

/// The Channel service's Transcript endpoints (#304; docs/protocol.md "Sending a Turn for
/// Transcription", "Older Transcripts"): a Turn's WAV in, older Transcripts out. By name with
/// the token for now; by reference, signed, once the Radio joins that way (#308). Either way
/// the caller sees the same answers.
public final class TranscriptsService: @unchecked Sendable {
    private let base: String
    private let channel: TranscriptsChannel
    private let token: String?
    private let http: ServiceHTTP?
    private let signer: ServiceSigner?
    private let now: () -> Date
    private let lock = NSLock()
    private var clock = ServiceClock()

    /// A Radio that isn't paired, by Channel name. `service` is the Channel service as
    /// `ChannelAddress.service(override:)` gives it, asked over `https` or `http`.
    /// TEMPORARY(hack day): the shared test token, in the query as the protocol says.
    public init(service: URL, channel: TranscriptsChannel, token: String?, http: ServiceHTTP,
                now: @escaping () -> Date = Date.init) {
        self.now = now
        self.base = PairingController.httpBase(service)
        self.channel = channel
        self.token = token
        self.http = http
        self.signer = nil
    }

    /// A paired Radio: every request is signed, the WAV included, by `signer`. The token,
    /// while the hack day still needs it, goes inside the signed query.
    public init(service: URL, channel: TranscriptsChannel, token: String?, signer: ServiceSigner,
                now: @escaping () -> Date = Date.init) {
        self.now = now
        self.base = PairingController.httpBase(service)
        self.channel = channel
        self.token = token
        self.http = nil
        self.signer = signer
    }

    /// Now by the service's clock, from the last `Date` it sent here: our clock until one comes.
    public func serviceNow() -> Int64 {
        let ours = now()
        return lock.withLock { clock.ts(now: ours) }
    }

    /// POSTs one Turn's WAV, once, and says what the service made of it.
    public func transcribe(_ turn: OwnTurn) async -> TranscribeAnswer {
        let url = self.url("/transcribe", ["who": String(turn.who), "spurt": String(turn.spurt)])
        guard let answer = await send("POST", url, body: turn.wav, headers: ["Content-Type": "audio/wav"]) else {
            return .failed(Self.noAnswer)
        }
        switch answer.status {
        case 200:
            let json = try? JSONSerialization.jsonObject(with: answer.body) as? [String: Any]
            return .transcribed(((json?["text"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines))
        case 409:
            return .privateChannel
        case 423:
            return .accountClosed(wait: AccountClosed.wait(answer))
        case 429:
            if let json = try? JSONSerialization.jsonObject(with: answer.body) as? [String: Any],
               (json["error"] as? String)?.lowercased() == "transcripts paused",
               let resumes = (json["resumes"] as? NSNumber)?.int64Value {
                return .paused(resumes: resumes)
            }
            return .failed(Self.words(answer))
        default:
            return .failed(Self.words(answer))
        }
    }

    /// Up to 20 Transcripts that ended before `before`, oldest first. Empty means there are no more.
    public func older(before: Int64) async -> Result<[Transcript], TranscriptsFailure> {
        guard let answer = await send("GET", url("/transcripts", ["before": String(before)])) else {
            return .failure(TranscriptsFailure(words: Self.noAnswer, status: nil))
        }
        guard answer.status == 200 else {
            return .failure(TranscriptsFailure(words: Self.words(answer), status: answer.status,
                                               accountClosedWait: answer.status == 423 ? AccountClosed.wait(answer) : nil))
        }
        guard let list = try? JSONDecoder().decode(OlderList.self, from: answer.body) else {
            return .failure(TranscriptsFailure(words: "The service's answer wasn't a list", status: 200))
        }
        return .success(list.list.compactMap(\.value))
    }

    // MARK: - Inside

    private static let noAnswer = "Can't reach the Channel service"

    private struct OlderList: Decodable {
        let list: [LossyTranscript]
    }

    /// One entry, or nil if it isn't a Transcript: one bad entry doesn't lose the rest.
    private struct LossyTranscript: Decodable {
        let value: Transcript?
        init(from decoder: Decoder) { value = try? Transcript(from: decoder) }
    }

    private func url(_ path: String, _ params: KeyValuePairs<String, String>) -> String {
        var items: [(String, String)] = []
        if let token { items.append(("token", token)) }
        switch channel {
        case .name(let name): items.append(("channel", name))
        case .reference(let ref): items.append(("ref", ref))
        }
        items += params.map { ($0.key, $0.value) }
        return base + path + "?" + items.map { "\($0.0)=\(Self.encoded($0.1))" }.joined(separator: "&")
    }

    /// Sends through the signer when there is one; nil if no answer came.
    private func send(_ method: String, _ url: String, body: Data? = nil, headers: [String: String] = [:]) async -> HTTPAnswer? {
        let answer: HTTPAnswer
        do {
            if let signer {
                answer = try await signer.send(method: method, url: url, body: body, headers: headers)
            } else if let http {
                answer = try await http.send(HTTPRequest(method: method, url: url, body: body, headers: headers))
            } else {
                return nil
            }
        } catch {
            return nil
        }
        let ours = now()
        lock.withLock { _ = clock.learn(date: answer.headers["date"], now: ours) }
        return answer
    }

    /// "502 Transcription failed", as the service wrote it, or "HTTP 502".
    private static func words(_ answer: HTTPAnswer) -> String {
        if let json = try? JSONSerialization.jsonObject(with: answer.body) as? [String: Any],
           let error = json["error"] as? String, !error.isEmpty {
            return "\(answer.status) \(error)"
        }
        return "HTTP \(answer.status)"
    }

    /// Percent-encoded for a query value (RFC 3986): everything but the unreserved characters.
    private static func encoded(_ s: String) -> String {
        var allowed = CharacterSet.alphanumerics
        allowed.insert(charactersIn: "-._~")
        return s.addingPercentEncoding(withAllowedCharacters: allowed) ?? s
    }
}
