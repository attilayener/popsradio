import AVFoundation
import PopsRadioKit

/// The iPhone's microphone as PopsRadioKit's `AudioCapture` (#300): 16 kHz mono 16-bit samples,
/// delivered on the main queue, from the moment the talk button goes down to when it comes up.
///
/// - The audio session is `.playAndRecord` in `.voiceChat` mode, out of the speaker, with the
///   input's voice processing on: the system's echo cancelling and gain control, like the R1's
///   VOICE_COMMUNICATION source.
/// - An `AVAudioEngine` input tap at the hardware's own rate, converted by `AVAudioConverter` to
///   16 kHz mono Int16. PopsRadioKit cuts that into 320-sample Frames.
/// - The microphone opens at each press (#294's decision) and closes at release; the Pre-roll
///   covers its start-up, which the talk controller measures and logs.
final class MicrophoneCapture: AudioCapture {
    private let engine: AVAudioEngine
    // TEMPORARY(hack day): raw 16 kHz for codec 0, until the iPhone sends Opus.
    private let target = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: 16_000, channels: 1, interleaved: true)!
    private var tapped = false
    private var voiceProcessingTried = false

    init(engine: AVAudioEngine = AVAudioEngine()) {
        self.engine = engine
    }

    /// The session talking needs. The app sets it when it comes to the front; with Apple's Push to
    /// Talk framework (#310) the system activates it instead, so `start()` never does.
    static func activateSession() throws {
        let session = AVAudioSession.sharedInstance()
        try session.setCategory(.playAndRecord, mode: .voiceChat, options: [.defaultToSpeaker])
        try session.setActive(true)
    }

    /// Ask for the microphone the first time it's wanted. Until it's allowed, a press captures nothing.
    static func askForPermission() {
        if AVAudioApplication.shared.recordPermission == .undetermined {
            AVAudioApplication.requestRecordPermission { allowed in
                NSLog("PopsRadio: microphone %@", allowed ? "allowed" : "refused")
            }
        }
    }

    func start(_ samples: @escaping ([Int16]) -> Void) {
        stop()
        do {
            let input = engine.inputNode
            if !voiceProcessingTried {
                // Before the first start: it changes the input's format.
                voiceProcessingTried = true
                do { try input.setVoiceProcessingEnabled(true) } catch { NSLog("PopsRadio: no voice processing: %@", "\(error)") }
            }
            let hardware = input.outputFormat(forBus: 0)
            guard hardware.sampleRate > 0, hardware.channelCount > 0,
                  let converter = AVAudioConverter(from: hardware, to: target) else {
                NSLog("PopsRadio: no microphone input (format %@)", "\(hardware)")
                return
            }
            let target = self.target
            // About 20 ms at the hardware rate; the system may hand over more at a time.
            let size = AVAudioFrameCount(hardware.sampleRate / 50)
            input.installTap(onBus: 0, bufferSize: size, format: hardware) { buffer, _ in
                guard let out = Self.convert(buffer, with: converter, to: target) else { return }
                DispatchQueue.main.async { samples(out) }
            }
            tapped = true
            engine.prepare()
            try engine.start()
            NSLog("PopsRadio: microphone open at %.0f Hz, %d channel(s), resampled to 16 kHz", hardware.sampleRate, hardware.channelCount)
        } catch {
            NSLog("PopsRadio: couldn't open the microphone: %@", "\(error)")
            stop()
        }
    }

    func stop() {
        if tapped {
            engine.inputNode.removeTap(onBus: 0)
            tapped = false
        }
        if engine.isRunning { engine.stop() }
    }

    /// One tap buffer at the hardware rate, as 16 kHz mono samples. Runs on the audio thread.
    private static func convert(_ buffer: AVAudioPCMBuffer, with converter: AVAudioConverter, to target: AVAudioFormat) -> [Int16]? {
        let capacity = AVAudioFrameCount((Double(buffer.frameLength) * target.sampleRate / buffer.format.sampleRate).rounded(.up)) + 16
        guard let out = AVAudioPCMBuffer(pcmFormat: target, frameCapacity: capacity) else { return nil }
        var given = false
        var error: NSError?
        // Streaming: hand over this one buffer, then say there's no more for now, so the
        // converter keeps its resampling state for the next buffer.
        let status = converter.convert(to: out, error: &error) { _, inputStatus in
            if given {
                inputStatus.pointee = .noDataNow
                return nil
            }
            given = true
            inputStatus.pointee = .haveData
            return buffer
        }
        guard status != .error, let channel = out.int16ChannelData, out.frameLength > 0 else { return nil }
        return Array(UnsafeBufferPointer(start: channel[0], count: Int(out.frameLength)))
    }
}
