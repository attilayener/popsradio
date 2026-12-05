package nz.chrisbarlow.popsradio

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/**
 * Each screen state's word and colours (#112, docs/client-behaviour.md), shared by the R1 and
 * the phone (#429), and which state a phone shows, as iOS's RadioState does.
 */
class RadioStateTest {
    private fun rgb(c: Int) = "%06X".format(c and 0xFFFFFF)

    @Test fun eachStateHasItsWordAndColour() {
        val looks = RadioState.entries.associate { it.name to Triple(it.word, rgb(it.colour), it.dark) }
        assertEquals(
            mapOf(
                "CONNECTING" to Triple("CONNECTING", "555555", false),
                "NOT_CONNECTED" to Triple("NOT CONNECTED", "C77C02", true),
                "READY" to Triple("READY", "4A4A4A", false),
                "ASKING" to Triple("…", "6A6A6A", false),
                "TALKING" to Triple("TALKING", "C62828", false),
                "WAIT" to Triple("WAIT", "C77C02", true),
                "LISTENING" to Triple("LISTENING", "2E7D32", false),
                "CLOSED" to Triple("CLOSED", "555555", false),
            ),
            looks,
        )
    }

    @Test fun theColoursAreOpaque() = RadioState.entries.forEach { assertEquals(it.name, 0xFF, it.colour ushr 24) }

    @Test fun amberTakesDarkTextAndTheRestWhite() {
        assertEquals("1C1C1C", rgb(RadioState.WAIT.ink))
        assertEquals("1C1C1C", rgb(RadioState.NOT_CONNECTED.ink))
        assertEquals("FFFFFF", rgb(RadioState.READY.ink))
        RadioState.entries.forEach { assertEquals(it.name, 0xFF, it.ink ushr 24) }
    }

    @Test fun theTalkButtonIsOrange() = assertEquals("E86A1C", rgb(RadioState.TALK_BUTTON))

    /** The doc is the source: a colour changed there and not here fails this. */
    @Test fun theColoursAreClientBehavioursColours() {
        val doc = File("../../docs/client-behaviour.md").readText()
        val colours = doc.lineSequence().first { it.startsWith("- **Colours:**") }
        fun after(word: String) = Regex("${Regex.escape(word)} `#([0-9A-F]{6})`").find(colours)!!.groupValues[1]
        assertEquals(after("CONNECTING"), rgb(RadioState.CONNECTING.colour))
        assertEquals(after("READY"), rgb(RadioState.READY.colour))
        assertEquals(after("…"), rgb(RadioState.ASKING.colour))
        assertEquals(after("TALKING"), rgb(RadioState.TALKING.colour))
        assertEquals(after("LISTENING"), rgb(RadioState.LISTENING.colour))
        assertEquals(after("amber"), rgb(RadioState.WAIT.colour))
        assertEquals(after("dark text"), rgb(RadioState.WAIT.ink))
        val button = doc.lineSequence().first { it.startsWith("- **The talk button**") }
        assertTrue(button, button.contains("`#${rgb(RadioState.TALK_BUTTON)}`") && button.contains("HOLD TO TALK"))
    }

    /** "Account closed" (RFC 0008): its grey, its word, and its one line, as the doc has them. */
    @Test fun closedIsClientBehavioursClosed() {
        val doc = File("../../docs/client-behaviour.md").readText()
        val section = doc.substringAfter("## Account closed").substringBefore("\n## ")
        val grey = section.lineSequence().first { it.startsWith("- **The screen is grey**") }
        assertTrue(grey, grey.contains("`#${rgb(RadioState.CLOSED.colour)}`") && grey.contains(RadioState.CLOSED.word))
        assertTrue(section.contains("\"${AccountClosed.LINE}\""))
    }

    // Which state shows: off the Channel first, then the Floor's.

    private fun of(
        shows: OnChannel.Shows = OnChannel.Shows.CHANNEL,
        asking: Boolean = false,
        waiting: Boolean = false,
        talker: Int? = null,
        you: Int = 1,
    ) = RadioState.of(shows, asking, waiting, talker, you)

    @Test fun offTheChannel() {
        assertEquals(RadioState.CONNECTING, of(OnChannel.Shows.CONNECTING))
        assertEquals(RadioState.NOT_CONNECTED, of(OnChannel.Shows.NOT_CONNECTED, asking = true))
        assertNull("a short drop keeps the screen", of(OnChannel.Shows.KEEP, talker = 2))
        assertEquals(RadioState.CLOSED, of(OnChannel.Shows.CLOSED, asking = true))
    }

    @Test fun onTheChannel() {
        assertEquals(RadioState.READY, of())
        assertEquals(RadioState.ASKING, of(asking = true))
        assertEquals(RadioState.TALKING, of(talker = 1))
        assertEquals(RadioState.LISTENING, of(talker = 2))
        assertEquals(RadioState.WAIT, of(asking = true, waiting = true, talker = 2))
    }

    @Test fun pressingWhileSomeoneTalksAsksUntilDenied() = assertEquals(RadioState.ASKING, of(asking = true, talker = 2))

    @Test fun ourOwnTurnIsTalkingWhileTheButtonIsDown() = assertEquals(RadioState.TALKING, of(asking = true, talker = 1))

    @Test fun onlyListeningAndWaitNameTheTalker() {
        assertTrue(RadioState.LISTENING.namesTalker)
        assertTrue(RadioState.WAIT.namesTalker)
        RadioState.entries.filter { it != RadioState.LISTENING && it != RadioState.WAIT }.forEach { assertFalse(it.name, it.namesTalker) }
    }
}
