import Foundation
import XCTest
@testable import PopsRadioKit

/// Control messages (docs/protocol.md, "Control Messages"). The examples are read from
/// the spec itself, so a message added to the spec fails here until the Swift reads it.
final class ControlMessageTests: XCTestCase {
    struct Example {
        let heading: String
        let json: String
    }

    func controlSection() throws -> String {
        RepoSources.section(try RepoSources.protocolSpec(), from: "# Control Messages", to: "# Audio Frames")
    }

    /// Each `~~~ json` block under "From the Service", with the `###` heading it sits under.
    func serviceExamples() throws -> [Example] {
        let service = RepoSources.section(try controlSection(), from: "## From the Service", to: "## From a Radio")
        var examples: [Example] = []
        var heading = ""
        var block: [String]?
        for line in service.components(separatedBy: "\n") {
            if line.hasPrefix("### ") {
                heading = String(line.dropFirst(4))
            } else if line == "~~~ json" {
                block = []
            } else if line == "~~~", let b = block {
                examples.append(Example(heading: heading, json: b.joined(separator: "\n")))
                block = nil
            } else if block != nil {
                block!.append(line)
            }
        }
        return examples
    }

    /// The `{"t":...}` in each row of the "Messages from a Radio" table.
    func radioExamples() throws -> [String] {
        let radio = RepoSources.section(try controlSection(), from: "## From a Radio", to: "# ")
        return RepoSources.matches(#"^\| `(\{"t":[^`]*\})` \|"#, in: radio).map { $0[0] }
    }

    // MARK: - From the service, round trips through the spec's own examples

    func testFindsAnExampleUnderEveryServiceHeading() throws {
        let examples = try serviceExamples()
        let headings = Set(examples.map(\.heading))
        XCTAssertEqual(headings.count, 13, "one heading per message: \(headings.sorted())")
        XCTAssertEqual(examples.count, 16, "paused has two examples, and replay three")
    }

    func testEveryServiceExampleDecodesAndEncodesBackTheSame() throws {
        for e in try serviceExamples() {
            let message = ServiceMessage.decode(e.json)
            if case .ignored(let why) = message {
                XCTFail("\(e.heading): ignored (\(why)): \(e.json)")
                continue
            }
            // The heading's first word is the message's `t`.
            XCTAssertEqual(message.type, e.heading.components(separatedBy: " ")[0], e.json)
            let back = try message.encoded()
            XCTAssertEqual(try JSON(back), try JSON(Data(e.json.utf8)), e.heading)
            XCTAssertEqual(ServiceMessage.decode(back), message, e.heading)
        }
    }

    func testTheSpecsExamplesReadAsTheirFields() throws {
        let decoded = Dictionary(try serviceExamples().map { ($0.json, ServiceMessage.decode($0.json)) },
                                 uniquingKeysWith: { a, _ in a })
        let want: Set<ServiceMessage> = [
            .joined(Joined(v: 1, you: 3, members: [Member(id: 1, name: "Alice"), Member(id: 3, name: "Bob")],
                           talking: nil, isPrivate: false)),
            .member(Member(id: 3, name: "Bob"), present: true),
            .granted,
            .denied(who: 1),
            .talking(who: 1),
            .end(who: 1, reason: .end),
            .transcript(Transcript(who: 1, name: "Alice", spurt: 12, text: "Lunch is at noon", at: 1764792000000)),
            .transcripts([Transcript(who: 1, name: "Alice", spurt: 12, text: "Lunch is at noon", at: 1764792000000)]),
            .privateMode(on: true, who: 3, name: "Bob"),
            .channels,
            .paused(resumes: 1796515200000),
            .paused(resumes: nil),
            .replay(Replay(frames: 96, who: 1, name: "Pop", spurt: 7)),
            .replay(Replay(frames: 61, who: 1, name: "Pop", spurt: 7, ended: .end)),
            .replay(Replay(frames: 0)),
            .pong,
        ]
        XCTAssertEqual(Set(decoded.values), want)
    }

    // MARK: - From a Radio

    func testFindsTheFourRadioMessages() throws {
        XCTAssertEqual(try radioExamples().count, 4)
    }

    func testEveryRadioExampleEncodesTheSame() throws {
        let want: [String: RadioMessage] = [
            #"{"t":"floor"}"#: .floor,
            #"{"t":"end"}"#: .end,
            #"{"t":"private","on":true}"#: .privateMode(on: true),
            #"{"t":"ping"}"#: .ping,
        ]
        for json in try radioExamples() {
            let message = try XCTUnwrap(want[json], "a Radio message the Swift doesn't send: \(json)")
            XCTAssertEqual(try JSON(Data(message.text.utf8)), try JSON(Data(json.utf8)), json)
            XCTAssertEqual(RadioMessage.decode(json), message, json)
        }
    }

    func testTheSingleFieldMessagesAreExactlyTheSpecsText() {
        XCTAssertEqual(RadioMessage.floor.text, #"{"t":"floor"}"#)
        XCTAssertEqual(RadioMessage.end.text, #"{"t":"end"}"#)
        XCTAssertEqual(RadioMessage.ping.text, #"{"t":"ping"}"#)
    }

    func testPrivateOffIsTranscribe() throws {
        let json = RadioMessage.privateMode(on: false).text
        XCTAssertEqual(try JSON(Data(json.utf8)), try JSON(Data(#"{"t":"private","on":false}"#.utf8)))
    }

    // MARK: - What is ignored

    func testAnUnknownTypeIsIgnored() {
        XCTAssertEqual(ServiceMessage.decode(#"{"t":"later","who":1}"#), .ignored(.unknownType("later")))
        XCTAssertEqual(RadioMessage.decode(#"{"t":"granted"}"#), nil)
    }

    func testUnknownFieldsAreIgnored() {
        XCTAssertEqual(ServiceMessage.decode(#"{"t":"granted","new":[1,{"x":null}]}"#), .granted)
        XCTAssertEqual(ServiceMessage.decode(#"{"t":"talking","who":2,"why":"later"}"#), .talking(who: 2))
    }

    func testWhatIsntAControlMessageIsIgnored() {
        XCTAssertEqual(ServiceMessage.decode("not json"), .ignored(.notJSON))
        XCTAssertEqual(ServiceMessage.decode(""), .ignored(.notJSON))
        XCTAssertEqual(ServiceMessage.decode("[1,2]"), .ignored(.notJSON))
        XCTAssertEqual(ServiceMessage.decode(#"{"who":1}"#), .ignored(.noType))
        XCTAssertEqual(ServiceMessage.decode(#"{"t":7}"#), .ignored(.noType))
    }

    func testAMessageWithoutTheFieldsItNeedsIsIgnored() {
        // As the R1 does since #384: a who that isn't a sender id must not act on Member 0.
        for json in [
            #"{"t":"denied"}"#,
            #"{"t":"talking","who":"1"}"#,
            #"{"t":"talking","who":1.5}"#,
            #"{"t":"talking","who":-1}"#,
            #"{"t":"talking","who":65536}"#,
            #"{"t":"talking","who":null}"#,
            #"{"t":"end","reason":"end"}"#,
            #"{"t":"member","id":3,"name":"Bob"}"#,
            #"{"t":"member","id":3,"present":true}"#,
            #"{"t":"transcript","who":1,"name":"Alice","spurt":12,"at":1}"#,
            #"{"t":"transcript","name":"Alice","spurt":12,"text":"Hi","at":1}"#,
            #"{"t":"transcript","who":1,"name":"Alice","text":"Hi","at":1}"#,
            #"{"t":"transcripts"}"#,
            #"{"t":"transcripts","list":{}}"#,
            #"{"t":"private","who":3,"name":"Bob"}"#,
            #"{"t":"paused","on":true}"#,
            #"{"t":"paused"}"#,
            #"{"t":"replay","who":1}"#,
            #"{"t":"replay","frames":"3"}"#,
        ] {
            let type = (try? JSONSerialization.jsonObject(with: Data(json.utf8)) as? [String: Any])?["t"] as? String
            XCTAssertEqual(ServiceMessage.decode(json), .ignored(.malformed(type!)), json)
        }
    }

    func testJoinedSkipsMalformedMembers() {
        let json = #"{"t":"joined","v":1,"you":3,"members":[{"id":1,"name":"Alice"},{"id":"2","name":"x"},7,{"name":"y"},{"id":3,"name":"Bob"}],"talking":null,"private":false}"#
        guard case .joined(let joined) = ServiceMessage.decode(json) else { return XCTFail() }
        XCTAssertEqual(joined.members, [Member(id: 1, name: "Alice"), Member(id: 3, name: "Bob")])
    }

    func testJoinedIsLenientWhereTheR1Is() {
        // No members is none; a talking that isn't an integer is nobody; private is only ever true.
        let json = #"{"t":"joined","v":1,"you":3,"talking":"x","private":"yes"}"#
        XCTAssertEqual(ServiceMessage.decode(json),
                       .joined(Joined(v: 1, you: 3, members: [], talking: nil, isPrivate: false)))
    }

    func testJoinedKeepsAMissingOrOddVersionForTheSubprotocolCheck() {
        // The subprotocol rule decides what a bad v means: here it is only read.
        guard case .joined(let none) = ServiceMessage.decode(#"{"t":"joined","you":3}"#),
              case .joined(let odd) = ServiceMessage.decode(#"{"t":"joined","v":"1","you":3}"#) else { return XCTFail() }
        XCTAssertNil(none.v)
        XCTAssertNil(odd.v)
    }

    func testAModeChangeNeedsOnlyOn() {
        // As the R1: losing a flip to Private for want of a name would leave the mode stale.
        XCTAssertEqual(ServiceMessage.decode(#"{"t":"private","on":true}"#), .privateMode(on: true, who: nil, name: nil))
        XCTAssertEqual(ServiceMessage.decode(#"{"t":"private","on":false,"who":"x","name":7}"#),
                       .privateMode(on: false, who: nil, name: nil))
    }

    func testATranscriptNeedsOnlyWhoSpurtAndText() {
        // As the R1: a missing or odd name or at is none, not a lost Transcript.
        XCTAssertEqual(ServiceMessage.decode(#"{"t":"transcript","who":1,"spurt":12,"text":"Hi","name":null,"at":"soon"}"#),
                       .transcript(Transcript(who: 1, name: nil, spurt: 12, text: "Hi", at: nil)))
    }

    func testJoinedWithoutYouIsLeftToTheSubprotocolCheck() {
        XCTAssertEqual(ServiceMessage.decode(#"{"t":"joined","v":1,"members":[]}"#),
                       .joined(Joined(v: 1, you: nil, members: [], talking: nil, isPrivate: false)))
    }

    func testTranscriptsSkipsMalformedEntries() {
        let json = #"{"t":"transcripts","list":[{"who":1,"name":"Alice","spurt":12,"text":"Hi","at":5},{"who":2},"x"]}"#
        XCTAssertEqual(ServiceMessage.decode(json),
                       .transcripts([Transcript(who: 1, name: "Alice", spurt: 12, text: "Hi", at: 5)]))
        XCTAssertEqual(ServiceMessage.decode(#"{"t":"transcripts","list":[]}"#), .transcripts([]))
    }

    func testAnEndStillEndsTheTurnWithAReasonItDoesntKnow() {
        XCTAssertEqual(ServiceMessage.decode(#"{"t":"end","who":1,"reason":"preempted"}"#),
                       .end(who: 1, reason: .other("preempted")))
        XCTAssertEqual(ServiceMessage.decode(#"{"t":"end","who":1}"#), .end(who: 1, reason: .other("")))
        for r in ["end", "silence", "limit", "left"] {
            XCTAssertEqual(EndReason(rawValue: r).rawValue, r)
        }
        XCTAssertEqual(EndReason(rawValue: "silence"), .silence)
    }

    func testResumedEarlyIgnoresAnyResumes() {
        XCTAssertEqual(ServiceMessage.decode(#"{"t":"paused","on":false,"resumes":5}"#), .paused(resumes: nil))
    }

    func testNoPrefixOfAnyExampleCrashes() throws {
        // Malformed input never crashes: every truncation of every example is read or ignored.
        for json in try serviceExamples().map(\.json) + radioExamples() {
            for n in 0...json.utf8.count {
                let cut = String(decoding: Array(json.utf8.prefix(n)), as: UTF8.self)
                _ = ServiceMessage.decode(cut)
                _ = RadioMessage.decode(cut)
            }
        }
    }

    func testIgnoredWontEncode() {
        XCTAssertThrowsError(try ServiceMessage.ignored(.notJSON).encoded())
    }
}

/// Any JSON value, to compare two texts as JSON rather than as strings (key order aside).
enum JSON: Hashable, Decodable {
    case null, bool(Bool), int(Int64), double(Double), string(String), array([JSON]), object([String: JSON])

    init(_ data: Data) throws { self = try JSONDecoder().decode(JSON.self, from: data) }

    init(from decoder: Decoder) throws {
        let c = try decoder.singleValueContainer()
        if c.decodeNil() { self = .null }
        else if let b = try? c.decode(Bool.self) { self = .bool(b) }
        else if let i = try? c.decode(Int64.self) { self = .int(i) }
        else if let d = try? c.decode(Double.self) { self = .double(d) }
        else if let s = try? c.decode(String.self) { self = .string(s) }
        else if let a = try? c.decode([JSON].self) { self = .array(a) }
        else { self = .object(try c.decode([String: JSON].self)) }
    }
}
