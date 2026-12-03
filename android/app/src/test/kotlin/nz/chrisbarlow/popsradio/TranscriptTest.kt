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

    // #120: each Transcript carries its Talker's name at the time, and when the Turn ended.

    @Test fun theNameAndTimeAreRead() =
        assertEquals(Transcript(1, 12, "Dinner's at six", "Pop", 1764792000000),
            read("""{"t":"transcript","who":1,"name":"Pop","spurt":12,"text":"Dinner's at six","at":1764792000000}"""))

    @Test fun itsOwnNameWinsOverTheIdsName() =
        assertEquals("Pop", Transcript(1, 0, "Hi", name = "Pop").name(mapOf(1 to "Nana")))

    @Test fun anEmptyNameFallsBackToTheIdsName() =
        assertEquals("Nana", read("""{"t":"transcript","who":1,"name":"","spurt":0,"text":"Hi","at":5}""")!!.name(mapOf(1 to "Nana")))

    @Test fun aNullNameOrTimeIsNone() =
        assertEquals(Transcript(1, 0, "Hi"), read("""{"t":"transcript","who":1,"name":null,"spurt":0,"text":"Hi","at":null}"""))

    private fun readList(s: String) = Transcript.list(JSONObject(s))

    @Test fun theJoinListIsReadOldestFirst() = assertEquals(
        listOf(Transcript(1, 3, "Hello", "Pop", 100), Transcript(2, 0, "Yes", "Nana", 200)),
        readList("""{"t":"transcripts","list":[
            {"who":1,"name":"Pop","spurt":3,"text":"Hello","at":100},
            {"who":2,"name":"Nana","spurt":0,"text":" Yes ","at":200}]}"""))

    @Test fun anEmptyJoinListIsEmpty() = assertEquals(emptyList<Transcript>(), readList("""{"t":"transcripts","list":[]}"""))

    @Test fun aBrokenEntryInTheJoinListIsSkipped() = assertEquals(
        listOf(Transcript(2, 0, "Yes", "Nana", 200)),
        readList("""{"t":"transcripts","list":[{"who":1,"spurt":3},null,7,{"who":2,"name":"Nana","spurt":0,"text":"Yes","at":200}]}"""))

    @Test fun aJoinListWithoutItsListIsIgnored() = assertNull(readList("""{"t":"transcripts"}"""))

    @Test fun aTimeThatIsntOneIsNone() =
        assertNull(read("""{"t":"transcript","who":1,"spurt":0,"text":"Hi","at":"soon"}""")!!.at)

    @Test fun anotherMessageIsNotAJoinList() = assertNull(readList("""{"t":"transcript","who":1,"spurt":1,"text":"x"}"""))
}
