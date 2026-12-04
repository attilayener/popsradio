package nz.chrisbarlow.popsradio

/**
 * The Talker's captured audio as Frames ready to send (#55): the codec chosen at each
 * press, Pre-roll kept as encoded Frames (protocol.md "Pre-roll"), and the PCM each
 * Frame was made from kept beside it for transcribing. Plain Kotlin and thread-safe:
 * the capture thread [add]s, the main thread does the rest.
 *
 * - [start] (button down) reads [sendCodec] and keeps that codec for the whole Turn,
 *   so the switch can be flipped any time and takes effect from the next press.
 * - Codec 1 makes a fresh encoder from [newEncoder] at each press ("Each Turn is its
 *   own Opus stream"). If none can be made, that Turn goes out as codec 0.
 * - [stop] (button up) lets the encoder go: everything captured is already encoded.
 * - [discard] (`denied`, a dropped connection) throws away the Frames and the encoder
 *   state ("If denied, it MUST discard them, and with codec 1 its encoder state too").
 */
class TurnCapture(
    private val sendCodec: () -> Int,
    private val newEncoder: () -> OpusEncoder?,
    maxFrames: Int = 50,
) {
    private val buffer = PreRollBuffer<SourceFrame>(maxFrames)
    private var codec = FrameHeader.CODEC_PCM
    private var encoder: OpusEncoder? = null
    private var pressed = false
    /** A fresh encoder made ahead for the next codec 1 press, never yet used. */
    private var spare: OpusEncoder? = null
    /** [release]d: a [prepare] still running lets its encoder go rather than keep it. */
    private var released = false

    /** Frames the encoder couldn't make, since this was made. */
    var encodeFailures = 0; private set

    /** Frames dropped from a full Pre-roll, since this was made. */
    val dropped get() = buffer.dropped

    /** The button went down: a new Turn in the codec the switch says now. Returns that codec. */
    @Synchronized fun start(): Int {
        forget()
        released = false
        codec = sendCodec()
        if (codec == FrameHeader.CODEC_OPUS) {
            encoder = spare ?: newEncoder()
            if (encoder == null) codec = FrameHeader.CODEC_PCM // no Opus here: this Turn is codec 0
        } else {
            spare?.release() // switched back to codec 0: don't hold an idle encoder
        }
        spare = null
        pressed = true
        return codec
    }

    /** 20 ms of captured samples (320 at 16 kHz). Ignored between presses. */
    @Synchronized fun add(samples: ShortArray) {
        if (!pressed) return
        val pcm = PreRollBuffer.toLittleEndian(samples, samples.size)
        val payload = when (codec) {
            FrameHeader.CODEC_OPUS -> encoder?.encode(samples) ?: run { encodeFailures++; return }
            else -> pcm
        }
        buffer.add(SourceFrame(codec, payload, pcm))
    }

    fun drain(): List<SourceFrame> = buffer.drain()

    /** The button came up: nothing more is captured. What's captured still drains. */
    @Synchronized fun stop() {
        pressed = false
        encoder?.release()
        encoder = null
    }

    /** Throw away the Turn: its Frames and its encoder. */
    @Synchronized fun discard() = forget()

    /**
     * If the switch says codec 1, make the next Turn's encoder now, so the press doesn't
     * wait for it: making one takes about 100 ms on the R1, and the first word would
     * wait with it. Call it off the main thread. Holds at most one.
     */
    fun prepare() {
        if (sendCodec() != FrameHeader.CODEC_OPUS) return
        synchronized(this) { if (spare != null || released) return }
        val e = newEncoder() ?: return // made outside the lock, so a press isn't held up
        synchronized(this) { if (spare == null && !released) { spare = e; return } }
        e.release()
    }

    /** Finished with: let go of the Turn and the spare encoder. */
    @Synchronized fun release() {
        released = true
        forget()
        spare?.release()
        spare = null
    }

    private fun forget() {
        stop()
        buffer.discard()
    }
}
