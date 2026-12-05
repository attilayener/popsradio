import Foundation

/// One of the Radio's Channels, from its Channel list (docs/protocol.md "The Channel List").
public struct ListedChannel: Hashable, Sendable {
    /// The Channel's reference: opaque, kept and sent exactly as given.
    public var ref: String
    /// The Channel name: a label to show, which an Admin may change.
    public var name: String

    public init(ref: String, name: String) {
        self.ref = ref
        self.name = name
    }
}

/// A paired Radio's Channel list: `GET /radio/channels`'s answer (#308, RFC 0004), and what
/// a Radio does with it (docs/client-behaviour.md "The Channel list", as the R1's ChannelPlan).
public struct ChannelList: Hashable, Sendable {
    /// The Radio's name, as the Admin chose it: the Member name it joins with.
    public var radio: String
    /// The Radio's Channels, in the Portal's order. The first is where it starts.
    public var list: [ListedChannel]

    public init(radio: String, list: [ListedChannel]) {
        self.radio = radio
        self.list = list
    }

    /// The answer's body, or nil if it isn't a Channel list. An entry that isn't a Channel
    /// with a good reference is skipped, and the rest kept.
    public static func read(_ body: Data) -> ChannelList? {
        guard let json = try? JSONSerialization.jsonObject(with: body) as? [String: Any],
              let entries = json["list"] as? [Any] else { return nil }
        let list = entries.compactMap { entry -> ListedChannel? in
            guard let c = entry as? [String: Any], let ref = c["ref"] as? String, let name = c["name"] as? String,
                  ChannelAddress.isReference(ref) else { return nil }
            return ListedChannel(ref: ref, name: name)
        }
        return ChannelList(radio: json["radio"] as? String ?? "", list: list)
    }

    /// Where to be with this list: the Channel it's on (`ref`) while that is still listed,
    /// renamed or moved or not, else the first. Nil for an empty list: the pairing screen.
    public func whereNext(on ref: String?) -> ListedChannel? {
        if let ref, let still = list.first(where: { $0.ref == ref }) { return still }
        return list.first
    }

    /// The Channel `by` places from `ref` in the Portal's order, wrapping round: a swipe (#294).
    /// From a Channel that isn't listed, the first.
    public func step(from ref: String, by: Int) -> ListedChannel? {
        guard !list.isEmpty else { return nil }
        guard let at = list.firstIndex(where: { $0.ref == ref }) else { return list.first }
        let n = list.count
        return list[((at + by) % n + n) % n]
    }
}
