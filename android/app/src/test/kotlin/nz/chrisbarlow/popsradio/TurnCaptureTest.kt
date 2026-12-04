package nz.chrisbarlow.popsradio

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The Talker's captured audio as encoded Frames (#55, protocol.md "Codec 1" and
 * "Pre-roll"): the codec is chosen at each press from the send-codec switch, codec 1
 * gets a fresh encoder per Turn, and every Frame keeps the PCM it was made from.
 */
class TurnCaptureTest {
    /** A fake Opus encoder: each packet is the Turn's encoder number, then a count. */
    private class FakeEncoder(val id: Int) : OpusEncoder {
        var count = 0
        var released = false
        var fail = false
        override fun encode(pcm: ShortArray): ByteArray? {
            assertEquals(320, pcm.size)
            return if (fail) null else byteArrayOf(id.toByte(), (count++).toByte())
        }
        override fun release() { released = true }
    }

    private var codec = FrameHeader.CODEC_PCM
    private val encoders = mutableListOf<FakeEncoder>()
    private var encoderFails = false
    private var whileMaking: () -> Unit = {}
    private val capture: TurnCapture = TurnCapture({ codec }, {
        whileMaking()
        if (encoderFails) null else FakeEncoder(encoders.size + 1).also { encoders += it }
    })

    private fun samples(v: Int) = ShortArray(320) { v.toShort() }
    private fun pcm(v: Int) = PreRollBuffer.toLittleEndian(samples(v), 320)

    @Test fun codec0FramesAreTheirOwnPcm() {
        capture.start()
        capture.add(samples(1))
        val f = capture.drain().single()
        assertEquals(FrameHeader.CODEC_PCM, f.codec)
        assertArrayEquals(pcm(1), f.payload)
        assertArrayEquals(pcm(1), f.pcm)
        assertTrue(encoders.isEmpty()) // codec 0 never makes an encoder
    }

    @Test fun codec1FramesAreOpusPacketsAndKeepTheirPcm() {
        codec = FrameHeader.CODEC_OPUS
        capture.start()
        capture.add(samples(1)); capture.add(samples(2))
        val got = capture.drain()
        assertEquals(listOf(1, 1), got.map { it.codec })
        assertArrayEquals(byteArrayOf(1, 0), got[0].payload)
        assertArrayEquals(byteArrayOf(1, 1), got[1].payload)
        assertArrayEquals(pcm(2), got[1].pcm) // for the Transcript's WAV
    }

    /** Pre-roll is kept as encoded Frames, up to 50, the oldest dropped first. */
    @Test fun preRollKeepsUpTo50EncodedFrames() {
        codec = FrameHeader.CODEC_OPUS
        capture.start()
        repeat(60) { capture.add(samples(it)) }
        val got = capture.drain()
        assertEquals(50, got.size)
        assertEquals(10, got.first().payload[1].toInt())
    }

    @Test fun eachTurnGetsAFreshEncoderAndTheLastIsReleased() {
        codec = FrameHeader.CODEC_OPUS
        capture.start(); capture.add(samples(1)); capture.stop(); capture.drain()
        capture.start(); capture.add(samples(1))
        assertEquals(2, encoders.size)
        assertTrue(encoders[0].released)
        assertArrayEquals(byteArrayOf(2, 0), capture.drain().single().payload) // the stream starts again
    }

    /** protocol.md "Pre-roll": if denied, discard the Frames, and with codec 1 the encoder state too. */
    @Test fun discardThrowsAwayTheFramesAndTheEncoder() {
        codec = FrameHeader.CODEC_OPUS
        capture.start(); capture.add(samples(1))
        capture.discard()
        assertTrue(encoders[0].released)
        assertTrue(capture.drain().isEmpty())
    }

    /** The switch can be flipped any time; the Turn being sent keeps its codec. */
    @Test fun switchingMidTurnChangesNothingUntilTheNextPress() {
        codec = FrameHeader.CODEC_OPUS
        capture.start(); capture.add(samples(1))
        codec = FrameHeader.CODEC_PCM
        capture.add(samples(2))
        assertEquals(listOf(1, 1), capture.drain().map { it.codec })
    }

    /** The owner's rule for #55: going back from Opus to codec 0 needs no rebuild, and takes from the next Turn. */
    @Test fun switching1To0SendsCodec0FromTheNextTurn() {
        val wire = mutableListOf<FrameHeader>()
        val source = object : FrameSource {
            override fun start() { capture.start() }
            override fun drain() = capture.drain()
            override fun stop() = capture.stop()
            override fun discard() = capture.discard()
        }
        val turn = TurnSender(source, object : TurnSender.Out {
            override fun floor() {}
            override fun end() {}
            override fun frame(bytes: ByteArray, pcm: ByteArray) { wire += FrameHeader.read(bytes)!! }
        }).apply { you = 2 }

        codec = FrameHeader.CODEC_OPUS
        turn.down(); capture.add(samples(1)); turn.granted(); capture.add(samples(2)); turn.tick(); turn.up()
        codec = FrameHeader.CODEC_PCM // `--es codec 0`
        turn.down(); capture.add(samples(3)); turn.granted(); turn.up()

        assertEquals(listOf(1 to 0, 1 to 0, 0 to 1), wire.map { it.codec to it.spurt })
        assertEquals(listOf(0, 1, 0), wire.map { it.seq })
    }

    /** No Opus encoder on this Radio: that Turn goes out as codec 0, never silently empty. */
    @Test fun withNoEncoderTheTurnFallsBackToCodec0() {
        codec = FrameHeader.CODEC_OPUS
        encoderFails = true
        capture.start(); capture.add(samples(1))
        val f = capture.drain().single()
        assertEquals(FrameHeader.CODEC_PCM, f.codec)
        assertArrayEquals(pcm(1), f.payload)
    }

    @Test fun aPacketTheEncoderCantMakeIsLeftOutAndCounted() {
        codec = FrameHeader.CODEC_OPUS
        capture.start()
        encoders[0].fail = true
        capture.add(samples(1))
        assertTrue(capture.drain().isEmpty())
        assertEquals(1, capture.encodeFailures)
    }

    @Test fun nothingIsKeptBetweenPresses() {
        capture.add(samples(1)) // after stop, before the next start
        capture.start()
        assertTrue(capture.drain().isEmpty())
    }

    /** Making a platform encoder takes about 100 ms on the R1: one is made ahead, off the press. */
    @Test fun aPreparedEncoderIsUsedByTheNextPress() {
        codec = FrameHeader.CODEC_OPUS
        capture.prepare()
        assertEquals(1, encoders.size)
        capture.start(); capture.add(samples(1))
        assertEquals(1, encoders.size) // the spare, not a new one
        assertArrayEquals(byteArrayOf(1, 0), capture.drain().single().payload)
    }

    @Test fun prepareOnlyEverHoldsOneSpare() {
        codec = FrameHeader.CODEC_OPUS
        capture.prepare(); capture.prepare()
        assertEquals(1, encoders.size)
    }

    @Test fun prepareDoesNothingWhileSendingCodec0() {
        capture.prepare()
        assertTrue(encoders.isEmpty())
    }

    /** A spare made for codec 1 is never used for a codec 0 Turn, and goes on release. */
    @Test fun releaseLetsGoOfTheSpare() {
        codec = FrameHeader.CODEC_OPUS
        capture.prepare()
        codec = FrameHeader.CODEC_PCM
        capture.start(); capture.add(samples(1))
        assertEquals(FrameHeader.CODEC_PCM, capture.drain().single().codec)
        capture.release()
        assertTrue(encoders[0].released)
    }

    /** A prepare that finishes after the capture is released mustn't keep its encoder. */
    @Test fun anEncoderMadeAfterReleaseIsLetGo() {
        codec = FrameHeader.CODEC_OPUS
        whileMaking = { capture.release() } // the radio screen closes while the encoder is being made
        capture.prepare()
        assertEquals(1, encoders.size)
        assertTrue(encoders[0].released)
    }

    @Test fun switchingBackTo0LetsGoOfTheSpare() {
        codec = FrameHeader.CODEC_OPUS
        capture.prepare()
        codec = FrameHeader.CODEC_PCM
        capture.start()
        assertTrue(encoders[0].released)
    }
}
