package nz.chrisbarlow.popsradio

import java.nio.ByteBuffer

/**
 * The 8-byte header on every Frame, protocol v0.1 ("Audio frames"): version, codec,
 * sender, spurt, seq, all big-endian. Plain Kotlin, so the JVM tests can check the
 * spec's test vectors.
 */
data class FrameHeader(val codec: Int, val sender: Int, val spurt: Int, val seq: Int) {

    fun toBytes(): ByteArray = ByteBuffer.allocate(BYTES)
        .put(VERSION.toByte()).put(codec.toByte())
        .putShort(sender.toShort()).putShort(spurt.toShort()).putShort(seq.toShort())
        .array()

    /** This header, then the audio. */
    fun frame(audio: ByteArray): ByteArray = toBytes() + audio

    companion object {
        const val VERSION = 1
        const val BYTES = 8
        const val MAX_FRAME_BYTES = 1500

        /** Raw 16 kHz PCM (protocol.md "Codec 0"). Every Radio still decodes it, and it's what the R1 sends unless switched (#55). */
        const val CODEC_PCM = 0
        /** One 20 ms Opus packet (protocol.md "Codec 1", #55). */
        const val CODEC_OPUS = 1
        const val PCM_BYTES = 640 // 20 ms of 16 kHz mono 16-bit
        const val FRAME_MS = 20L

        /** Reads a Frame's header, or null if a decoder must reject the Frame. */
        fun read(frame: ByteArray): FrameHeader? {
            if (frame.size < BYTES || frame.size > MAX_FRAME_BYTES || frame[0].toInt() != VERSION) return null
            val b = ByteBuffer.wrap(frame)
            return FrameHeader(
                codec = b.get(1).toInt() and 0xff,
                sender = b.getShort(2).toInt() and 0xffff,
                spurt = b.getShort(4).toInt() and 0xffff,
                seq = b.getShort(6).toInt() and 0xffff,
            )
        }
    }
}
