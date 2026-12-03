package nz.chrisbarlow.popsradio

import org.junit.Assert.assertEquals
import org.junit.Test

/** Where the R1 sends a heard Turn for its Transcript (#99): the Channel service's /transcribe. */
class TranscriberTest {
    @Test fun theSecureChannelAddressBecomesHttps() =
        assertEquals("https://pops-api.chrisbarlow.nz/transcribe?token=a%2Bb%26c", Transcriber.url("wss://pops-api.chrisbarlow.nz", "a+b&c"))

    @Test fun aLocalAddressBecomesHttp() =
        assertEquals("http://10.0.2.2:8787/transcribe?token=t", Transcriber.url("ws://10.0.2.2:8787/", "t"))

    @Test fun theTextIsReadFromTheAnswer() =
        assertEquals("One, two, three.", Transcriber.text("""{"text":" One, two, three. "}"""))
}
