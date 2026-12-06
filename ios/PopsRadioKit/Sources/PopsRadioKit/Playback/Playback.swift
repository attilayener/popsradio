import Foundation

/// Where heard audio goes: the loudspeaker in the app (an `AVAudioSourceNode`), a fake in
/// `swift test`. Once started, the output calls `render` on its own audio thread to fill each
/// buffer with mono 16 kHz samples in -1...1, in whatever buffer size it likes.
public protocol AudioOutput: AnyObject {
    func start(render: @escaping (UnsafeMutableBufferPointer<Float>) -> Void) throws
    func stop()
}

/// Plays other Members' Turns (#301): heard Frames and `end` go in on the session's queue,
/// the audio output pulls 20 ms steps of `Playout` out on its own thread. It also keeps
/// who the screen shows as LISTENING.
///
/// A heard Turn has its own sounds, in line with the speech as the R1 plays them (#302): the
/// kerchunk, then the speech from its first Frame; the roger beep and squelch tail once it has
/// played out. Only other Members' Turns are heard, so the Talker never hears their own roger.
///
/// The audio thread never waits: if the session's queue holds the lock when it asks, that
/// buffer is silence and counts as an underrun, and the playout doesn't move on.
public final class Playback {
    public static let sampleRate = 16_000.0
    /// Non-blocking tries at the lock before a buffer is given up as an underrun.
    static let lockTries = 1_000
    /// One 20 ms step of codec 0: 320 samples.
    public static let stepSamples = FrameHeader.pcm16PayloadBytes / 2

    private let output: AudioOutput
    private let deliver: (@escaping () -> Void) -> Void
    private let lock = NSLock()
    private let playout = Playout()
    /// Codec 1 to PCM, on the session's queue: the decoding stays off the audio thread.
    private let heardFrames: HeardFrames

    // The audio thread's, or under the lock.
    private var step = [Float](repeating: 0, count: Playback.stepSamples)
    private var stepUsed = Playback.stepSamples
    private var underrunsAtTurnStart = 0
    /// A sound of the Radio's own, such as the mode chime, mixed over whatever plays.
    private var sound: [Float] = []
    private var soundAt = 0
    /// The kerchunk and roger beep for each heard Turn.
    private let turnSounds: Bool
    private let kerchunk = RadioSound.kerchunk.floats
    private let roger = RadioSound.roger.floats
    /// How much of the roger has gone out; all of it, when none is playing. Apart from `sound`,
    /// so the audio thread never lets go of an array, and a roger never cuts off a busy tone.
    private var rogerAt = Int.max
    /// How much of the kerchunk has gone out; all of it, when none is playing.
    private var kerchunkAt = Int.max
    /// A Turn's first step, held back while its kerchunk plays.
    private var held = [Float](repeating: 0, count: Playback.stepSamples)
    private var holding = false
    private var turnStarting = false
    // Only the audio thread writes it, and only it reads it without the lock (a test's
    // `underruns` read is a snapshot, not synchronised with a render that missed the lock).
    private var underrunCount = 0

    /// The sender id of the Talker the screen shows as LISTENING: from the first Frame of
    /// their Turn until their `end` (docs/client-behaviour.md). On the session's queue.
    public private(set) var talker: UInt16?
    /// After `talker` changes, on the session's queue.
    public var onChange: (() -> Void)?
    /// A Turn started playing, with its Talker's sender id, through `deliver`.
    public var onTurnStarted: ((UInt16) -> Void)?
    /// A Turn played out to its end, through `deliver`.
    public var onTurnFinished: ((TurnReport) -> Void)?
    /// A sound started, through `deliver`: one given to `play(_:)`, or a heard Turn's own.
    public var onSound: ((RadioSound) -> Void)?

    /// `deliver` takes the Turn events off the audio thread: `DispatchQueue.main.async` in the
    /// app. `turnSounds` plays each heard Turn's kerchunk and roger beep.
    public init(output: AudioOutput, deliver: @escaping (@escaping () -> Void) -> Void = { $0() },
                heardFrames: HeardFrames = HeardFrames(), turnSounds: Bool = true) {
        self.output = output
        self.deliver = deliver
        self.heardFrames = heardFrames
        self.turnSounds = turnSounds
        // Both are called from `playout.step()`, on the audio thread, holding the lock.
        playout.onTurnStarted = { [unowned self] sender in
            underrunsAtTurnStart = underrunCount
            if turnSounds { turnStarting = true }
            deliver { [weak self] in
                self?.onTurnStarted?(sender)
                if turnSounds { self?.onSound?(.kerchunk) }
            }
        }
        playout.onTurnFinished = { [unowned self] report in
            var r = report
            r.underruns = underrunCount - underrunsAtTurnStart
            if turnSounds { rogerAt = 0 }
            deliver { [weak self] in
                self?.onTurnFinished?(r)
                if turnSounds { self?.onSound?(.roger) }
            }
        }
    }

    /// Buffers the audio thread was given silence for because the playout was busy.
    public var underruns: Int { withLock { underrunCount } }

    public func start() throws {
        try output.start { [weak self] buffer in self?.render(buffer) }
    }

    /// Stops the output and forgets any Turn and sound.
    public func stop() {
        output.stop()
        reset()
        withLock { sound = []; soundAt = 0; rogerAt = Int.max }
    }

    /// Plays one of the Radio's sounds from the next buffer, over any Turn playing, in place of
    /// any sound still going, and says so through `onSound`.
    public func play(_ radioSound: RadioSound) {
        play(radioSound.floats)
        deliver { [weak self] in self?.onSound?(radioSound) }
    }

    /// Plays a sound of the Radio's own (16 kHz, -1...1) from the next buffer, over any Turn
    /// playing, in place of any sound still going.
    public func play(_ samples: [Float]) {
        withLock {
            sound = samples
            soundAt = 0
        }
    }

    /// Forgets any Turn and the Talker: off the Channel.
    public func reset() {
        heardFrames.reset()
        withLock {
            playout.reset()
            stepUsed = Self.stepSamples
            kerchunkAt = Int.max
            holding = false
            turnStarting = false
        }
        setTalker(nil)
    }

    /// A heard Frame, as `ChannelSession.onFrame` gives it: codec 0, or codec 1 decoded here
    /// with concealment for missing Frames. Only a Frame the playout keeps shows its Talker.
    public func heard(_ frame: Frame) {
        let audio = heardFrames.decode(frame)
        guard !audio.isEmpty else { return }
        let kept = withLock { audio.reduce(false) { playout.push($1) || $0 } }
        if kept { setTalker(frame.header.sender) }
    }

    /// A message from the service, as `ChannelSession.onMessage` gives it. `end` ends its
    /// Talker's Turn; `joined` means the Radio is on the Channel again, and a Turn heard
    /// before the drop won't get its `end`.
    public func heard(_ message: ServiceMessage) {
        switch message {
        case .joined:
            reset()
        case .talking(let who):
            heardFrames.talking(sender: who)
            withLock { playout.talking(sender: who) }
        case .end(let who, _):
            withLock { playout.end(sender: who) }
            if talker == who { setTalker(nil) }
        default:
            break
        }
    }

    /// Fills `out` from the playout, one 20 ms step at a time. On the audio thread.
    func render(_ out: UnsafeMutableBufferPointer<Float>) {
        // The session's queue holds the lock for microseconds at a time (a push, `end`), so a
        // few more tries, still never waiting, catch most of those instead of giving silence.
        var locked = lock.try()
        for _ in 0..<Self.lockTries where !locked { locked = lock.try() }
        guard locked else {
            underrunCount += 1
            for i in out.indices { out[i] = 0 }
            return
        }
        defer { lock.unlock() }
        var i = 0
        while i < out.count {
            if stepUsed == Self.stepSamples { nextStep() }
            let n = min(out.count - i, Self.stepSamples - stepUsed)
            for k in 0..<n { out[i + k] = step[stepUsed + k] }
            if soundAt < sound.count {
                let m = min(n, sound.count - soundAt)
                for k in 0..<m { out[i + k] += sound[soundAt + k] }
                soundAt += m
            }
            if rogerAt < roger.count {
                let m = min(n, roger.count - rogerAt)
                for k in 0..<m { out[i + k] += roger[rogerAt + k] }
                rogerAt += m
            }
            i += n
            stepUsed += n
        }
    }

    private func nextStep() {
        stepUsed = 0
        // A Turn's kerchunk, and then its first step, held back for it. The playout's clock
        // waits meanwhile, so nothing of the speech is lost: it starts 40 ms later, as on the R1.
        if kerchunkAt < kerchunk.count {
            for k in 0..<Self.stepSamples { step[k] = kerchunkAt + k < kerchunk.count ? kerchunk[kerchunkAt + k] : 0 }
            kerchunkAt += Self.stepSamples
            return
        }
        if holding {
            swap(&step, &held)
            holding = false
            return
        }
        if case .frame(let audio) = playout.step() {
            audio.withUnsafeBytes { bytes in
                for k in 0..<Self.stepSamples {
                    let sample = Int16(bitPattern: UInt16(bytes[2 * k]) | UInt16(bytes[2 * k + 1]) << 8)
                    step[k] = Float(sample) / 32768
                }
            }
        } else {
            for k in step.indices { step[k] = 0 }
        }
        if turnStarting {
            turnStarting = false
            swap(&step, &held)
            holding = true
            kerchunkAt = 0
            nextStep()
        }
    }

    private func setTalker(_ sender: UInt16?) {
        guard talker != sender else { return }
        talker = sender
        onChange?()
    }

    private func withLock<T>(_ body: () -> T) -> T {
        lock.lock()
        defer { lock.unlock() }
        return body()
    }

    /// For tests: runs `body` holding the lock, as the session's queue would.
    func whileLocked<T>(_ body: () -> T) -> T { withLock(body) }
}
