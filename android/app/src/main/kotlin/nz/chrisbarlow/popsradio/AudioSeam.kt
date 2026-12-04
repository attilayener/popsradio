package nz.chrisbarlow.popsradio

/**
 * The audio seam: the only way audio goes into or out of the Channel client.
 *
 * A [FrameSource] gives the audio the Talker sends. A [FrameSink] takes the audio
 * heard on the Channel. The client itself has no audio code, so playback and capture
 * plug in here without touching it or each other.
 */

/**
 * Where the Talker's audio comes from. The client calls [start] when the talk button
 * goes down (before `granted`, so Pre-roll can live here), then [drain] every 20 ms
 * while it's sending, [stop] when the button comes up, and [discard] on `denied` or
 * a dropped connection. All calls come on the main thread.
 */
interface FrameSource {
    /** The client started: get ready, so [start] is quick. */
    fun open() {}

    /** The client is finished with this source: let go of everything it holds. */
    fun close() {}

    /** The button went down: start capturing now. */
    fun start()

    /** The Frames ready to send, oldest first. May be empty. One Turn's Frames all have the same codec. */
    fun drain(): List<SourceFrame>

    /** The button came up: stop capturing. What's already captured still drains. */
    fun stop()

    /** Throw away anything held: the Turn won't happen. */
    fun discard()
}

/**
 * One Frame's audio from a [FrameSource]: [payload] in [codec], as it goes on the wire,
 * and the 20 ms of 16 kHz little-endian [pcm] it was made from, for the recording
 * POSTed for transcribing (protocol.md "Transcripts"). For codec 0 they are the same bytes.
 */
class SourceFrame(val codec: Int, val payload: ByteArray, val pcm: ByteArray) {
    companion object {
        /** A codec 0 Frame: the PCM is the payload. */
        fun pcm(bytes: ByteArray) = SourceFrame(FrameHeader.CODEC_PCM, bytes, bytes)
    }
}

/**
 * Where heard audio goes. Calls come on the client's network thread, in the order
 * they crossed the wire, so a sink must be thread-safe if it touches the screen.
 */
interface FrameSink {
    /** Someone's Turn started (`talking`). Their Frames may already have arrived. */
    fun talking(who: Int) {}

    /** One heard Frame's audio, with its header. A new sender or spurt is a new Turn. */
    fun frame(header: FrameHeader, audio: ByteArray)

    /** Someone's Turn ended (`end`), for any reason. */
    fun ended(who: Int) {}

    /** The connection dropped: forget the Turn being heard. More may come after reconnecting. */
    fun stop() {}

    /** The client is finished with this sink: let go of everything it holds. */
    fun close() {}
}

/**
 * Silent Frames, one each time the client asks, from button down until it comes up.
 * The skeleton's behaviour: they keep the Turn alive and test the Frame path.
 */
class SilentSource : FrameSource {
    private var on = false
    override fun start() { on = true }
    override fun drain(): List<SourceFrame> = if (on) listOf(SourceFrame.pcm(ByteArray(FrameHeader.PCM_BYTES))) else emptyList()
    override fun stop() { on = false }
    override fun discard() { on = false }
}

/** Sends each heard Frame to several sinks, such as playback and the screen's counter. */
class SinkFanOut(private vararg val sinks: FrameSink) : FrameSink {
    override fun talking(who: Int) = sinks.forEach { it.talking(who) }
    override fun frame(header: FrameHeader, audio: ByteArray) = sinks.forEach { it.frame(header, audio) }
    override fun ended(who: Int) = sinks.forEach { it.ended(who) }
    override fun stop() = sinks.forEach { it.stop() }
    override fun close() = sinks.forEach { it.close() }
}
