package nz.chrisbarlow.popsradio

import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioTrack
import android.os.Process
import android.os.SystemClock
import android.util.Log

/**
 * Plays each heard Turn (#43): a [FrameSink] on the audio seam.
 *
 * It plays on the media stream, because the home screen pins the media volume on
 * every R1, so both R1s play at the same loudness. [Playout] decides what plays
 * when (80 ms after a Turn's first Frame, silence for gaps); this class only feeds
 * an AudioTrack from its own thread, and stops the track when there's nothing left.
 *
 * If the AudioTrack can't be made, started or written to, it logs why, lets go of
 * the track and carries on without playback, trying again for the next Turn. The app
 * keeps running either way.
 *
 * Each Turn's Frame count, gaps, stalls, skipped Frames and AudioTrack underruns go
 * to logcat under the tag [TAG].
 */
class PlaybackSink : FrameSink {
    private val playout = Playout(startDelayMs = START_DELAY_MS)
    /** Codec 0 and codec 1 to 16 kHz PCM, whatever this R1 sends (#55). Locked: close comes from the main thread. */
    private val decoder = FrameDecoder(MediaCodecOpusDecoder::create)
    private val kerchunk = Sounds.toBytes(Sounds.kerchunk())
    private val roger = Sounds.toBytes(Sounds.roger())
    @Volatile private var running = true
    private val thread = Thread(::loop, "playback").apply { start() }

    private var track: AudioTrack? = null
    private var playing = false

    override fun frame(header: FrameHeader, audio: ByteArray) {
        val pcm = synchronized(decoder) { decoder.decode(header, audio) } ?: return // dropped: plays as a gap
        playout.frame(header, pcm, SystemClock.elapsedRealtime())
    }

    override fun ended(who: Int) {
        synchronized(decoder) {
            if (decoder.decoded + decoder.rejected > 0) Log.i(TAG, "Turn heard from $who: ${decoder.takeCounts()}")
            decoder.reset() // `end` comes after the Turn's last Frame: let its decoder go
        }
        playout.ended(who)
    }

    override fun stop() {
        synchronized(decoder) { decoder.reset() }
        playout.reset()
    }

    override fun close() {
        running = false
        synchronized(decoder) { decoder.reset() }
        playout.reset()
        thread.interrupt()
    }

    private fun loop() {
        Process.setThreadPriority(Process.THREAD_PRIORITY_URGENT_AUDIO)
        var mark = stats()
        try {
            while (running) {
                val started = playout.turnsStarted
                val finished = playout.turnsFinished
                val before = stats()
                val audio = playout.next(SystemClock.elapsedRealtime())
                if (playout.turnsFinished > finished) {
                    logTurn(mark, before)
                    turnFinished()
                }
                if (playout.turnsStarted > started) mark = before
                if (audio == null) {
                    if (playing && playout.busy) {
                        // The next Turn is waiting out its 80 ms: keep the track fed, so it
                        // doesn't run dry and count underruns against either Turn.
                        write(SILENCE)
                    } else {
                        if (playing) { track?.stop(); playing = false } // plays out what's written
                        Thread.sleep(IDLE_POLL_MS)
                    }
                    continue
                }
                if (!playing && !startTrack()) {
                    Thread.sleep(FrameHeader.FRAME_MS) // no playback this time: let the Turn go by
                    continue
                }
                if (playout.turnsStarted > started) turnStarted()
                write(audio) // blocks: the track's own clock paces the loop
            }
        } catch (_: InterruptedException) {
        } finally {
            releaseTrack()
        }
    }

    /** A Turn's first Frame: a short kerchunk, then speech (#46). */
    private fun turnStarted() {
        write(kerchunk)
        Log.i(TAG, "Kerchunk")
    }

    /**
     * Someone else's Turn played out to its end: roger beep and squelch tail (#46).
     * Only heard Turns come here, so the Talker never hears their own.
     */
    private fun turnFinished() {
        if (!playing) return
        write(roger)
        Log.i(TAG, "Roger beep")
    }

    /** Makes the track if need be, and starts it. False, and no track, if that fails. */
    private fun startTrack(): Boolean = try {
        val t = track ?: buildTrack().also { track = it }
        t.play()
        playing = true
        true
    } catch (e: Exception) {
        Log.e(TAG, "Can't start playback, carrying on without it: $e")
        releaseTrack()
        false
    }

    private fun buildTrack(): AudioTrack {
        val minBytes = AudioTrack.getMinBufferSize(RATE, AudioFormat.CHANNEL_OUT_MONO, AudioFormat.ENCODING_PCM_16BIT)
        val t = AudioTrack.Builder()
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
        Log.i(TAG, "AudioTrack ready: min buffer $minBytes bytes, buffer ${t.bufferSizeInFrames} samples")
        return t
    }

    /** Writes to the track. On an error, logs it and lets go of the track, to be made again. */
    private fun write(bytes: ByteArray) {
        val t = track ?: return
        val n = try { t.write(bytes, 0, bytes.size) } catch (e: IllegalStateException) { AudioTrack.ERROR_INVALID_OPERATION }
        if (n >= 0) return
        Log.e(TAG, "AudioTrack write failed ($n): making a new track")
        releaseTrack()
        Thread.sleep(ERROR_BACKOFF_MS)
    }

    private fun releaseTrack() {
        try { track?.release() } catch (_: Exception) {}
        track = null
        playing = false
    }

    private class Stats(val played: Int, val gaps: Int, val stalls: Int, val skipped: Int, val underruns: Int)

    private fun stats() = Stats(playout.played, playout.gaps, playout.stalls, playout.skipped, track?.underrunCount ?: 0)

    private fun logTurn(from: Stats, to: Stats) = Log.i(TAG, "Turn played: ${to.played - from.played} Frames, " +
        "${to.gaps - from.gaps} gaps, ${to.stalls - from.stalls} stalls, ${to.skipped - from.skipped} skipped, " +
        "${maxOf(0, to.underruns - from.underruns)} underruns")

    companion object {
        const val TAG = "PopsPlayback"
        const val RATE = 16_000
        const val START_DELAY_MS = 80L
        const val IDLE_POLL_MS = 5L
        const val ERROR_BACKOFF_MS = 100L
        private val SILENCE = ByteArray(FrameHeader.PCM_BYTES)
    }
}
