package nz.chrisbarlow.popsradio

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** docs/protocol.md, "Subprotocol": what the R1 offers, and how it checks the answers. */
class SubprotocolTest {
    @Test fun offersOverlineV1() = assertEquals("overline.v1", Subprotocol.OFFER)

    @Test fun theServiceSelectingV1AgreesVersion1() =
        assertEquals(Subprotocol.Answer.Agreed(1, "overline.v1"), Subprotocol.check("overline.v1"))

    @Test fun anAnswerWeDidNotOfferFailsTheConnection() =
        assertTrue(Subprotocol.check("overline.v2") is Subprotocol.Answer.Fail)

    @Test fun aNonOverlineAnswerFailsTheConnection() =
        assertTrue(Subprotocol.check("chat") is Subprotocol.Answer.Fail)

    @Test fun anEmptyAnswerFailsTheConnection() =
        assertTrue(Subprotocol.check("") is Subprotocol.Answer.Fail)

    /** RFC 6455 4.1 only fails an answer the client didn't offer; with none, joined's v says. */
    @Test fun noAnswerIsNotAFailure() =
        assertEquals(Subprotocol.Answer.Agreed(1, null), Subprotocol.check(null))

    @Test fun joinedMatchingTheSelectedVersionIsFine() =
        assertNull(Subprotocol.checkJoined(Subprotocol.check("overline.v1"), 1))

    @Test fun joinedWithAnotherVersionIsAProtocolError() =
        assertEquals("joined v 2, but the subprotocol agreed 1", Subprotocol.checkJoined(Subprotocol.check("overline.v1"), 2))

    @Test fun joinedWithNoVIsAProtocolError() =
        assertNotNull(Subprotocol.checkJoined(Subprotocol.check("overline.v1"), null))

    /** No subprotocol came back: joined's v must be a version we offered. */
    @Test fun withNoAnswerJoinedV1IsFine() =
        assertNull(Subprotocol.checkJoined(Subprotocol.check(null), 1))

    @Test fun withNoAnswerJoinedV2IsAProtocolError() =
        assertNotNull(Subprotocol.checkJoined(Subprotocol.check(null), 2))

    @Test fun closesWith1002() = assertEquals(1002, Subprotocol.PROTOCOL_ERROR)
}
