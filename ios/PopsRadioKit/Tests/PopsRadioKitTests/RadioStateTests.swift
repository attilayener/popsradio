import XCTest
@testable import PopsRadioKit

/// Every screen state's colour and word (#302), checked against docs/client-behaviour.md's
/// "States and sounds" table and its colours line, read from the doc itself.
final class RadioStateTests: XCTestCase {
    /// The colours line: each state word or "…" before a `#RRGGBB`, and the amber states' dark text.
    private func docColours() throws -> (backgrounds: [String: UInt32], amber: UInt32, darkText: UInt32, amberStates: [String]) {
        let doc = try RepoSources.text("docs/client-behaviour.md")
        let line = try XCTUnwrap(doc.components(separatedBy: "\n").first { $0.hasPrefix("- **Colours:**") })
        var backgrounds: [String: UInt32] = [:]
        for m in RepoSources.matches(#"([A-Z…][A-Z …]*?) `#([0-9A-F]{6})`"#, in: line) {
            backgrounds[m[0].trimmingCharacters(in: .whitespaces)] = UInt32(m[1], radix: 16)
        }
        let amber = try XCTUnwrap(RepoSources.matches(#"amber `#([0-9A-F]{6})`"#, in: line).first.flatMap { UInt32($0[0], radix: 16) })
        let dark = try XCTUnwrap(RepoSources.matches(#"dark text `#([0-9A-F]{6})`"#, in: line).first.flatMap { UInt32($0[0], radix: 16) })
        let amberStates = try XCTUnwrap(RepoSources.matches(#"\. ([A-Z ]+) and ([A-Z ]+) are amber"#, in: line).first)
        return (backgrounds, amber, dark, amberStates)
    }

    /// The table's Screen column: "Grey, CONNECTING", "Green, LISTENING and their name".
    private func tableWords() throws -> [String] {
        let doc = try RepoSources.text("docs/client-behaviour.md")
        let table = RepoSources.section(doc, from: "## States and sounds", to: "The Talker")
        return RepoSources.matches(#"^\|[^|]*\|[^|]*\| [A-Za-z ]+, ([A-Z…][A-Z …]*?)(?: and their name)? \|$"#, in: table).map { $0[0] }
    }

    static let every: [RadioState] = [.connecting, .ready, .asking, .talking, .listening(talker: "Nana"), .wait, .notConnected, .closed]

    func testEveryStateInTheTableHasOne() throws {
        let words = try tableWords()
        XCTAssertEqual(Set(words), ["CONNECTING", "NOT CONNECTED", "…", "TALKING", "WAIT", "LISTENING", "READY", "CLOSED"])
        XCTAssertEqual(Set(Self.every.map(\.look.word)), Set(words))
    }

    func testEachStatesColoursAreTheDocs() throws {
        let doc = try docColours()
        XCTAssertEqual(doc.amberStates, ["NOT CONNECTED", "WAIT"])
        for state in Self.every {
            let look = state.look
            if doc.amberStates.contains(look.word) {
                XCTAssertEqual(look.background, doc.amber, look.word)
                XCTAssertEqual(look.text, doc.darkText, "\(look.word): white on that amber is only about 3:1")
            } else {
                XCTAssertEqual(look.background, doc.backgrounds[look.word], look.word)
                XCTAssertEqual(look.text, 0xFFFFFF, "\(look.word): white text")
            }
        }
        XCTAssertEqual(doc.backgrounds.count, 6, "CONNECTING, CLOSED, READY, …, TALKING and LISTENING")
    }

    func testTheValuesThemselves() {
        XCTAssertEqual(RadioState.connecting.look, ScreenLook(word: "CONNECTING", background: 0x555555, text: 0xFFFFFF))
        XCTAssertEqual(RadioState.ready.look, ScreenLook(word: "READY", background: 0x4A4A4A, text: 0xFFFFFF))
        XCTAssertEqual(RadioState.asking.look, ScreenLook(word: "…", background: 0x6A6A6A, text: 0xFFFFFF))
        XCTAssertEqual(RadioState.talking.look, ScreenLook(word: "TALKING", background: 0xC62828, text: 0xFFFFFF))
        XCTAssertEqual(RadioState.listening(talker: "Nana").look, ScreenLook(word: "LISTENING", background: 0x2E7D32, text: 0xFFFFFF))
        XCTAssertEqual(RadioState.wait.look, ScreenLook(word: "WAIT", background: 0xC77C02, text: 0x1C1C1C))
        XCTAssertEqual(RadioState.notConnected.look, ScreenLook(word: "NOT CONNECTED", background: 0xC77C02, text: 0x1C1C1C))
        XCTAssertEqual(RadioState.closed.look, ScreenLook(word: "CLOSED", background: 0x555555, text: 0xFFFFFF))
    }

    func testListeningSaysWho() {
        XCTAssertEqual(RadioState.listening(talker: "Nana").talkerLine, "Nana is talking")
        for state in Self.every where state != .listening(talker: "Nana") { XCTAssertNil(state.talkerLine) }
    }

    // MARK: one place from the Channel, the Floor and playback to the state

    func testTheChannelsOwnStates() {
        XCTAssertEqual(RadioState.of(channel: .connecting, talk: nil, listeningTo: nil), .connecting)
        XCTAssertEqual(RadioState.of(channel: .ready, talk: nil, listeningTo: nil), .ready)
        // Refused for good (a wrong token, a Channel gone): it won't connect until a person acts.
        XCTAssertEqual(RadioState.of(channel: .closed(.wrongToken), talk: nil, listeningTo: nil), .notConnected)
    }

    func testTheFloorsStatesComeFirst() {
        for channel: ChannelSession.Screen in [.ready, .connecting] {
            XCTAssertEqual(RadioState.of(channel: channel, talk: .waiting, listeningTo: "Nana"), .asking)
            XCTAssertEqual(RadioState.of(channel: channel, talk: .talking, listeningTo: nil), .talking)
            XCTAssertEqual(RadioState.of(channel: channel, talk: .wait, listeningTo: "Nana"), .wait)
            XCTAssertEqual(RadioState.of(channel: channel, talk: .notConnected, listeningTo: nil), .notConnected)
        }
    }

    /// A closed Account (#450): CLOSED, and a press's buzz shows no NOT CONNECTED, no amber.
    func testAClosedAccountIsClosedEvenWithTheButtonDown() {
        XCTAssertEqual(RadioState.of(channel: .closed(.accountClosed), talk: nil, listeningTo: nil), .closed)
        XCTAssertEqual(RadioState.of(channel: .closed(.accountClosed), talk: .notConnected, listeningTo: nil), .closed)
        XCTAssertFalse(RadioState.closed.keepsScreenOn, "a dimmed screen is not brightened")
    }

    func testTheClosedLineIsTheDocs() throws {
        let doc = try RepoSources.text("docs/client-behaviour.md")
        let section = RepoSources.section(doc, from: "## Account closed", to: "## The Channel list")
        let line = try XCTUnwrap(RepoSources.matches(#"where the newest Transcript sits:\*\* "([^"]+)""#, in: section).first?[0])
        XCTAssertEqual(AccountClosed.line, line)
        XCTAssertEqual(AccountClosed.line, "This Account isn't open just now. Ask its Owner.")
    }

    func testListeningWhileOnTheChannel() {
        XCTAssertEqual(RadioState.of(channel: .ready, talk: nil, listeningTo: "Nana"), .listening(talker: "Nana"))
        XCTAssertEqual(RadioState.of(channel: .connecting, talk: nil, listeningTo: "Nana"), .connecting)
    }

    /// The screen stays bright while a Turn is on or the button is down, as the R1's IdleDim:
    /// the iPhone doesn't dim or lock mid-Turn, and one that had dimmed brightens for it.
    func testTheScreenStaysOnWhileATurnIsOnOrTheButtonIsDown() {
        XCTAssertEqual(Self.every.filter(\.keepsScreenOn),
                       [.asking, .talking, .listening(talker: "Nana"), .wait])
    }
}
