import Foundation
import COpus
import COpusControl

/// Codec 1, Opus (docs/protocol.md "Codec 1", RFC 0002, #303), through libopus.
public enum Codec1 {
    /// 16 kHz in and out: wideband, the spec's encoder input rate, and the playout's rate.
    public static let sampleRate = 16_000
    /// 20 ms at 16 kHz, one packet a Frame.
    public static let frameSamples = 320
    /// 24 kbit/s constant bitrate: a 60-byte packet every 20 ms.
    public static let bitrate = 24_000
    public static let applicationVoIP = Int(OPUS_APPLICATION_VOIP)

    /// libopus's own name and version, for the log.
    public static var version: String { String(cString: opus_get_version_string()) }

    /// The samples a packet holds at 16 kHz, or nil if it isn't a valid packet.
    public static func samples(in packet: Data) -> Int? {
        let n = packet.withUnsafeBytes { b -> Int32 in
            guard let p = b.bindMemory(to: UInt8.self).baseAddress else { return OPUS_BAD_ARG }
            return opus_packet_get_nb_samples(p, opus_int32(packet.count), opus_int32(sampleRate))
        }
        return n < 0 ? nil : Int(n)
    }

    /// The channels a packet is coded with, or nil if it's empty.
    public static func channels(in packet: Data) -> Int? {
        guard let toc = packet.first else { return nil }
        return Int(opus_packet_get_nb_channels([toc]))
    }
}

extension Codec {
    /// The send-codec setting as text, as the R1 takes it (SendCodec.kt): "1" or "opus" for
    /// codec 1, "0" or "pcm" for codec 0, nil for anything else.
    public init?(setting: String?) {
        switch setting?.trimmingCharacters(in: .whitespaces).lowercased() {
        case "1", "opus": self = .opus
        case "0", "pcm": self = .pcm16
        default: return nil
        }
    }
}

/// One Turn's encoder: 320 samples in, one Opus packet out. Made fresh at each press.
public protocol Codec1Encoding: AnyObject {
    /// 20 ms of 16 kHz mono to one packet, or nil if the encoder couldn't.
    func encode(_ pcm: ArraySlice<Int16>) -> Data?
}

/// One heard Turn's decoder. Made fresh whenever `sender` or `spurt` changes.
public protocol Codec1Decoding: AnyObject {
    /// One packet to 320 samples at 16 kHz, or nil to drop it: rejected, or not 20 ms.
    func decode(_ packet: Data) -> [Int16]?
    /// 20 ms of packet loss concealment, for a missing `seq`.
    func conceal() -> [Int16]
}

public struct Codec1Error: Error, Equatable {
    /// libopus's error code, such as OPUS_ALLOC_FAIL.
    public let code: Int32
}

/// libopus's encoder with RFC 0002's settings: 16 kHz mono, 20 ms, 24 kbit/s CBR, the VoIP
/// application, in-band FEC off with 0% expected loss, DTX off. So every packet is 60 bytes.
public final class Codec1Encoder: Codec1Encoding {
    /// The settings a test can read back from libopus.
    public enum Setting {
        case bitrate, vbr, application, inbandFEC, packetLossPercent, dtx, sampleRate
        var request: Int32 {
            switch self {
            case .bitrate: return OPUS_GET_BITRATE_REQUEST
            case .vbr: return OPUS_GET_VBR_REQUEST
            case .application: return OPUS_GET_APPLICATION_REQUEST
            case .inbandFEC: return OPUS_GET_INBAND_FEC_REQUEST
            case .packetLossPercent: return OPUS_GET_PACKET_LOSS_PERC_REQUEST
            case .dtx: return OPUS_GET_DTX_REQUEST
            case .sampleRate: return OPUS_GET_SAMPLE_RATE_REQUEST
            }
        }
    }

    private let state: OpaquePointer
    private var buffer = [UInt8](repeating: 0, count: 1_275) // the largest 20 ms packet

    public init() throws {
        var error: Int32 = OPUS_OK
        guard let st = opus_encoder_create(opus_int32(Codec1.sampleRate), 1, OPUS_APPLICATION_VOIP, &error),
              error == OPUS_OK else { throw Codec1Error(code: error) }
        state = st
        for (request, value) in [
            (OPUS_SET_BITRATE_REQUEST, Int32(Codec1.bitrate)),
            (OPUS_SET_VBR_REQUEST, 0),
            (OPUS_SET_INBAND_FEC_REQUEST, 0),
            (OPUS_SET_PACKET_LOSS_PERC_REQUEST, 0),
            (OPUS_SET_DTX_REQUEST, 0),
        ] {
            let r = popsradio_opus_encoder_set(st, request, value)
            if r != OPUS_OK { opus_encoder_destroy(st); throw Codec1Error(code: r) }
        }
    }

    deinit { opus_encoder_destroy(state) }

    /// A setting as libopus has it, or nil if it won't say.
    public func setting(_ s: Setting) -> Int? {
        var value: opus_int32 = 0
        return popsradio_opus_encoder_get(state, s.request, &value) == OPUS_OK ? Int(value) : nil
    }

    public func encode(_ pcm: ArraySlice<Int16>) -> Data? {
        guard pcm.count == Codec1.frameSamples else { return nil }
        let n = Array(pcm).withUnsafeBufferPointer { input in
            buffer.withUnsafeMutableBufferPointer { out in
                opus_encode(state, input.baseAddress!, Int32(Codec1.frameSamples), out.baseAddress!, opus_int32(out.count))
            }
        }
        return n > 0 ? Data(buffer[0..<Int(n)]) : nil
    }
}

/// libopus's decoder at 16 kHz mono, with its packet loss concealment.
public final class Codec1Decoder: Codec1Decoding {
    private let state: OpaquePointer
    /// Room for 120 ms, the longest packet, so a too-long one is decoded and then dropped
    /// rather than failing for want of room.
    private var buffer = [Int16](repeating: 0, count: 6 * Codec1.frameSamples)

    public init() throws {
        var error: Int32 = OPUS_OK
        guard let st = opus_decoder_create(opus_int32(Codec1.sampleRate), 1, &error),
              error == OPUS_OK else { throw Codec1Error(code: error) }
        state = st
    }

    deinit { opus_decoder_destroy(state) }

    public func decode(_ packet: Data) -> [Int16]? {
        // Only a 20 ms packet reaches the decoder, so a dropped one can't disturb the concealment after it.
        guard Codec1.samples(in: packet) == Codec1.frameSamples else { return nil }
        let n = packet.withUnsafeBytes { b in
            buffer.withUnsafeMutableBufferPointer { out in
                opus_decode(state, b.bindMemory(to: UInt8.self).baseAddress, opus_int32(packet.count),
                            out.baseAddress!, Int32(out.count), 0)
            }
        }
        return n == Int32(Codec1.frameSamples) ? Array(buffer[0..<Codec1.frameSamples]) : nil
    }

    public func conceal() -> [Int16] {
        let n = buffer.withUnsafeMutableBufferPointer { out in
            opus_decode(state, nil, 0, out.baseAddress!, Int32(Codec1.frameSamples), 0)
        }
        return n == Int32(Codec1.frameSamples) ? Array(buffer[0..<Codec1.frameSamples])
            : [Int16](repeating: 0, count: Codec1.frameSamples)
    }
}
