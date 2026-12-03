package nz.chrisbarlow.popsradio

import org.junit.Assert.assertEquals
import org.junit.Test

/** Where the R1 sends its own Turn for its Transcript (#99): the Channel service's /transcribe. */
class TranscriberTest {
    @Test fun theSecureChannelAddressBecomesHttpsWithTheTurnsParameters() =
        assertEquals(
            "https://pops-api.chrisbarlow.nz/transcribe?token=a%2Bb%26c&channel=family&who=3&spurt=12",
            Transcriber.url("wss://pops-api.chrisbarlow.nz", "a+b&c", "family", 3, 12),
        )

    @Test fun aLocalAddressBecomesHttp() =
        assertEquals("http://10.0.2.2:8787/transcribe?token=t&channel=test&who=1&spurt=0", Transcriber.url("ws://10.0.2.2:8787/", "t", "test", 1, 0))

    @Test fun theChannelIsEncoded() =
        assertEquals("https://h/transcribe?token=t&channel=a+b%26c&who=1&spurt=0", Transcriber.url("wss://h", "t", "a b&c", 1, 0))

    @Test fun theTextIsReadFromTheAnswer() =
        assertEquals("One, two, three.", Transcriber.text("""{"text":" One, two, three. "}"""))
}
