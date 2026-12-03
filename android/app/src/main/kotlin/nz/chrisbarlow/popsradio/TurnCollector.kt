package nz.chrisbarlow.popsradio

import java.nio.ByteBuffer
import java.nio.ByteOrder

/**
 * Keeps the Frames of the Turn being heard, and when it ends hands it to [onTurn] as a
 * 16 kHz mono 16-bit WAV, for its Transcript (#99). It works as talk.html's TurnCollector:
 * whole codec 0 Frames only, from the first seq heard, gaps left silent, and a dropped
 * connection throws the half-heard Turn away. Plain Kotlin, so the JVM tests can check it.
 * Sink calls come on the network thread; [onTurn] is called there too.
 */
class TurnCollector(private val onTurn: (Turn) -> Unit) : FrameSink {
    class Turn(val sender: Int, val seconds: Double, val wav: ByteArray)

    private var sender = -1
    private var spurt = -1
    private var base = 0
    private val frames = sortedMapOf<Int, ByteArray>()

    @Synchronized override fun frame(header: FrameHeader, audio: ByteArray) {
        // TEMPORARY(hack day): codec 0 only, and only whole 20 ms Frames.
        if (header.codec != FrameHeader.CODEC_PCM || audio.size != FrameHeader.PCM_BYTES) return
        if (header.sender != sender || header.spurt != spurt || frames.isEmpty()) {
            sender = header.sender; spurt = header.spurt; base = header.seq; frames.clear()
        }
        if (header.seq < base) return
        frames[header.seq - base] = audio.copyOf()
    }

    @Synchronized override fun ended(who: Int) {
        if (who != sender || frames.isEmpty()) return
        val count = frames.lastKey() + 1
        val pcm = ByteArray(count * FrameHeader.PCM_BYTES) // gaps stay silent
        for ((i, a) in frames) a.copyInto(pcm, i * FrameHeader.PCM_BYTES)
        val turn = Turn(sender, count * FrameHeader.FRAME_MS / 1000.0, wav(pcm))
        forget()
        onTurn(turn)
    }

    @Synchronized override fun stop() = forget()

    private fun forget() { frames.clear(); sender = -1; spurt = -1 }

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
