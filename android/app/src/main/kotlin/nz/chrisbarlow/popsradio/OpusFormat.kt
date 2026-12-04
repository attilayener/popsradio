package nz.chrisbarlow.popsradio

import java.nio.ByteBuffer
import java.nio.ByteOrder

/** The plain-Kotlin parts of the platform Opus codec (MediaCodecOpus.kt), for the JVM tests. */
object OpusFormat {
    /**
     * The identification header (RFC 7845 Section 5.1) Android's Opus decoder takes as
     * csd-0. Overline sends no header on the wire, so the R1 makes one for each Turn.
     */
    fun opusHead(channels: Int, preSkip: Int, inputRate: Int): ByteArray =
        ByteBuffer.allocate(19).order(ByteOrder.LITTLE_ENDIAN)
            .put("OpusHead".toByteArray())
            .put(1) // version
            .put(channels.toByte())
            .putShort(preSkip.toShort())
            .putInt(inputRate)
            .putShort(0) // output gain
            .put(0) // channel mapping family 0: mono or stereo
            .array()

    /**
     * [samples] at [rate] down to 16 kHz by keeping every Nth sample, or null if [rate]
     * isn't a multiple of 16 kHz. A 16 kHz Opus stream has nothing above 8 kHz, so
     * nothing folds back.
     */
    fun to16k(samples: ShortArray, rate: Int): ShortArray? {
        if (rate == 16_000) return samples
        if (rate % 16_000 != 0) return null
        val n = rate / 16_000
        return ShortArray(samples.size / n) { samples[it * n] }
    }

    /** Little-endian 16-bit bytes to samples. */
    fun samples(bytes: ByteArray): ShortArray {
        val b = ByteBuffer.wrap(bytes).order(ByteOrder.LITTLE_ENDIAN).asShortBuffer()
        return ShortArray(b.remaining()).also { b.get(it) }
    }
}
