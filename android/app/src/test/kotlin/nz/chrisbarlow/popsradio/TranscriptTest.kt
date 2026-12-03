package nz.chrisbarlow.popsradio

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** Reading the service's `transcript` message (#99, docs/protocol.md "Transcripts"). */
class TranscriptTest {
    private fun read(s: String) = Transcript.from(JSONObject(s))

    @Test fun aTranscriptIsRead() =
        assertEquals(Transcript(1, 12, "Dinner's at six"), read("""{"t":"transcript","who":1,"spurt":12,"text":"Dinner's at six"}"""))

    @Test fun theWordsAreTrimmedAndUnescaped() =
        assertEquals("Say \"hi\"", read("""{"t":"transcript","who":1,"spurt":0,"text":"  Say \"hi\" "}""")!!.text)

    @Test fun unknownFieldsAreIgnored() =
        assertEquals(Transcript(2, 3, "Yes"), read("""{"t":"transcript","who":2,"spurt":3,"text":"Yes","lang":"en"}"""))

    @Test fun anotherMessageIsNotATranscript() = assertNull(read("""{"t":"end","who":1,"reason":"end"}"""))

    @Test fun oneWithoutWhoSpurtOrTextIsIgnored() {
        assertNull(read("""{"t":"transcript","spurt":1,"text":"x"}"""))
        assertNull(read("""{"t":"transcript","who":1,"text":"x"}"""))
        assertNull(read("""{"t":"transcript","who":1,"spurt":1}"""))
    }

    @Test fun whatTheScreenShows() {
        assertEquals("Pop: Dinner's at six", Transcript(1, 0, "Dinner's at six").line(mapOf(1 to "Pop")))
        assertEquals("Someone: Hi", Transcript(9, 0, "Hi").line(mapOf(1 to "Pop")))
        assertEquals("Pop: (nothing heard)", Transcript(1, 0, "").line(mapOf(1 to "Pop")))
    }

    @Test fun theNameIsTheBoldPartOfTheLine() {
        assertEquals("Pop", Transcript(1, 0, "Hi").name(mapOf(1 to "Pop")))
        assertEquals("Someone", Transcript(9, 0, "Hi").name(mapOf(1 to "Pop")))
    }
}
