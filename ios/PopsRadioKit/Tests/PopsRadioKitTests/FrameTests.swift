import Foundation
import XCTest
@testable import PopsRadioKit

/// The Frame header (docs/protocol.md, "Audio Frames" and "Test Vectors"). The vectors
/// are read from the spec's table and from core/test_core.c, not retyped, so the Swift,
/// the C and the spec can't drift apart.
final class FrameTests: XCTestCase {
    struct Vector {
        let header: FrameHeader
        let bytes: [UInt8]
        let from: String
    }

    /// The spec's "Frame header test vectors" table: `| codec 0, sender 1, spurt 0, seq 0 | `01 00 ...` |`.
    func specVectors() throws -> [Vector] {
        let rows = RepoSources.matches(
            #"^\| codec (\d+), sender (\d+), spurt (\d+), seq (\d+) \| `([0-9a-f ]+)` \|$"#,
            in: try RepoSources.protocolSpec())
        return rows.map { r in
            Vector(header: FrameHeader(codec: Codec(rawValue: UInt8(r[0])!), sender: UInt16(r[1])!,
                                       spurt: UInt16(r[2])!, seq: UInt16(r[3])!),
                   bytes: bytes(hex: r[4]), from: "protocol.md: \(r[4])")
        }
    }

    /// core/test_core.c's pairs: `const pr_header a = {0, PR_CODEC_PCM16, 1, 0, 0};` and
    /// `const uint8_t want_a[] = {0x01, ...};`.
    func coreVectors() throws -> [Vector] {
        let c = try RepoSources.coreTests()
        let headers = RepoSources.matches(
            #"const pr_header (\w+) = \{\w+, (PR_CODEC_PCM16|PR_CODEC_OPUS|\d+), (\d+), (\d+), (\d+)\};"#, in: c)
        let wants = Dictionary(uniqueKeysWithValues: RepoSources.matches(
            #"const uint8_t want_(\w+)\[\] = \{([^}]*)\};"#, in: c).map { ($0[0], $0[1]) })
        let codecs = ["PR_CODEC_PCM16": Codec.pcm16, "PR_CODEC_OPUS": Codec.opus]
        return headers.compactMap { h in
            guard let want = wants[h[0]] else { return nil }
            let codec = codecs[h[1]] ?? Codec(rawValue: UInt8(h[1])!)
            return Vector(header: FrameHeader(codec: codec, sender: UInt16(h[2])!,
                                              spurt: UInt16(h[3])!, seq: UInt16(h[4])!),
                          bytes: bytes(hex: want), from: "core/test_core.c: \(h[0])")
        }
    }

    func testTheSpecsThreeVectorsAreFound() throws {
        // If the table's shape changes, fail here rather than pass on nothing.
        XCTAssertEqual(try specVectors().count, 3)
    }

    func testCoresVectorsAreFound() throws {
        XCTAssertGreaterThanOrEqual(try coreVectors().count, 2)
    }

    func testEncodesEveryVectorByteForByte() throws {
        for v in try specVectors() + coreVectors() {
            XCTAssertEqual(v.header.bytes, v.bytes, v.from)
            XCTAssertEqual(Frame(header: v.header, payload: Data()).encoded().map { Array($0) }, v.bytes, v.from)
        }
    }

    func testDecodesEveryVector() throws {
        for v in try specVectors() + coreVectors() {
            let frame = Frame.decode(Data(v.bytes))
            XCTAssertEqual(frame?.header, v.header, v.from)
            XCTAssertEqual(frame?.payload, Data(), v.from)
        }
    }

    func testAFullCodec0FrameIs648Bytes() throws {
        let header = FrameHeader(codec: .pcm16, sender: 3, spurt: 65535, seq: 49)
        let audio = Data(repeating: 7, count: FrameHeader.pcm16PayloadBytes)
        let encoded = try XCTUnwrap(Frame(header: header, payload: audio).encoded())
        XCTAssertEqual(encoded.count, 648)
        XCTAssertEqual(Array(encoded.prefix(8)), bytes(hex: "01 00 00 03 ff ff 00 31"))

        let back = try XCTUnwrap(Frame.decode(encoded))
        XCTAssertEqual(back.header, header)
        XCTAssertEqual(back.payload, audio)
    }

    func testDecodesFromASliceOfLargerData() throws {
        // URLSession may hand over a Data whose indices don't start at 0.
        let whole = Data([0xaa, 0xbb] + bytes(hex: "01 01 00 02 00 07 00 00") + [9, 8])
        let frame = try XCTUnwrap(Frame.decode(whole[2...]))
        XCTAssertEqual(frame.header, FrameHeader(codec: .opus, sender: 2, spurt: 7, seq: 0))
        XCTAssertEqual(frame.payload, Data([9, 8]))
        XCTAssertEqual(frame.payload.first, 9)
    }

    func testRejectsSevenBytes() {
        XCTAssertNil(Frame.decode(Data([1, 0, 0, 1, 0, 0, 0])))
    }

    func testRejects1501Bytes() {
        var big = Data(count: 1501)
        big[0] = 1
        XCTAssertNil(Frame.decode(big))
        XCTAssertNotNil(Frame.decode(big.prefix(1500)), "1,500 bytes is the most, and allowed")
    }

    func testRejectsAnotherVersion() {
        let v2 = Data([2, 0, 0, 1, 0, 0, 0, 0])
        XCTAssertNil(Frame.decode(v2))
        XCTAssertNotNil(Frame.decode(v2, version: 2), "the connection's version is the one to match")
        XCTAssertNil(Frame.decode(Data([1, 0, 0, 1, 0, 0, 0, 0]), version: 2))
    }

    func testAHeaderOnlyFrameIsValid() {
        XCTAssertNotNil(Frame.decode(Data([1, 0, 0, 1, 0, 0, 0, 0])))
    }

    func testAnUnknownCodecStillDecodes() throws {
        // The header is still good: the receiver chooses to drop a codec it can't play.
        let frame = try XCTUnwrap(Frame.decode(Data([1, 9, 0, 1, 0, 0, 0, 0])))
        XCTAssertEqual(frame.header.codec, Codec(rawValue: 9))
    }

    func testWontEncodeAFrameOver1500Bytes() {
        let header = FrameHeader(codec: .opus, sender: 1, spurt: 0, seq: 0)
        XCTAssertNil(Frame(header: header, payload: Data(count: 1493)).encoded())
        XCTAssertEqual(Frame(header: header, payload: Data(count: 1492)).encoded()?.count, 1500)
    }

    func testEncodesTheConnectionsVersion() {
        let header = FrameHeader(codec: .pcm16, sender: 1, spurt: 0, seq: 0)
        XCTAssertEqual(header.bytes(version: 2).first, 2)
    }

    func testSpurtWrapsFrom65535To0() {
        XCTAssertEqual(FrameHeader.spurt(after: 0), 1)
        XCTAssertEqual(FrameHeader.spurt(after: 65534), 65535)
        XCTAssertEqual(FrameHeader.spurt(after: 65535), 0)
    }
}
