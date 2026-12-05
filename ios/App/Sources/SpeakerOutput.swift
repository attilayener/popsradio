import AVFoundation
import Foundation
import PopsRadioKit

/// The loudspeaker for `Playback` (#301): an `AVAudioSourceNode` at 16 kHz mono on an
/// `AVAudioEngine`, which pulls the playout on the audio thread.
///
/// Where the engine can't run in real time (a simulator on a CI machine with no sound card),
/// or when a debug build is started with `POPSRADIO_AUDIO=offline`, the same engine runs in
/// offline manual rendering instead, pulled one 20 ms step at a time on the wall clock and
/// thrown away. Everything up to the loudspeaker is the same, so CI can check what was played.
///
/// It has its own engine, apart from capture's: the microphone's engine stops at every
/// release, and the offline fallback would take its input away. Turns are half duplex, so
/// nothing is heard while the microphone is open.
///
/// `start` and `stop` are called on the main queue. The offline steps run on `queue`, and
/// `stop` waits there for any step in flight before it takes the engine down.
final class SpeakerOutput: AudioOutput {
    private static let format = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: Playback.sampleRate,
                                              channels: 1, interleaved: false)!
    private static let stepSeconds = Double(Playback.stepSamples) / Playback.sampleRate

    private let engine = AVAudioEngine()
    private var source: AVAudioSourceNode?
    private var offlineTimer: DispatchSourceTimer?
    private var watchdog: DispatchWorkItem?
    private var configurationObserver: NSObjectProtocol?
    private let pulled = Pulled()
    private let queue = DispatchQueue(label: "nz.chrisbarlow.popsradio.offline-audio", qos: .userInteractive)

    /// Set by the audio thread on its first pull; read by the watchdog.
    private final class Pulled: @unchecked Sendable {
        private let lock = NSLock()
        private var value = false
        func mark() { lock.lock(); value = true; lock.unlock() }
        func reset() { lock.lock(); value = false; lock.unlock() }
        var happened: Bool { lock.lock(); defer { lock.unlock() }; return value }
    }

    func start(render: @escaping (UnsafeMutableBufferPointer<Float>) -> Void) throws {
        stop()
        let pulled = self.pulled
        let source = AVAudioSourceNode(format: Self.format) { _, _, frameCount, list -> OSStatus in
            pulled.mark()
            let buffers = UnsafeMutableAudioBufferListPointer(list)
            if let data = buffers[0].mData {
                render(UnsafeMutableBufferPointer(start: data.assumingMemoryBound(to: Float.self), count: Int(frameCount)))
            }
            return noErr
        }
        self.source = source
        engine.attach(source)
        engine.connect(source, to: engine.mainMixerNode, format: Self.format)

        if Self.forcedOffline {
            try startOffline(why: "POPSRADIO_AUDIO=offline")
            return
        }
        do {
            // The audio session is capture's (MicrophoneCapture.activateSession, set when the
            // app comes to the front): .playAndRecord out of the loudspeaker.
            engine.prepare()
            try engine.start()
            restartOnConfigurationChange()
            AppLog.line("Audio: the loudspeaker, at \(Int(Playback.sampleRate)) Hz into \(Int(engine.outputNode.outputFormat(forBus: 0).sampleRate)) Hz")
            armWatchdog()
        } catch {
            AppLog.line("Audio: the engine wouldn't start: \(error.localizedDescription)")
            try startOffline(why: "the engine wouldn't start")
        }
    }

    func stop() {
        if let configurationObserver {
            NotificationCenter.default.removeObserver(configurationObserver)
            self.configurationObserver = nil
        }
        watchdog?.cancel()
        watchdog = nil
        stopOfflineSteps()
        engine.stop()
        if engine.isInManualRenderingMode { engine.disableManualRenderingMode() }
        if let source {
            engine.detach(source)
            self.source = nil
        }
        pulled.reset()
    }

    /// A route change, or the microphone's engine turning on voice processing, stops this
    /// engine; it's started again so the next Turn is heard.
    private func restartOnConfigurationChange() {
        configurationObserver = NotificationCenter.default.addObserver(
            forName: .AVAudioEngineConfigurationChange, object: engine, queue: .main
        ) { [weak self] _ in
            guard let self, self.source != nil, !self.engine.isInManualRenderingMode, !self.engine.isRunning else { return }
            do {
                try self.engine.start()
                AppLog.line("Audio: the loudspeaker again, after a configuration change")
            } catch {
                AppLog.line("Audio: the loudspeaker didn't restart: \(error.localizedDescription)")
            }
        }
    }

    /// A real-time engine that starts but is never pulled has no sound card behind it.
    private func armWatchdog() {
        let check = DispatchWorkItem { [weak self] in
            guard let self, self.source != nil, !self.pulled.happened else { return }
            do {
                try self.startOffline(why: "the loudspeaker wasn't pulled in 1 s")
            } catch {
                AppLog.line("Audio: no output: offline rendering failed too: \(error.localizedDescription)")
            }
        }
        watchdog = check
        DispatchQueue.main.asyncAfter(deadline: .now() + 1, execute: check)
    }

    private func startOffline(why: String) throws {
        engine.stop()
        try engine.enableManualRenderingMode(.offline, format: Self.format,
                                             maximumFrameCount: AVAudioFrameCount(Playback.stepSamples))
        try engine.start()
        AppLog.line("Audio: offline rendering, as \(why)")
        guard let buffer = AVAudioPCMBuffer(pcmFormat: engine.manualRenderingFormat,
                                            frameCapacity: AVAudioFrameCount(Playback.stepSamples)) else { return }
        // Steps are due on the wall clock, so a late timer catches up rather than drifting.
        let engine = self.engine
        let began = DispatchTime.now().uptimeNanoseconds
        var done = 0
        let timer = DispatchSource.makeTimerSource(queue: queue)
        timer.schedule(deadline: .now(), repeating: Self.stepSeconds, leeway: .milliseconds(2))
        timer.setEventHandler {
            let due = Int(Double(DispatchTime.now().uptimeNanoseconds - began) / 1e9 / Self.stepSeconds)
            while done < due {
                _ = try? engine.renderOffline(AVAudioFrameCount(Playback.stepSamples), to: buffer)
                done += 1
            }
        }
        offlineTimer = timer
        timer.resume()
    }

    /// Cancels the offline steps, and waits out one in flight on `queue`.
    private func stopOfflineSteps() {
        guard let timer = offlineTimer else { return }
        timer.cancel()
        queue.sync {}
        offlineTimer = nil
    }

    private static var forcedOffline: Bool {
        #if DEBUG
        return ProcessInfo.processInfo.environment["POPSRADIO_AUDIO"] == "offline"
        #else
        return false
        #endif
    }
}
