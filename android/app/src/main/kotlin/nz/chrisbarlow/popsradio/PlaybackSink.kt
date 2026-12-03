package nz.chrisbarlow.popsradio

import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioTrack
import android.os.Process
import android.os.SystemClock
import android.util.Log

/**
 * Plays each heard Turn (#43): a [FrameSink] on the audio seam. Each Turn opens with
 * a kerchunk and, once it has played out to its `end`, closes with a roger beep and
 * squelch tail (#46).
 *
 * It plays on the media stream, because the home screen pins the media volume on
 * every R1, so both R1s play at the same loudness. [Playout] decides what plays
 * when (80 ms after a Turn's first Frame, silence for gaps); this class only feeds
 * an AudioTrack from its own thread, and stops the track when a Turn has drained.
 *
 * Each Turn's Frame count, gaps, stalls and AudioTrack underruns go to logcat
 * under the tag [TAG].
 */
class PlaybackSink : FrameSink {
    // TEMPORARY(hack day): raw 16 kHz PCM (codec 0); Opus (codec 1) comes in protocol v0.2.
    private val playout = Playout(startDelayMs = START_DELAY_MS)
    private val kerchunk = Sounds.toBytes(Sounds.kerchunk())
    private val roger = Sounds.toBytes(Sounds.roger())
    @Volatile private var running = true
    private val thread = Thread(::loop, "playback").apply { start() }

    override fun frame(header: FrameHeader, audio: ByteArray) {
        if (header.codec != FrameHeader.CODEC_PCM || audio.size != FrameHeader.PCM_BYTES) return
        playout.frame(header, audio, SystemClock.elapsedRealtime())
    }

    override fun ended(who: Int) = playout.ended(who)

    override fun stop() = playout.reset()

    override fun close() {
        running = false
        playout.reset()
        thread.interrupt()
    }

    private fun loop() {
        Process.setThreadPriority(Process.THREAD_PRIORITY_URGENT_AUDIO)
        val minBytes = AudioTrack.getMinBufferSize(RATE, AudioFormat.CHANNEL_OUT_MONO, AudioFormat.ENCODING_PCM_16BIT)
        val track = AudioTrack.Builder()
            .setAudioAttributes(AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_MEDIA) // the media stream: its volume is pinned on every R1
                .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                .build())
            .setAudioFormat(AudioFormat.Builder()
                .setSampleRate(RATE)
                .setChannelMask(AudioFormat.CHANNEL_OUT_MONO)
                .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                .build())
            .setTransferMode(AudioTrack.MODE_STREAM)
            .setBufferSizeInBytes(maxOf(minBytes, 2 * FrameHeader.PCM_BYTES))
            .build()
        Log.i(TAG, "AudioTrack ready: min buffer $minBytes bytes, buffer ${track.bufferSizeInFrames} samples")
        var playing = false
        var mark = Stats(0, 0, 0, 0)
        try {
            while (running) {
                if (!playing) mark = stats(track) // counts for the Turn about to start
                val started = playout.turnsStarted
                val finished = playout.turnsFinished
                val audio = playout.next(SystemClock.elapsedRealtime())
                // Someone else's Turn played out to its end: roger beep and squelch tail (#46).
                // Only heard Turns come here, so the Talker never hears their own.
                if (playout.turnsFinished > finished && playing) {
                    track.write(roger, 0, roger.size)
                    Log.i(TAG, "Roger beep")
                }
                if (audio == null) {
                    if (playing && !playout.busy) {
                        track.stop() // plays out what's written, then stops
                        playing = false
                        val now = stats(track)
                        Log.i(TAG, "Turn played: ${now.played - mark.played} Frames, ${now.gaps - mark.gaps} gaps, " +
                            "${now.stalls - mark.stalls} stalls, ${now.underruns - mark.underruns} underruns")
                    }
                    Thread.sleep(IDLE_POLL_MS)
                    continue
                }
                if (!playing) {
                    track.play()
                    playing = true
                }
                // A Turn's first Frame: a short kerchunk, then speech (#46).
                if (playout.turnsStarted > started) {
                    track.write(kerchunk, 0, kerchunk.size)
                    Log.i(TAG, "Kerchunk")
                }
                track.write(audio, 0, audio.size) // blocks: the track's own clock paces the loop
            }
        } catch (_: InterruptedException) {
        } finally {
            track.release()
        }
    }

    private class Stats(val played: Int, val gaps: Int, val stalls: Int, val underruns: Int)

    private fun stats(track: AudioTrack) = Stats(playout.played, playout.gaps, playout.stalls, track.underrunCount)

    companion object {
        const val TAG = "PopsPlayback"
        const val RATE = 16_000
        const val START_DELAY_MS = 80L
        const val IDLE_POLL_MS = 5L
    }
}
