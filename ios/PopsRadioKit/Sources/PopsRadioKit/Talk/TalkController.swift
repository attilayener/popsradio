import Foundation

/// The microphone, as the talk controller drives it: `MicrophoneCapture` in the app, a
/// fake in `swift test`, a tone in CI's simulator (which has no microphone).
public protocol AudioCapture: AnyObject {
    /// Open the microphone and deliver what it hears as 16 kHz mono 16-bit samples, in chunks
    /// of any size, on the controller's queue, until `stop()`.
    func start(_ samples: @escaping ([Int16]) -> Void)
    func stop()
}

/// Where a Turn goes: the Channel. `ChannelSession` is one.
public protocol TalkSink: AnyObject {
    /// This Radio's sender id, while on the Channel.
    var you: UInt16? { get }
    @discardableResult func send(_ message: RadioMessage) -> Bool
    @discardableResult func send(_ frame: Frame) -> Bool
}

extension ChannelSession: TalkSink {}

/// What the Floor puts on the screen over the Channel's own READY (docs/client-behaviour.md,
/// "States and sounds"). LISTENING belongs to playout (#301).
public enum TalkScreen: Equatable, Sendable {
    /// Button down, waiting for `granted`: pale grey "…".
    case waiting
    /// Red TALKING.
    case talking
    /// Denied: amber WAIT until the button comes up.
    case wait
    /// The button is down with no connection: amber NOT CONNECTED.
    case notConnected
}

/// Hold to talk (#300): the talk button and the service's Floor messages in; `floor`, `end`
/// and codec 0 Frames out (docs/protocol.md, "Turn-Taking", "Pre-roll", "Codec 0").
///
/// The microphone opens when the button goes down (#294); what it hears before `granted` waits
/// in the Pre-roll, so its start-up time costs no words, and goes out from `seq` 0 once granted.
/// Frames go out as the microphone fills them, 50 a second, quiet or not (the silence rule).
///
/// `press()` and `release()` are the only talk controls, so Apple's Push to Talk framework can
/// drive them later (#310). Call everything, and deliver captured samples, on one queue.
public final class TalkController {
    /// Codec 0: 20 ms at 16 kHz.
    public static let samplesPerFrame = FrameHeader.pcm16PayloadBytes / 2

    public private(set) var floor = Floor()

    /// The last press's microphone start-up: from button down to its first whole Frame.
    public private(set) var micStartup: TimeInterval?

    /// The Floor's screen, or nil for the Channel's own (READY, CONNECTING and the rest).
    public var screen: TalkScreen? {
        switch floor.state {
        case .requesting: return .waiting
        case .talking: return .talking
        case .wait: return .wait
        case .noLink: return floor.held ? .notConnected : nil
        case .ready, .listening: return nil
        }
    }

    /// Called after each event.
    public var onChange: (() -> Void)?
    /// A line for the log: the microphone's start-up time, each Turn sent.
    public var onLog: ((String) -> Void)?
    /// This Radio's own Turn as sent, Pre-roll included, once it ends: at our `end`, or at the
    /// service's `end` for it, whichever comes first (#304, for its Transcript). Not after a
    /// drop or a denial.
    public var onTurn: ((OwnTurn) -> Void)?
    /// A Turn of ours began: a press sent `floor` (#305, for the Private rule, which counts
    /// from the press). Before `floor` goes out.
    public var onTurnStarted: (() -> Void)?

    private let capture: AudioCapture
    private let sink: TalkSink
    private let now: () -> TimeInterval

    private var preRoll = PreRoll()
    /// Samples towards the next Frame.
    private var pending: [Int16] = []
    /// Counts microphone starts, so a late chunk from one that has stopped is known and ignored.
    private var generation = 0
    private var capturing = false
    private var pressedAt: TimeInterval?
    /// The current Turn's number; the first `floor` makes it 0.
    private var spurt: UInt16 = .max
    private var seq: UInt16 = 0
    private var sent = 0
    /// The current Turn's samples as sent, and the sender id they went with, for `onTurn`.
    private var turnSamples: [Int16] = []
    private var turnWho: UInt16?

    /// `now` is a monotonic clock in seconds, for the start-up time.
    public init(capture: AudioCapture, sink: TalkSink, now: @escaping () -> TimeInterval) {
        self.capture = capture
        self.sink = sink
        self.now = now
    }

    /// The talk button went down.
    public func press() { handle(.down) }

    /// The talk button came up.
    public func release() { handle(.up) }

    /// On the Channel, or off it.
    public func linkChanged(up: Bool) {
        if !up { forgetTurn() }
        handle(up ? .linkUp : .linkDown)
    }

    /// A message from the service (`ChannelSession.onMessage`).
    public func heard(_ message: ServiceMessage) {
        switch message {
        case .joined(let j):
            handle(.linkUp)
            if let who = j.talking, who != j.you { handle(.otherTalking) }
        case .granted: handle(.granted)
        case .denied: handle(.denied)
        case .talking(let who) where who != sink.you: handle(.otherTalking)
        case .end(let who, _):
            let mine = who == sink.you
            handle(mine ? .endMine : .endOther)
            if mine { handOverTurn() }
        default: break
        }
    }

    private func handle(_ event: Floor.Event) {
        if event == .down { pressedAt = now() }
        for action in floor.handle(event).inOrder {
            switch action {
            case .sendFloor:
                spurt = FrameHeader.spurt(after: spurt)
                seq = 0
                sent = 0
                preRoll.clear()
                forgetTurn()
                onTurnStarted?()
                sink.send(.floor)
            case .startCapture: startCapture()
            case .stopCapture: stopCapture()
            case .flushPreRoll:
                while let payload = preRoll.pop() { send(payload) }
            case .discardPreRoll: preRoll.clear()
            case .sendEnd:
                sink.send(.end)
                onLog?(String(format: "Turn sent: spurt %d, %d Frames (%.2f s)", spurt, sent, Double(sent) * 0.02))
                handOverTurn()
            default: break // the sounds aren't in yet
            }
        }
        onChange?()
    }

    private func startCapture() {
        generation += 1
        let mine = generation
        pending = []
        capturing = true
        capture.start { [weak self] samples in
            guard let self, self.generation == mine else { return }
            self.captured(samples)
        }
    }

    private func stopCapture() {
        generation += 1
        capturing = false
        pending = [] // part of a Frame is never sent
        capture.stop()
    }

    private func captured(_ samples: [Int16]) {
        pending.append(contentsOf: samples)
        while pending.count >= Self.samplesPerFrame {
            let payload = Self.littleEndian(pending[0..<Self.samplesPerFrame])
            pending.removeFirst(Self.samplesPerFrame)
            if let at = pressedAt {
                pressedAt = nil
                micStartup = now() - at
                onLog?("Microphone: first Frame \(Int((micStartup! * 1000).rounded())) ms after the button went down")
            }
            switch floor.state {
            case .talking: send(payload)
            case .requesting: preRoll.push(payload)
            default: break
            }
        }
    }

    private func send(_ payload: Data) {
        guard let you = sink.you else { return }
        // TEMPORARY(hack day): codec 0, raw 16 kHz PCM; Opus (codec 1) is the one to send after.
        sink.send(Frame(header: FrameHeader(codec: .pcm16, sender: you, spurt: spurt, seq: seq), payload: payload))
        seq &+= 1
        sent += 1
        // The Turn's audio as captured, for its Transcript: the PCM the Frame was made from.
        turnWho = you
        var i = payload.startIndex
        while i + 1 < payload.endIndex && turnSamples.count < OwnTurn.maxSeconds * OwnTurn.sampleRate {
            turnSamples.append(Int16(bitPattern: UInt16(payload[i]) | UInt16(payload[i + 1]) << 8))
            i += 2
        }
    }

    /// The Turn is over: hand it to `onTurn`, if anything went out. The other end finds nothing.
    private func handOverTurn() {
        guard let who = turnWho, !turnSamples.isEmpty else { return }
        let turn = OwnTurn(who: who, spurt: spurt, samples: turnSamples)
        forgetTurn()
        onTurn?(turn)
    }

    private func forgetTurn() {
        turnSamples = []
        turnWho = nil
    }

    /// Codec 0's payload: signed 16-bit little-endian.
    static func littleEndian(_ samples: ArraySlice<Int16>) -> Data {
        var out = Data(capacity: samples.count * 2)
        for s in samples {
            let u = UInt16(bitPattern: s)
            out.append(UInt8(u & 0xff))
            out.append(UInt8(u >> 8))
        }
        return out
    }
}
