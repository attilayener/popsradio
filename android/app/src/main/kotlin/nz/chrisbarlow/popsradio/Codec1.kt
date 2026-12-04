package nz.chrisbarlow.popsradio

import kotlin.math.log10
import kotlin.math.sqrt

/**
 * Codec 1, Opus (protocol.md "Codec 1", #55): the encoder and decoder seams, and
 * [FrameDecoder], which turns any heard Frame into 16 kHz PCM for playback. Plain
 * Kotlin, so the JVM tests can drive it with fakes; the platform codec is in
 * MediaCodecOpus.kt.
 */

/** One Turn's Opus encoder: 16 kHz mono, 20 ms packets. Made fresh for each Turn. */
interface OpusEncoder {
    /** 320 samples (20 ms at 16 kHz) to one Opus packet, or null if the encoder couldn't. */
    fun encode(pcm: ShortArray): ByteArray?
    fun release()
}

/** One heard Turn's Opus decoder. Made fresh for each Turn. */
interface OpusDecoder {
    /** One Opus packet to its samples at 16 kHz, or null if the decoder rejects it. */
    fun decode(packet: ByteArray): ShortArray?
    fun release()
}

/**
 * Heard Frames to 16 kHz little-endian PCM, 640 bytes per Frame, whatever the codec, so
 * playback plays both codecs whatever this R1 sends (protocol.md "Codecs").
 *
 * - Codec 0 plays as it came, if it's 640 bytes.
 * - Codec 1 is decoded, with a fresh decoder whenever `sender` or `spurt` changes
 *   ("Each Turn is its own Opus stream"). A packet the decoder rejects, or that isn't
 *   20 ms, is dropped and counted ("MUST drop a Frame its decoder rejects").
 * - A dropped or missing Frame becomes a gap in `seq`, which [Playout] plays as
 *   silence: Android's MediaCodec offers no packet loss concealment ("Receiving Frames"
 *   allows silence then).
 *
 * Calls come on one thread (the client's network thread), in wire order.
 */
class FrameDecoder(private val newOpus: () -> OpusDecoder?) {
    private var opus: OpusDecoder? = null
    private var sender = -1
    private var spurt = -1
    /** No decoder could be made for this Turn: don't try again for every Frame. */
    private var unavailable = false

    /** Codec 1 Frames decoded and rejected, and samples decoded, since [takeCounts]. */
    var decoded = 0; private set
    var rejected = 0; private set
    private var samples = 0
    private var sumSquares = 0.0

    /** [audio]'s 20 ms of PCM, or null to drop the Frame. */
    fun decode(header: FrameHeader, audio: ByteArray): ByteArray? {
        if (header.sender != sender || header.spurt != spurt) {
            reset()
            sender = header.sender; spurt = header.spurt
        }
        return when (header.codec) {
            FrameHeader.CODEC_PCM -> audio.takeIf { it.size == FrameHeader.PCM_BYTES }
            FrameHeader.CODEC_OPUS -> decodeOpus(audio)
            else -> null // a codec this version doesn't have
        }
    }

    private fun decodeOpus(packet: ByteArray): ByteArray? {
        val d = opus ?: (if (unavailable) null else newOpus())?.also { opus = it }
        if (d == null) { unavailable = true; rejected++; return null }
        val pcm = d.decode(packet)
        if (pcm == null || pcm.size != SAMPLES) { rejected++; return null }
        decoded++; samples += pcm.size
        for (x in pcm) sumSquares += x * x.toDouble()
        return PreRollBuffer.toLittleEndian(pcm, pcm.size)
    }

    /** Forget the Turn and let go of its decoder: the next Frame starts a fresh stream. */
    fun reset() {
        opus?.release()
        opus = null
        unavailable = false
        sender = -1; spurt = -1
    }

    /** What's been decoded since the last call, for the log, and start counting again. */
    fun takeCounts(): String {
        val rms = if (samples > 0) sqrt(sumSquares / samples) else 0.0
        val level = if (rms > 0) "%.1f dBFS".format(20 * log10(rms / 32768)) else "-inf dBFS"
        return "codec 1: $decoded Frames decoded ($samples samples, RMS $level), $rejected rejected"
            .also { decoded = 0; rejected = 0; samples = 0; sumSquares = 0.0 }
    }

    companion object {
        const val SAMPLES = 320 // 20 ms at 16 kHz
    }
}
