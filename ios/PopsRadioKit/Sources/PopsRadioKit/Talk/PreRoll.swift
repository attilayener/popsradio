import Foundation

/// The Frames captured between the talk button going down and `granted` (docs/protocol.md,
/// "Pre-roll"), as core/preroll.c keeps them: up to 1 second, the oldest dropped when full,
/// so a press held longer than that before the grant keeps its most recent audio.
public struct PreRoll: Sendable {
    /// 1 second of 20 ms Frames.
    public static let frames = 50

    public let capacity: Int
    private var queue: [Data] = []
    private var first = 0

    /// Frames dropped because it was full, since it was made.
    public private(set) var dropped = 0

    public init(capacity: Int = PreRoll.frames) {
        self.capacity = capacity
    }

    public var count: Int { queue.count - first }

    /// Keep one Frame's payload; when full, the oldest goes.
    public mutating func push(_ payload: Data) {
        if count >= capacity {
            first += 1
            dropped += 1
        }
        queue.append(payload)
        if first > capacity { compact() }
    }

    /// The oldest Frame's payload, or nil when empty.
    public mutating func pop() -> Data? {
        guard first < queue.count else { return nil }
        let p = queue[first]
        first += 1
        if first == queue.count { clear() }
        return p
    }

    public mutating func clear() {
        queue.removeAll(keepingCapacity: true)
        first = 0
    }

    private mutating func compact() {
        queue.removeFirst(first)
        first = 0
    }
}
