import Foundation

/// Lines for the device log and, in CI, the simulator's stderr (`simctl launch --stderr`).
enum AppLog {
    static func line(_ text: String) {
        FileHandle.standardError.write(Data("PopsRadio: \(text)\n".utf8))
    }
}
