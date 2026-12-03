package nz.chrisbarlow.popsradio

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** The "who's on" panel (#126): the Members on the Channel now, this R1 marked, the Talker marked. */
class WhosOnTest {
    private val w = WhosOn().apply { joined(you = 3, members = mapOf(1 to "Pop", 3 to "R1 A", 2 to "Chris"), talking = null) }

    @Test fun listsEveryMemberInJoinOrderWithYouMarked() =
        assertEquals(listOf("Pop", "Chris", "R1 A (you)"), w.lines())

    @Test fun countsTheMembers() = assertEquals(3, w.count)

    @Test fun marksTheTalker() {
        w.talker = 1
        assertEquals(listOf("Pop · talking", "Chris", "R1 A (you)"), w.lines())
    }

    @Test fun marksYouTalking() {
        w.talker = 3
        assertEquals(listOf("Pop", "Chris", "R1 A (you) · talking"), w.lines())
    }

    @Test fun aTalkerFromJoinedIsMarked() {
        w.joined(you = 3, members = mapOf(1 to "Pop", 3 to "R1 A"), talking = 1)
        assertEquals(listOf("Pop · talking", "R1 A (you)"), w.lines())
    }

    @Test fun updatesLiveAsMembersComeAndGo() {
        w.member(id = 4, name = "Tone", present = true)
        assertEquals(listOf("Pop", "Chris", "R1 A (you)", "Tone"), w.lines())
        w.member(id = 2, name = "Chris", present = false)
        assertEquals(listOf("Pop", "R1 A (you)", "Tone"), w.lines())
        assertEquals(3, w.count)
    }

    @Test fun clearedWhenOffTheChannel() {
        w.talker = 1
        w.clear()
        assertEquals(emptyList<String>(), w.lines())
        assertEquals(0, w.count)
        assertEquals(null, w.talker)
    }

    @Test fun opensAndClosesAfterFiveSeconds() {
        assertFalse(w.isOpen(now = 0))
        w.open(now = 1_000)
        assertTrue(w.isOpen(now = 5_999))
        assertFalse(w.isOpen(now = 6_000))
    }

    @Test fun closesOnATap() {
        w.open(now = 0)
        w.close()
        assertFalse(w.isOpen(now = 1))
    }
}
