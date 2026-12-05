package nz.chrisbarlow.popsradio

import android.os.SystemClock
import kotlin.math.PI
import kotlin.math.sin

/**
 * A debug build's test capture (#429): while the button is down, a 440 Hz tone, 20 ms at a time
 * by the clock, in place of the microphone. CI's emulator has no microphone, so this is how its
 * Turn is sent, through the same [TurnCapture], Pre-roll, codec and Frames as [MicSource].
 * `adb shell am start -n nz.chrisbarlow.popsradio/.MainActivity --es mic tone` (debug only).
 */
class ToneSource(sendCodec: () -> Int) : FrameSource {
    private val capture = TurnCapture(sendCodec, MediaCodecOpusEncoder::create, maxFrames = MicSource.PRE_ROLL_FRAMES)
    @Volatile private var pacer: Thread? = null

    override fun start() {
        endPacer()
        capture.start()
        val t = Thread({
            val samples = ShortArray(MicSource.SAMPLES)
            val t0 = SystemClock.elapsedRealtime()
            var n = 0
            while (pacer === Thread.currentThread()) {
                for (i in samples.indices) samples[i] = (10_000 * sin(2 * PI * 440 * (n * samples.size + i) / MicSource.RATE)).toInt().toShort()
                capture.add(samples)
                n++
                val wait = t0 + n * FrameHeader.FRAME_MS - SystemClock.elapsedRealtime()
                if (wait > 0) try { Thread.sleep(wait) } catch (_: InterruptedException) { return@Thread }
            }
        }, "tone")
        pacer = t // before it starts, so its first look finds itself
        t.start()
    }

    override fun drain(): List<SourceFrame> = capture.drain()

    override fun stop() {
        endPacer()
        capture.stop()
    }

    override fun discard() = capture.discard()

    override fun close() {
        endPacer()
        capture.release()
    }

    /** Stops the tone thread and waits for it, so it never adds to the next press's capture. */
    private fun endPacer() {
        val t = pacer ?: return
        pacer = null
        t.interrupt()
        t.join(100)
    }
}
