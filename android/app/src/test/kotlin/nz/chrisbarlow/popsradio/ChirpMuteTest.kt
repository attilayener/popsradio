package nz.chrisbarlow.popsradio

import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The Talker's static on `granted` mustn't go out in the Turn (#90). On R1 A the speaker
 * was still playing it until about 340 ms after it started (laptop recorder, 4 December):
 * its 100 ms, then about 240 ms of output latency. A 200 ms mute let a sliver through,
 * and with two R1s in one room that sliver went round and round.
 */
class ChirpMuteTest {
    private val chirpMs = Sounds.chirp().size * 1000L / Sounds.RATE
    private val measuredLatencyMs = 240L

    @Test fun theMuteCoversTheChirpAndTheSpeakersLatency() =
        assertTrue("mute ${MainActivity.CHIRP_MUTE_MS} ms", MainActivity.CHIRP_MUTE_MS >= chirpMs + measuredLatencyMs)
}
