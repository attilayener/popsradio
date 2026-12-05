import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

/// Sends the Radio's signed requests over URLSession (#307): the app's `ServiceHTTP`.
/// Header names in the answer are lower case, as `HTTPAnswer` says.
public final class URLSessionServiceHTTP: ServiceHTTP {
    private let session: URLSession

    public init(session: URLSession = .shared) {
        self.session = session
    }

    public struct BadURL: Error, Equatable {
        public let url: String
    }

    public func send(_ request: HTTPRequest) async throws -> HTTPAnswer {
        guard let url = URL(string: request.url) else { throw BadURL(url: request.url) }
        var r = URLRequest(url: url)
        r.httpMethod = request.method
        r.httpBody = request.body
        r.timeoutInterval = 15
        r.cachePolicy = .reloadIgnoringLocalCacheData
        for (name, value) in request.headers { r.setValue(value, forHTTPHeaderField: name) }
        let (data, response) = try await session.data(for: r)
        guard let http = response as? HTTPURLResponse else { throw URLError(.badServerResponse) }
        var headers: [String: String] = [:]
        for (name, value) in http.allHeaderFields {
            if let name = name as? String, let value = value as? String { headers[name.lowercased()] = value }
        }
        return HTTPAnswer(status: http.statusCode, body: data, headers: headers)
    }
}
