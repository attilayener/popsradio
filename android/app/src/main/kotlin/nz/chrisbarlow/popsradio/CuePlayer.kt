package nz.chrisbarlow.popsradio

import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioTrack
import android.util.Log

/**
 * Plays the Talker's own cues (#46): the squelch chirp on `granted`, the low double
 * buzz when the button goes down with no connection, and the busy tone on `denied`.
 * Also the tick when the wheel changes Channel (#57), and the two-note chime when the
 * Channel's Transcribe / Private mode changes (#124).
 * Each is a ready-made static AudioTrack on the media stream (the same pinned volume as
 * playback), so it starts at once. The kerchunk and roger beep belong to heard Turns,
 * so [PlaybackSink] plays those, in line with the speech.
 */
class CuePlayer {
    enum class Cue { CHIRP, BUZZ, BUSY, TICK, PRIVATE, TRANSCRIBE }

    private val tracks: Map<Cue, AudioTrack> = mapOf(
        Cue.CHIRP to track(Sounds.chirp()),
        Cue.BUZZ to track(Sounds.buzz()),
        Cue.BUSY to track(Sounds.busy()),
        Cue.TICK to track(Sounds.tick()),
        Cue.PRIVATE to track(Sounds.chime(private = true)),
        Cue.TRANSCRIBE to track(Sounds.chime(private = false)),
    )

    fun play(cue: Cue) {
        val t = tracks.getValue(cue)
        try {
            t.stop()
            t.reloadStaticData() // back to the start
            t.play()
            Log.i(TAG, "Cue: $cue")
        } catch (e: IllegalStateException) {
            Log.e(TAG, "Can't play $cue: $e")
        }
    }

    fun release() = tracks.values.forEach { it.release() }

    private fun track(samples: ShortArray): AudioTrack {
        val bytes = Sounds.toBytes(samples)
        return AudioTrack.Builder()
            .setAudioAttributes(AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_MEDIA)
                .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                .build())
            .setAudioFormat(AudioFormat.Builder()
                .setSampleRate(Sounds.RATE)
                .setChannelMask(AudioFormat.CHANNEL_OUT_MONO)
                .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                .build())
            .setTransferMode(AudioTrack.MODE_STATIC)
            .setBufferSizeInBytes(bytes.size)
            .build()
            .also { it.write(bytes, 0, bytes.size) }
    }

    companion object {
        const val TAG = "PopsSounds"
    }
}
