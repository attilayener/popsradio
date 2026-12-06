import Foundation

/// The repo's own files that PopsRadioKit's tests read as fixtures, so that the test
/// cases are shared rather than retyped: docs/protocol.md (the spec's Frame header
/// test vectors and its control message examples) and core/test_core.c (the C core's
/// Frame vectors). Found from this file's path, so `swift test` works from any folder.
enum RepoSources {
    static let root = URL(fileURLWithPath: #filePath)
        .deletingLastPathComponent() // PopsRadioKitTests
        .deletingLastPathComponent() // Tests
        .deletingLastPathComponent() // PopsRadioKit
        .deletingLastPathComponent() // ios
        .deletingLastPathComponent() // the repo

    static func text(_ path: String) throws -> String {
        try String(contentsOf: root.appendingPathComponent(path), encoding: .utf8)
    }

    static func protocolSpec() throws -> String { try text("docs/protocol.md") }
    static func coreTests() throws -> String { try text("core/test_core.c") }

    /// Every match of `pattern` in `text`, as its capture groups ("" for a group that didn't take part).
    static func matches(_ pattern: String, in text: String) -> [[String]] {
        let re = try! NSRegularExpression(pattern: pattern, options: [.anchorsMatchLines])
        let ns = text as NSString
        return re.matches(in: text, range: NSRange(location: 0, length: ns.length)).map { m in
            (1..<m.numberOfRanges).map { i in
                let r = m.range(at: i)
                return r.location == NSNotFound ? "" : ns.substring(with: r)
            }
        }
    }

    /// The lines after the line `start`, up to the next line that starts with `end`.
    static func section(_ text: String, from start: String, to end: String) -> String {
        let lines = text.components(separatedBy: "\n")
        guard let i = lines.firstIndex(of: start) else { return "" }
        let rest = lines[(i + 1)...]
        let j = rest.firstIndex { $0.hasPrefix(end) } ?? rest.endIndex
        return rest[rest.startIndex..<j].joined(separator: "\n")
    }
}

/// Bytes from hex such as "01 00 ff" or "0x01, 0x00, 0xff".
func bytes(hex: String) -> [UInt8] {
    let digits = Array(hex.replacingOccurrences(of: "0x", with: "").filter(\.isHexDigit))
    return stride(from: 0, to: digits.count - 1, by: 2).map { UInt8(String(digits[$0...$0 + 1]), radix: 16)! }
}
