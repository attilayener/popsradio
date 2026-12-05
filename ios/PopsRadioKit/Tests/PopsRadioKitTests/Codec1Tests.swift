import Foundation
import XCTest
@testable import PopsRadioKit

/// Codec 1 through libopus (#303): RFC 0002's settings, as docs/protocol.md "Codec 1" sets them.
final class Codec1Tests: XCTestCase {
    /// `seconds` of a sine at `freq` Hz, 16 kHz, at half scale.
    static func tone(freq: Double = 440, seconds: Double = 1) -> [Int16] {
        let n = Int(seconds * Double(Codec1.sampleRate))
        return (0..<n).map { i in Int16(16_000 * sin(2 * .pi * freq * Double(i) / Double(Codec1.sampleRate))) }
    }

    /// Each 320-sample Frame of `pcm` through `encoder`.
    static func packets(_ pcm: [Int16], _ encoder: Codec1Encoder) -> [Data] {
        stride(from: 0, to: pcm.count - Codec1.frameSamples + 1, by: Codec1.frameSamples).map { i in
            encoder.encode(pcm[i..<(i + Codec1.frameSamples)])!
        }
    }

    /// The pitch of `pcm` in Hz, from its upward zero crossings.
    static func pitch(_ pcm: ArraySlice<Int16>) -> Double {
        var crossings: [Int] = []
        var i = pcm.startIndex + 1
        while i < pcm.endIndex {
            if pcm[i - 1] < 0, pcm[i] >= 0 { crossings.append(i) }
            i += 1
        }
        guard let first = crossings.first, let last = crossings.last, crossings.count > 1 else { return 0 }
        return Double(crossings.count - 1) * Double(Codec1.sampleRate) / Double(last - first)
    }

    func testItIsLibopus() {
        print("CODEC1-REPORT \(Codec1.version)")
        XCTAssertTrue(Codec1.version.hasPrefix("libopus 1."), Codec1.version)
    }

    func testTheEncoderHasRFC0002sSettings() throws {
        let e = try Codec1Encoder()
        XCTAssertEqual(e.setting(.bitrate), 24_000, "24 kbit/s")
        XCTAssertEqual(e.setting(.vbr), 0, "constant bitrate")
        XCTAssertEqual(e.setting(.application), Codec1.applicationVoIP, "the VoIP application")
        XCTAssertEqual(e.setting(.inbandFEC), 0, "in-band FEC off")
        XCTAssertEqual(e.setting(.packetLossPercent), 0, "expected packet loss 0%")
        XCTAssertEqual(e.setting(.dtx), 0, "DTX off")
        XCTAssertEqual(e.setting(.sampleRate), 16_000, "16 kHz input")
    }

    func testEveryPacketIs60BytesOf20msMono() throws {
        let e = try Codec1Encoder()
        // A tone, then silence: with DTX off and CBR, silence is still a full packet.
        let pcm = Self.tone() + [Int16](repeating: 0, count: Codec1.sampleRate)
        let packets = Self.packets(pcm, e)
        XCTAssertEqual(packets.count, 100)
        for p in packets {
            XCTAssertEqual(p.count, 60)
            XCTAssertEqual(Codec1.samples(in: p), Codec1.frameSamples, "20 ms at 16 kHz")
            XCTAssertEqual(Codec1.channels(in: p), 1)
        }
    }

    func testAnEncodeThenDecodeRoundTripKeepsATonesPitch() throws {
        let e = try Codec1Encoder()
        let d = try Codec1Decoder()
        var out: [Int16] = []
        for p in Self.packets(Self.tone(freq: 440), e) { out += try XCTUnwrap(d.decode(p)) }
        XCTAssertEqual(out.count, Codec1.sampleRate)
        let settled = out[(out.count / 2)...] // past the encoder's look-ahead and start-up
        XCTAssertEqual(Self.pitch(settled), 440, accuracy: 5)
        let rms = sqrt(settled.reduce(0.0) { $0 + Double($1) * Double($1) } / Double(settled.count))
        XCTAssertEqual(rms, 16_000 / 2.0.squareRoot(), accuracy: 3_000, "the level survives too")
    }

    func testAMissingSeqConcealsWith320Samples() throws {
        let e = try Codec1Encoder()
        let d = try Codec1Decoder()
        let packets = Self.packets(Self.tone(seconds: 0.2), e)
        for p in packets.prefix(5) { _ = d.decode(p) }
        let concealed = d.conceal()
        XCTAssertEqual(concealed.count, 320)
        XCTAssertTrue(concealed.contains { $0 != 0 }, "concealment carries the tone on, not silence")
        XCTAssertEqual(d.decode(packets[6])?.count, 320, "and the next packet decodes after it")
    }

    func testTheSendCodecSettingReadsAsTheR1s() {
        XCTAssertEqual(Codec(setting: "1"), .opus)
        XCTAssertEqual(Codec(setting: " Opus "), .opus)
        XCTAssertEqual(Codec(setting: "0"), .pcm16)
        XCTAssertEqual(Codec(setting: "pcm"), .pcm16)
        XCTAssertNil(Codec(setting: "2"))
        XCTAssertNil(Codec(setting: nil))
    }

    func testTheDecoderRejectsWhatIsntOne20msPacket() throws {
        let d = try Codec1Decoder()
        XCTAssertNil(d.decode(Data()), "empty")
        // TOC 0x10: SILK narrowband, 40 ms, one frame: a good packet, the wrong length.
        XCTAssertNil(d.decode(Data([0x10]) + Data(repeating: 0x55, count: 40)))
        // Code 3 with a frame count of 0 is malformed.
        XCTAssertNil(d.decode(Data([0x03, 0x00])))
    }
}
