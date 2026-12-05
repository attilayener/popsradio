package nz.chrisbarlow.popsradio

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/**
 * The phone's sign-in states (#435), as talk.html has them (#324, talk/talk-sign-in.test.mjs),
 * with docs/client-behaviour.md "Signing in" and "The Channel list" words.
 */
class SignInTest {
    private val barlows = RadioLink.Account("a7c4", "The Barlows")
    private val club = RadioLink.Account("5d02", "Harbour Running Club")
    private val pat = SignIn.SignedInAs("pat@example.com", barlows)

    /** The service, played: each try gets the next answer, and what it asked with is kept. */
    private class Tries(vararg answers: RadioLink.SignIn) {
        val queue = ArrayDeque(answers.toList())
        val accounts = mutableListOf<String?>()
        val slept = mutableListOf<Long>()
        fun step(account: String? = null) = SignIn.step({ a -> accounts += a; queue.removeFirst() }, account) { slept += it }
    }

    @Test fun signedInGivesWhoAndWhere() =
        assertEquals(SignIn.Next.SignedIn("Pat's phone", "pat@example.com", barlows), Tries(RadioLink.SignIn.SignedIn("Pat's phone", "pat@example.com", barlows)).step())

    @Test fun severalAccountsAreToChooseFrom() =
        assertEquals(SignIn.Next.Choose(listOf(barlows, club)), Tries(RadioLink.SignIn.Choose(listOf(barlows, club))).step())

    @Test fun theChosenAccountIsSent() {
        val t = Tries(RadioLink.SignIn.SignedIn("R", "p", club))
        t.step(account = "5d02")
        assertEquals(listOf<String?>("5d02"), t.accounts)
    }

    @Test fun anAccountTheyArentInAnyMoreSignsInAgainWithoutIt() {
        val t = Tries(RadioLink.SignIn.Refused("No such Account"), RadioLink.SignIn.Choose(listOf(barlows)))
        assertEquals(SignIn.Next.Choose(listOf(barlows)), t.step(account = "gone"))
        assertEquals(listOf("gone", null), t.accounts)
    }

    @Test fun aShortWaitIsWaitedOutAndTriedOnceMore() {
        val t = Tries(RadioLink.SignIn.Busy(2_000), RadioLink.SignIn.SignedIn("R", "p", barlows))
        assertEquals(SignIn.Next.SignedIn("R", "p", barlows), t.step())
        assertEquals(listOf(2_000L), t.slept)
    }

    @Test fun aLongWaitIsSaid() {
        val t = Tries(RadioLink.SignIn.Busy(30_000))
        assertEquals(SignIn.Next.Problem("Too many tries just now. Try again in 30 seconds."), t.step())
        assertEquals(emptyList<Long>(), t.slept)
    }

    @Test fun theProvidersRefusalIsAProblemNeverALoop() =
        assertEquals(SignIn.Next.Problem("The sign-in didn't go through. Try again."), Tries(RadioLink.SignIn.Provider).step())

    @Test fun everyRefusalHasTheSitesWords() {
        for ((error, words) in mapOf(
            "Not in an Account" to "Ask an Admin to add you, then sign in again",
            "Already paired" to "This Radio is already set up. Ask an Admin to link it to you",
            "Name taken" to "Another Radio has that name. Choose another",
            "Bad name" to "Choose a name of 1 to 32 characters",
            "Account closed" to "This Account isn't open just now. Ask its Owner.",
        )) assertEquals(SignIn.Next.Problem(words, error), Tries(RadioLink.SignIn.Refused(error)).step())
    }

    @Test fun theClosedWordsAreTheClosedLines() = assertEquals(AccountClosed.LINE, SignIn.refusal("Account closed"))

    @Test fun anythingElseSaysWhy() =
        assertEquals(SignIn.Next.Problem("Can't sign in: can't reach the Channel service (timeout)"), Tries(RadioLink.SignIn.Problem("can't reach the Channel service (timeout)")).step())

    @Test fun theLinesWhileSignedIn() {
        assertEquals("Signed in as pat@example.com, in The Barlows", SignIn.signedInLine(pat))
        assertEquals("Signed in as pat@example.com. Ask an Admin to give you Channels", SignIn.emptyLine(pat))
    }

    @Test fun whoIsSignedInIsKeptAsJson() {
        assertEquals(pat, SignIn.SignedInAs.fromJson(pat.toJson()))
        assertNull(SignIn.SignedInAs.fromJson(null))
        assertNull(SignIn.SignedInAs.fromJson("{}"))
    }

    // Which screen each Channel list answer shows (docs/client-behaviour.md "The Channel list").

    private val list = RadioLink.Listed.Got("Pat's phone", listOf(Channel("aaa", "kitchen")), changed = true)

    @Test fun channelsShowWhoIsSignedIn() {
        assertEquals(SignIn.Screen.Channels("Signed in as pat@example.com, in The Barlows"), SignIn.screenFor(list, pat))
        assertEquals(SignIn.Screen.Channels(null), SignIn.screenFor(list, null))
    }

    @Test fun signedInWithNoChannelsAsksForThemAndNeverShowsACode() =
        assertEquals(SignIn.Screen.Empty("Signed in as pat@example.com. Ask an Admin to give you Channels"), SignIn.screenFor(RadioLink.Listed.Empty("Pat's phone"), pat))

    @Test fun pairedByCodeWithNoChannelsIsThePairingScreen() =
        assertEquals(SignIn.Screen.Pairing(forget = false), SignIn.screenFor(RadioLink.Listed.Empty("R1 A"), null))

    @Test fun notPairedIsThePairingScreen() {
        assertEquals(SignIn.Screen.Pairing(forget = false), SignIn.screenFor(RadioLink.Listed.Pairing, null))
        // Signed in, but the service doesn't know the key: not signed in any more.
        assertEquals(SignIn.Screen.Pairing(forget = true), SignIn.screenFor(RadioLink.Listed.Pairing, pat))
    }

    @Test fun removedForgetsTheSignInAndNeverSignsInAgainByItself() =
        assertEquals(SignIn.Screen.Pairing(forget = true), SignIn.screenFor(RadioLink.Listed.Removed, pat))

    @Test fun nothingToActOnWhileBusyClosedOrAProblem() {
        assertNull(SignIn.screenFor(RadioLink.Listed.Busy(1_000), pat))
        assertNull(SignIn.screenFor(RadioLink.Listed.Closed(60_000), pat))
        assertNull(SignIn.screenFor(RadioLink.Listed.Problem("x"), pat))
    }

    // How long a token is held for another try (a choose, or another name).

    @Test fun aTokenIsHeldTenMinutesAtMost() {
        val h = SignIn.Held("oauth:t", ManagedOAuth.Server("r", "a", "t", null, null), "c", at = 0)
        assertEquals("oauth:t", h.token(now = 10 * 60_000L))
        assertNull(h.token(now = 10 * 60_000L + 1))
    }
}
