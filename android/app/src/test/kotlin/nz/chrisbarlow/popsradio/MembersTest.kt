package nz.chrisbarlow.popsradio

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** Reading the Members off the service's `joined` and `member` messages (#384, docs/protocol.md "joined"). */
class MembersTest {
    private fun joined(s: String) = Members.joined(JSONObject(s))

    @Test fun theMembersAreRead() = assertEquals(
        mapOf(1 to "Alice", 3 to "Bob"),
        joined("""{"t":"joined","v":1,"you":3,"members":[{"id":1,"name":"Alice"},{"id":3,"name":"Bob"}],"talking":null}"""),
    )

    @Test fun malformedEntriesAreSkippedNotThrown() = assertEquals(
        mapOf(3 to "Bob"),
        joined("""{"t":"joined","v":1,"you":3,"members":[
            "Alice", 7, null, [1],
            {"name":"No id"}, {"id":2}, {"id":"4","name":"Id a string"}, {"id":5,"name":6}, {"id":1.5,"name":"Half"},
            {"id":3,"name":"Bob"}]}"""),
    )

    @Test fun noMembersOrMembersNotAListIsNobody() {
        assertEquals(emptyMap<Int, String>(), joined("""{"t":"joined","v":1,"you":3}"""))
        assertEquals(emptyMap<Int, String>(), joined("""{"t":"joined","v":1,"you":3,"members":{"id":1,"name":"Alice"}}"""))
    }

    private fun member(s: String) = Members.member(JSONObject(s))

    @Test fun aMemberComingOrGoingIsRead() {
        assertEquals(Members.Change(3, "Bob", true), member("""{"t":"member","id":3,"name":"Bob","present":true}"""))
        assertEquals(Members.Change(3, "Bob", false), member("""{"t":"member","id":3,"name":"Bob","present":false}"""))
    }

    @Test fun aMalformedMemberIsIgnored() {
        assertNull(member("""{"t":"member","name":"Bob","present":true}"""))
        assertNull(member("""{"t":"member","id":"3","name":"Bob","present":true}"""))
        assertNull(member("""{"t":"member","id":3,"present":true}"""))
        assertNull(member("""{"t":"member","id":3,"name":"Bob"}"""))
        assertNull(member("""{"t":"member","id":3,"name":"Bob","present":"yes"}"""))
    }

    private fun who(s: String) = Members.who(JSONObject(s))

    @Test fun whoIsTheSenderId() {
        assertEquals(1, who("""{"t":"talking","who":1}"""))
        assertEquals(2, who("""{"t":"end","who":2,"reason":"end"}"""))
    }

    @Test fun noIntegerWhoIsNobody() {
        assertNull(who("""{"t":"talking"}"""))
        assertNull(who("""{"t":"denied","who":"1"}"""))
        assertNull(who("""{"t":"end","who":null,"reason":"end"}"""))
        assertNull(who("""{"t":"talking","who":1.5}"""))
    }

    @Test fun joinedTalkingIsAnIdOrNobody() {
        assertEquals(1, Members.talking(JSONObject("""{"t":"joined","talking":1}""")))
        assertNull(Members.talking(JSONObject("""{"t":"joined","talking":null}""")))
        assertNull(Members.talking(JSONObject("""{"t":"joined","talking":"Alice"}""")))
    }
}
