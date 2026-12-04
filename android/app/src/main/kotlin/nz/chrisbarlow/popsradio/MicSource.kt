package nz.chrisbarlow.popsradio

import android.annotation.SuppressLint
import android.media.AudioFormat
import android.media.AudioRecord
import android.os.Process
import android.os.SystemClock
import android.util.Log
import java.util.concurrent.atomic.AtomicReference
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.log10
import kotlin.math.sin
import kotlin.math.sqrt

/**
 * The microphone as a [FrameSource] (#44): 16 kHz mono 16-bit, 320 samples (20 ms)
 * per Frame. Frames are kept from the moment the button goes down, and wait in a
 * [PreRollBuffer] until the client drains them, so the first word isn't clipped.
 *
 * **The microphone is opened ahead of time** ([open], while the radio screen is in
 * front), because on the R1 opening it takes about 200 ms: longer than `granted`
 * takes to arrive. Audio read while the button is up is thrown away at once; only
 * Frames from button down to button up are kept. If [open] wasn't called, [start]
 * opens it then, and the first ~200 ms of the press are lost.
 *
 * [audioSource] is a MediaRecorder.AudioSource: VOICE_COMMUNICATION (noise
 * suppression, gain control, echo cancelling) or MIC (raw). Each press's timing and
 * level go to logcat under the tag [TAG].
 *
 * The RECORD_AUDIO permission is granted at install (`adb install -g`), so nobody taps
 * a dialog on the R1.
 */
class MicSource(
    private val audioSource: Int,
    private val sourceName: String,
    /** The send-codec switch (#55, [SendCodec]), read at each press. */
    sendCodec: () -> Int = { SendCodec.DEFAULT },
    /**
     * A test aid (#55): each kept Frame is a 440 Hz tone in place of what the microphone
     * heard, so a Turn can be sent from the laptop (`tools/r1/hold-talk.sh`) without
     * recording the room. `--es mic tone`; `--es mic voice` puts the microphone back.
     */
    private val testTone: Boolean = false,
) : FrameSource {
    /** The press's Frames, in the codec the switch said at button down, waiting as Pre-roll (#55). */
    private val capture = TurnCapture(sendCodec, MediaCodecOpusEncoder::create, maxFrames = PRE_ROLL_FRAMES)
    /** The open microphone, if any. Its thread sets this back to null if the microphone fails. */
    private val reader = AtomicReference<Reader?>(null)
    private var openedForPress = false

    /** A button press being kept: when it went down, and what's been captured so far. */
    private class Press(val downAt: Long) {
        var frames = 0
        var sumSquares = 0.0
        var peak = 0
    }

    @Volatile private var press: Press? = null

    override fun open() {
        val r = Reader()
        if (reader.compareAndSet(null, r)) r.start()
        prepareEncoder()
    }

    /** If the switch says codec 1, make the next press's Opus encoder now, on its own thread (#55). */
    fun prepareEncoder() = Thread({ capture.prepare() }, "opus-prepare").start()

    override fun close() {
        endPress()
        capture.release()
        reader.getAndSet(null)?.running = false
    }

    override fun start() {
        val t0 = SystemClock.elapsedRealtime()
        val codec = capture.start()
        if (codec == FrameHeader.CODEC_OPUS) {
            Log.i(TAG, "Sending codec 1 (Opus): encoder ready in ${SystemClock.elapsedRealtime() - t0} ms")
            prepareEncoder() // for the press after this one
        }
        if (reader.get() == null) { open(); openedForPress = true }
        press = Press(t0)
    }

    override fun drain(): List<SourceFrame> = capture.drain()

    override fun stop() {
        endPress()
        capture.stop()
        if (openedForPress) { openedForPress = false; reader.getAndSet(null)?.running = false }
    }

    override fun discard() = capture.discard()

    private val mute = CaptureMute()

    /** Send silence for [ms] from now, while a cue plays through the speaker (#46). */
    fun muteFor(ms: Long) = mute.muteFor(ms, SystemClock.elapsedRealtime())

    private fun endPress() {
        val p = press ?: return
        press = null
        val rms = if (p.frames > 0) sqrt(p.sumSquares / (p.frames * SAMPLES)) else 0.0
        Log.i(TAG, "Kept ${p.frames} Frames ($sourceName), RMS ${dbfs(rms)} dBFS, peak ${dbfs(p.peak.toDouble())} dBFS, " +
            "${capture.dropped} dropped from a full Pre-roll so far, ${capture.encodeFailures} Opus encode failures")
    }

    /** Reads the microphone 20 ms at a time, on its own thread, while the source is open. */
    private inner class Reader : Thread("capture") {
        @Volatile var running = true

        override fun run() {
            try {
                capture()
            } catch (e: Exception) {
                Log.e(TAG, "The microphone failed: $e")
            } finally {
                // Let open() or the next press open it again, unless it was already closed or replaced.
                if (reader.compareAndSet(this, null) && running) Log.w(TAG, "The microphone stopped; it opens again on the next press")
            }
        }

        @SuppressLint("MissingPermission") // granted at install time
        private fun capture() {
            Process.setThreadPriority(Process.THREAD_PRIORITY_URGENT_AUDIO)
            val openedAt = SystemClock.elapsedRealtime()
            val minBytes = AudioRecord.getMinBufferSize(RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT)
            val rec = try {
                AudioRecord(audioSource, RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT,
                    maxOf(minBytes, 10 * FrameHeader.PCM_BYTES))
            } catch (e: Exception) {
                Log.e(TAG, "Can't open the microphone: $e"); return
            }
            if (rec.state != AudioRecord.STATE_INITIALIZED) { Log.e(TAG, "The microphone didn't initialise"); rec.release(); return }
            val samples = ShortArray(SAMPLES)
            var first = true
            try {
                rec.startRecording()
                while (running) {
                    var got = 0
                    while (got < SAMPLES && running) {
                        val n = rec.read(samples, got, SAMPLES - got)
                        if (n < 0) { Log.e(TAG, "Microphone read failed: $n"); return }
                        got += n
                    }
                    if (got < SAMPLES) break // closing mid-Frame: drop the part
                    if (first) { first = false; Log.i(TAG, "Microphone open ($sourceName): first 20 ms read ${SystemClock.elapsedRealtime() - openedAt} ms after opening") }
                    val p = press ?: continue // the button is up: throw it away
                    if (testTone) toneInto(samples, p.frames) // `--es mic tone`: the room is never kept
                    mute.apply(samples, SystemClock.elapsedRealtime()) // the chirp plays: send silence
                    if (p.frames == 0) Log.i(TAG, "First kept Frame ${SystemClock.elapsedRealtime() - p.downAt} ms after button down")
                    for (s in samples) { p.sumSquares += s * s.toDouble(); if (abs(s.toInt()) > p.peak) p.peak = abs(s.toInt()) }
                    p.frames++
                    capture.add(samples)
                }
            } finally {
                try { rec.stop() } catch (_: IllegalStateException) {}
                rec.release()
                Log.i(TAG, "Microphone closed")
            }
        }
    }

    /** Frame [n] of a continuous 440 Hz tone at about a third of full scale. */
    private fun toneInto(samples: ShortArray, n: Int) {
        for (i in samples.indices) samples[i] = (10_000 * sin(2 * PI * 440 * (n * SAMPLES + i) / RATE)).toInt().toShort()
    }

    private fun dbfs(x: Double) = if (x <= 0) "-inf" else "%.1f".format(20 * log10(x / 32768.0))

    companion object {
        const val TAG = "PopsCapture"
        const val RATE = 16_000
        const val SAMPLES = 320 // 20 ms
        const val PRE_ROLL_FRAMES = 50 // 1 s, protocol v0.1
    }
}
