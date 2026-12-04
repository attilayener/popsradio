package nz.chrisbarlow.popsradio

/**
 * The send-codec switch (#55): which codec this R1's Turns go out in. Codec 0 unless
 * set, so nothing sends Opus until every Radio decodes it (RFC 0002's rollout). It is
 * set over adb, remembered across restarts, and can always go back to codec 0 without
 * a rebuild:
 *
 *   adb shell am start -n nz.chrisbarlow.popsradio/.MainActivity --es codec 1   # send Opus
 *   adb shell am start -n nz.chrisbarlow.popsradio/.MainActivity --es codec 0   # send raw PCM again
 *
 * It takes effect from the next press. Whatever it says, the R1 plays both codecs.
 */
object SendCodec {
    const val DEFAULT = FrameHeader.CODEC_PCM
    const val PREF = "codec"

    /** The extra's value as a codec: "0"/"pcm" or "1"/"opus", or null for anything else. */
    fun parse(s: String?): Int? = when (s?.trim()?.lowercase()) {
        "0", "pcm" -> FrameHeader.CODEC_PCM
        "1", "opus" -> FrameHeader.CODEC_OPUS
        else -> null
    }

    /** A remembered value, or codec 0 if it isn't one we send. */
    fun remembered(v: Int): Int = if (v == FrameHeader.CODEC_OPUS) FrameHeader.CODEC_OPUS else FrameHeader.CODEC_PCM

    fun describe(codec: Int) = if (codec == FrameHeader.CODEC_OPUS) "codec 1 (Opus)" else "codec 0 (raw PCM)"
}
