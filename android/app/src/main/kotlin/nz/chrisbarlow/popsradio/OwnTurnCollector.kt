package nz.chrisbarlow.popsradio

import java.nio.ByteBuffer
import java.nio.ByteOrder

/**
 * Keeps this R1's own Turn as it was sent, Pre-roll included, and when the Turn ends hands
 * it to [onTurn] as a 16 kHz mono 16-bit WAV, for the Talker's side of Transcripts (#99,
 * docs/protocol.md "Transcripts"). It sits between [TurnSender] and the socket, passing
 * everything on, so it holds exactly the Frames that went out, in the order (and so the
 * seq order) they were sent. Plain Kotlin, so the JVM tests can check it. All calls come
 * on the main thread, and so does [onTurn].
 *
 * The Turn ends when we send `end` ([end]), or when the service ends it ([ended]: the
 * `end` it sends the Talker, whether it's the echo of ours or silence or the 60 s limit).
 * Whichever comes first hands it over; the other finds nothing. A dropped connection
 * ([reset]) throws it away.
 */
class OwnTurnCollector(private val out: TurnSender.Out, private val onTurn: (Turn) -> Unit) : TurnSender.Out {
    class Turn(val who: Int, val spurt: Int, val seconds: Double, val wav: ByteArray)

    private var who = -1
    private var spurt = -1
    private val pcm = java.io.ByteArrayOutputStream()

    override fun floor() {
        forget()
        out.floor()
    }

    override fun frame(bytes: ByteArray) {
        out.frame(bytes)
        val h = FrameHeader.read(bytes) ?: return
        // TEMPORARY(hack day): codec 0 only, and only whole 20 ms Frames.
        if (h.codec != FrameHeader.CODEC_PCM || bytes.size - FrameHeader.BYTES != FrameHeader.PCM_BYTES) return
        who = h.sender; spurt = h.spurt
        pcm.write(bytes, FrameHeader.BYTES, FrameHeader.PCM_BYTES)
    }

    override fun end() {
        out.end()
        ended()
    }

    /** Our Turn is over: hand it over, if there's anything to hand. */
    fun ended() {
        if (pcm.size() == 0) return
        val audio = pcm.toByteArray()
        val turn = Turn(who, spurt, audio.size / FrameHeader.PCM_BYTES * FrameHeader.FRAME_MS / 1000.0, wav(audio))
        forget()
        onTurn(turn)
    }

    /** The connection dropped: forget the Turn. */
    fun reset() = forget()

    private fun forget() { pcm.reset(); who = -1; spurt = -1 }

    companion object {
        /** A 16 kHz mono 16-bit WAV of little-endian sample bytes. */
        fun wav(pcm: ByteArray): ByteArray = ByteBuffer.allocate(44 + pcm.size).order(ByteOrder.LITTLE_ENDIAN).apply {
            put("RIFF".toByteArray()); putInt(36 + pcm.size); put("WAVEfmt ".toByteArray())
            putInt(16); putShort(1); putShort(1) // PCM, mono
            putInt(Sounds.RATE); putInt(Sounds.RATE * 2); putShort(2); putShort(16)
            put("data".toByteArray()); putInt(pcm.size); put(pcm)
        }.array()
    }
}
