package nz.chrisbarlow.popsradio

import android.media.MediaCodec
import android.media.MediaCodecInfo
import android.media.MediaFormat
import android.util.Log
import java.nio.ByteBuffer
import java.nio.ByteOrder

/**
 * Opus with Android's own codec (#55), used synchronously: each call queues one
 * buffer and waits briefly for its answer. On the R1 these are Codec2's software
 * `c2.android.opus.encoder` and `c2.android.opus.decoder`, which wrap libopus.
 *
 * Both are made fresh for each Turn, so each Turn is its own Opus stream
 * (protocol.md "Codec 1"). If one can't be made, `create` logs why and returns null.
 */
private const val MIME = MediaFormat.MIMETYPE_AUDIO_OPUS
private const val RATE = 16_000
private const val TAG = "PopsOpus"
private const val WAIT_US = 20_000L // per dequeue: a software codec answers well inside one Frame
private const val TRIES = 3

/** The settings in protocol.md "Codec 1": 16 kHz mono, 20 ms, 24 kbit/s CBR. */
class MediaCodecOpusEncoder private constructor(private val codec: MediaCodec) : OpusEncoder {
    private val info = MediaCodec.BufferInfo()
    private var ptsUs = 0L

    override fun encode(pcm: ShortArray): ByteArray? = try {
        val i = codec.dequeueInputBuffer(WAIT_US)
        if (i < 0) null else {
            val buf = codec.getInputBuffer(i)!!
            buf.clear()
            buf.order(ByteOrder.LITTLE_ENDIAN).asShortBuffer().put(pcm)
            codec.queueInputBuffer(i, 0, pcm.size * 2, ptsUs, 0)
            ptsUs += FrameHeader.FRAME_MS * 1000
            nextPacket()
        }
    } catch (e: Exception) {
        Log.w(TAG, "Encoding failed: $e"); null
    }

    /** The next Opus packet out, skipping the codec-config buffers (OpusHead and delays). */
    private fun nextPacket(): ByteArray? {
        repeat(TRIES) {
            val o = codec.dequeueOutputBuffer(info, WAIT_US)
            if (o < 0) return@repeat // format changed, or not ready yet
            val config = info.flags and MediaCodec.BUFFER_FLAG_CODEC_CONFIG != 0
            val bytes = if (config || info.size == 0) null else ByteArray(info.size).also {
                codec.getOutputBuffer(o)!!.apply { position(info.offset); limit(info.offset + info.size) }.get(it)
            }
            codec.releaseOutputBuffer(o, false)
            if (bytes != null) return bytes
        }
        return null
    }

    override fun release() {
        try { codec.stop() } catch (_: Exception) {}
        codec.release()
    }

    companion object {
        const val BITRATE = 24_000

        fun create(): OpusEncoder? = try {
            val format = MediaFormat.createAudioFormat(MIME, RATE, 1).apply {
                setInteger(MediaFormat.KEY_BIT_RATE, BITRATE)
                setInteger(MediaFormat.KEY_BITRATE_MODE, MediaCodecInfo.EncoderCapabilities.BITRATE_MODE_CBR)
                setInteger(MediaFormat.KEY_MAX_INPUT_SIZE, FrameDecoder.SAMPLES * 2)
                // In-band FEC and DTX: libopus has both off unless asked, and nothing here asks.
            }
            val c = MediaCodec.createEncoderByType(MIME)
            try {
                c.configure(format, null, null, MediaCodec.CONFIGURE_FLAG_ENCODE)
                c.start()
            } catch (e: Exception) { c.release(); throw e }
            MediaCodecOpusEncoder(c)
        } catch (e: Exception) {
            Log.e(TAG, "No Opus encoder: $e"); null
        }
    }
}

/**
 * Decodes one heard Turn to 16 kHz. There's no Ogg on the wire, so it's given an
 * OpusHead with no pre-skip: every packet comes out as its own 20 ms. MediaCodec has no
 * packet loss concealment, so a lost Frame plays as silence ([FrameDecoder]).
 */
class MediaCodecOpusDecoder private constructor(private val codec: MediaCodec) : OpusDecoder {
    private val info = MediaCodec.BufferInfo()
    private var ptsUs = 0L
    /** To 16 kHz from whatever rate the decoder gives (48 kHz on the R1), set when it says. */
    private var down: OpusFormat.Downsampler? = OpusFormat.downsampler(RATE)

    override fun decode(packet: ByteArray): ShortArray? = try {
        val i = codec.dequeueInputBuffer(WAIT_US)
        if (i < 0) null else {
            codec.getInputBuffer(i)!!.apply { clear(); put(packet) }
            codec.queueInputBuffer(i, 0, packet.size, ptsUs, 0)
            ptsUs += FrameHeader.FRAME_MS * 1000
            nextPcm()
        }
    } catch (e: Exception) {
        Log.w(TAG, "Decoding failed: $e"); null
    }

    private fun nextPcm(): ShortArray? {
        repeat(TRIES) {
            val o = codec.dequeueOutputBuffer(info, WAIT_US)
            if (o == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED) {
                val rate = codec.outputFormat.getInteger(MediaFormat.KEY_SAMPLE_RATE)
                down = OpusFormat.downsampler(rate)
                if (!rateLogged) { rateLogged = true; Log.i(TAG, "Opus decoder output: $rate Hz, filtered down to 16 kHz") }
                return@repeat
            }
            if (o < 0) return@repeat
            val bytes = ByteArray(info.size)
            codec.getOutputBuffer(o)!!.apply { position(info.offset); limit(info.offset + info.size) }.get(bytes)
            codec.releaseOutputBuffer(o, false)
            if (bytes.isEmpty()) return@repeat
            return down?.process(OpusFormat.samples(bytes)) // null (dropped) at a rate it can't bring down
        }
        return null
    }

    override fun release() {
        try { codec.stop() } catch (_: Exception) {}
        codec.release()
    }

    companion object {
        private var logged = false
        private var rateLogged = false

        fun create(): OpusDecoder? = try {
            val format = MediaFormat.createAudioFormat(MIME, RATE, 1).apply {
                setByteBuffer("csd-0", ByteBuffer.wrap(OpusFormat.opusHead(channels = 1, preSkip = 0, inputRate = RATE)))
                setByteBuffer("csd-1", nanos(0)) // codec delay: none to skip
                setByteBuffer("csd-2", nanos(80_000_000)) // seek pre-roll, unused: nothing seeks
            }
            val c = MediaCodec.createDecoderByType(MIME)
            try {
                c.configure(format, null, null, 0)
                c.start()
            } catch (e: Exception) { c.release(); throw e }
            if (!logged) { logged = true; Log.i(TAG, "Opus decoder: ${c.name}") }
            MediaCodecOpusDecoder(c)
        } catch (e: Exception) {
            Log.e(TAG, "No Opus decoder: $e"); null
        }

        private fun nanos(ns: Long) = ByteBuffer.allocate(8).order(ByteOrder.nativeOrder()).putLong(ns).apply { flip() }
    }
}
