import Foundation

/// A request to the Channel service, before or after signing.
public struct HTTPRequest: Equatable, Sendable {
    public var method: String
    public var url: String
    public var body: Data?
    public var headers: [String: String]

    public init(method: String, url: String, body: Data? = nil, headers: [String: String] = [:]) {
        self.method = method
        self.url = url
        self.body = body
        self.headers = headers
    }
}

/// The service's answer. Header names are lower case.
public struct HTTPAnswer: Equatable, Sendable {
    public var status: Int
    public var body: Data
    public var headers: [String: String]

    public init(status: Int, body: Data = Data(), headers: [String: String] = [:]) {
        self.status = status
        self.body = body
        self.headers = headers
    }

    /// Its `Retry-After` in seconds, if it has a good one (429, 423).
    public var retryAfter: Double? {
        Double(headers["retry-after"]?.trimmingCharacters(in: .whitespaces) ?? "").flatMap { $0 >= 0 ? $0 : nil }
    }

    /// The words of an error answer, lower case: `{"error":"Not paired"}` on the endpoints
    /// under `/radio/` and on `/transcribe` and `/transcripts`, a plain-text line on the
    /// WebSocket join. The spec writes `Clock`; the service may send `clock`.
    public var errorWords: String? {
        if let json = try? JSONSerialization.jsonObject(with: body) as? [String: Any],
           let error = json["error"] as? String, !error.isEmpty {
            return error.lowercased()
        }
        let text = String(decoding: body, as: UTF8.self).trimmingCharacters(in: .whitespacesAndNewlines)
        return text.isEmpty ? nil : text.lowercased()
    }
}

/// What sends a request to the service and brings back its answer: URLSession in the app,
/// a fake in tests. Throws if no answer came.
public protocol ServiceHTTP: Sendable {
    func send(_ request: HTTPRequest) async throws -> HTTPAnswer
}

/// The service's clock (docs/protocol.md, "Clocks"): ours plus the difference from the
/// last HTTP `Date` the service sent.
public struct ServiceClock: Equatable, Sendable {
    /// The service's clock minus ours, in milliseconds.
    public private(set) var offsetMs: Int64 = 0

    public init() {}

    /// Takes the difference from an answer's `Date`. False, and no change, if there was
    /// none or it couldn't be read.
    @discardableResult
    public mutating func learn(date: String?, now: Date) -> Bool {
        guard let date, let service = Self.httpDate(date) else { return false }
        offsetMs = Self.ms(service) - Self.ms(now)
        return true
    }

    /// Now by the service's clock, in milliseconds since 1970: the `ts` to sign with.
    public func ts(now: Date) -> Int64 { Self.ms(now) + offsetMs }

    /// An HTTP date (Section 5.6.7 of RFC 9110), as in `Wed, 03 Dec 2025 20:00:00 GMT`.
    static func httpDate(_ text: String) -> Date? {
        httpDateFormat.date(from: text.trimmingCharacters(in: .whitespaces))
    }

    private static let httpDateFormat: DateFormatter = {
        let format = DateFormatter()
        format.locale = Locale(identifier: "en_US_POSIX")
        format.timeZone = TimeZone(identifier: "GMT")
        format.dateFormat = "EEE, dd MMM yyyy HH:mm:ss 'GMT'"
        return format
    }()

    private static func ms(_ date: Date) -> Int64 { Int64((date.timeIntervalSince1970 * 1000).rounded()) }
}

/// Signs every request the Radio makes to the service (docs/protocol.md, "Signing a
/// Request"), as the R1's RadioLink does:
///
/// - signs with the Radio key, by the service's clock as the last `Date` gave it;
/// - **401 `Clock`:** takes the service's time from that answer's `Date` and tries once
///   more, with a new `ts` and `nonce`. If that `Date` didn't move the clock (none, or
///   the same), a second try would fail the same way, so it doesn't;
/// - **410 `Removed`:** forgets the key and makes a new one. The caller still gets the
///   410, to show the pairing screen.
public final class ServiceSigner: @unchecked Sendable {
    private let keys: RadioKeys
    private let http: ServiceHTTP
    private let now: () -> Date
    private let lock = NSLock()
    private var clock = ServiceClock()

    public init(keys: RadioKeys, http: ServiceHTTP, now: @escaping () -> Date = Date.init) {
        self.keys = keys
        self.http = http
        self.now = now
    }

    /// The service's clock minus ours, from the last `Date` seen.
    public var offsetMs: Int64 { lock.withLock { clock.offsetMs } }

    /// `url` signed with the Radio key now, by the service's clock: for the WebSocket join,
    /// which is sent by something other than `send`.
    public func signedURL(method: String, url: String, body: Data? = nil) throws -> String {
        let ts = lock.withLock { clock.ts(now: now()) }
        return try RequestSigner.sign(method: method, url: url, body: body, key: try keys.key(), ts: ts).url
    }

    /// Sets the clock from an answer's `Date`, from any request, the WebSocket's refusals
    /// included. True if the clock moved.
    @discardableResult
    public func learn(date: String?) -> Bool {
        let ours = now()
        return lock.withLock {
            let before = clock.offsetMs
            return clock.learn(date: date, now: ours) && clock.offsetMs != before
        }
    }

    /// The service answered 410 somewhere else, such as the join: make a new key.
    public func removed() throws {
        try keys.renew()
    }

    /// Signs and sends a request, and brings back the service's answer.
    public func send(method: String, url: String, body: Data? = nil,
                     headers: [String: String] = [:]) async throws -> HTTPAnswer {
        // The method goes out in capitals, as the signed text has it.
        let request = HTTPRequest(method: method.uppercased(), url: url, body: body, headers: headers)
        var (answer, clockMoved) = try await sendOnce(request)
        if answer.status == 401 && answer.errorWords == "clock" && clockMoved {
            (answer, _) = try await sendOnce(request)
        }
        if answer.status == 410 { try keys.renew() }
        return answer
    }

    /// Signs `request` afresh and sends it; whether the answer's `Date` moved the clock.
    private func sendOnce(_ request: HTTPRequest) async throws -> (HTTPAnswer, Bool) {
        var signed = request
        signed.url = try signedURL(method: request.method, url: request.url, body: request.body)
        let answer = try await http.send(signed)
        return (answer, learn(date: answer.headers["date"]))
    }
}
