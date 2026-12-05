import XCTest
@testable import PopsRadioKit

/// The Channel list's answer (docs/protocol.md "The Channel List") and what a Radio does
/// with a new one (docs/client-behaviour.md "The Channel list", #291), and choosing a
/// Channel by swiping through it in the Portal's order (#294).
final class ChannelListTests: XCTestCase {
    let kitchen = ListedChannel(ref: "3f9c0a1e5b7d4c2a9e8f1b6d0c4a7e21", name: "kitchen")
    let family = ListedChannel(ref: "a01b6c2d8e9f40718293a4b5c6d7e8f9", name: "family")
    let garden = ListedChannel(ref: "g4", name: "garden")

    func testTheSpecsExampleIsRead() {
        let body = #"""
        {"radio":"Kitchen R1",
         "list":[{"ref":"3f9c0a1e5b7d4c2a9e8f1b6d0c4a7e21","name":"kitchen"},
                 {"ref":"a01b6c2d8e9f40718293a4b5c6d7e8f9","name":"family"}]}
        """#
        XCTAssertEqual(ChannelList.read(Data(body.utf8)), ChannelList(radio: "Kitchen R1", list: [kitchen, family]))
    }

    func testAnEntryThatIsntAChannelIsSkippedAndTheRestKept() {
        let body = #"{"radio":"Pop","list":[{"ref":"a/b","name":"bad"},{"name":"no ref"},7,{"ref":"g4","name":"garden"}],"more":1}"#
        XCTAssertEqual(ChannelList.read(Data(body.utf8)), ChannelList(radio: "Pop", list: [garden]))
    }

    func testAnEmptyListIsAList() {
        XCTAssertEqual(ChannelList.read(Data(#"{"radio":"Pop","list":[]}"#.utf8)), ChannelList(radio: "Pop", list: []))
    }

    func testSomethingElseIsNotAList() {
        XCTAssertNil(ChannelList.read(Data("nonsense".utf8)))
        XCTAssertNil(ChannelList.read(Data(#"{"radio":"Pop"}"#.utf8)))
    }

    // MARK: - A new list

    func testStillListedStaysEvenRenamedOrMoved() {
        let list = ChannelList(radio: "Pop", list: [family, ListedChannel(ref: kitchen.ref, name: "kitchen-2")])
        XCTAssertEqual(list.whereNext(on: kitchen.ref), ListedChannel(ref: kitchen.ref, name: "kitchen-2"))
    }

    func testGoneFromTheListJoinsTheFirst() {
        XCTAssertEqual(ChannelList(radio: "Pop", list: [family, garden]).whereNext(on: kitchen.ref), family)
    }

    func testNoChannelYetJoinsTheFirst() {
        XCTAssertEqual(ChannelList(radio: "Pop", list: [family, garden]).whereNext(on: nil), family)
    }

    func testAnEmptyListIsNowhere() {
        XCTAssertNil(ChannelList(radio: "Pop", list: []).whereNext(on: kitchen.ref))
    }

    // MARK: - Swiping

    func testSwipingMovesThroughThePortalsOrderAndWrapsRound() {
        let list = ChannelList(radio: "Pop", list: [kitchen, family, garden])
        XCTAssertEqual(list.step(from: kitchen.ref, by: 1), family)
        XCTAssertEqual(list.step(from: garden.ref, by: 1), kitchen)
        XCTAssertEqual(list.step(from: kitchen.ref, by: -1), garden)
        XCTAssertEqual(list.step(from: family.ref, by: -1), kitchen)
    }

    func testSwipingFromAChannelNotListedStartsAtTheFirst() {
        XCTAssertEqual(ChannelList(radio: "Pop", list: [kitchen, family]).step(from: "gone", by: 1), kitchen)
        XCTAssertNil(ChannelList(radio: "Pop", list: []).step(from: "gone", by: 1))
    }
}
