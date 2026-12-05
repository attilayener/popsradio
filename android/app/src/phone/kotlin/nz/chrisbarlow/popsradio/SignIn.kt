package nz.chrisbarlow.popsradio

import org.json.JSONObject

/**
 * The phone signed in for a Person (#435, RFC 0006), as talk.html is (#324,
 * talk/talk-sign-in.js): what each sign-in answer means, which screen each Channel list
 * answer shows, and the words, as docs/client-behaviour.md "Signing in" has them. The
 * requests are [RadioLink.signIn] and [RadioLink.signOut]; the token comes from
 * [ManagedOAuth]. Plain Kotlin, for the JVM tests.
 */
object SignIn {
    /** Beneath the Pairing code: the second way in. */
    const val OR_SIGN_IN = "Or sign in, if an Admin has added you"
    /** Sign out asks once. */
    const val SIGN_OUT_ASK = "This Radio will leave all your Channels"
    const val DIDNT_GO_THROUGH = "The sign-in didn't go through. Try again."
    /** The longest Retry-After a sign-in waits out by itself. */
    const val SHORT_WAIT_MS = 5_000L
    /** How long a token is held for another try, such as a choose: the service takes none issued longer ago. */
    const val HOLD_MS = 10 * 60_000L
    /** How often a signed-in Radio with no Channels looks again, as talk.html does. */
    const val EMPTY_EVERY_MS = 15_000L

    /** The refusals a person can act on, in the site's voice (talk/talk-sign-in.js). */
    private val REFUSALS = mapOf(
        "Not in an Account" to "Ask an Admin to add you, then sign in again",
        "Already paired" to "This Radio is already set up. Ask an Admin to link it to you",
        "Name taken" to "Another Radio has that name. Choose another",
        "Bad name" to "Choose a name of 1 to 32 characters",
        "Account closed" to AccountClosed.LINE,
        "No such Account" to "That Account isn't one of yours now. Sign in again",
    )

    fun refusal(error: String) = REFUSALS[error] ?: "Can't sign in: $error"

    /** Who the Radio follows, and in which Account: kept in the app's storage while signed in. */
    data class SignedInAs(val person: String, val account: RadioLink.Account) {
        fun toJson(): String = JSONObject().put("person", person).put("id", account.id).put("account", account.name).toString()

        companion object {
            fun fromJson(s: String?): SignedInAs? = s?.let {
                runCatching { JSONObject(it).run { SignedInAs(getString("person"), RadioLink.Account(getString("id"), getString("account"))) } }.getOrNull()
            }
        }
    }

    /** Shown while signed in, in the Radio's settings: who, and in which Account. */
    fun signedInLine(s: SignedInAs) = "Signed in as ${s.person}, in ${s.account.name}"

    /** Shown while signed in with no Channels, in place of a Pairing code. */
    fun emptyLine(s: SignedInAs) = "Signed in as ${s.person}. Ask an Admin to give you Channels"

    /** What the phone does after one go at signing in. */
    sealed interface Next {
        data class SignedIn(val radio: String, val person: String, val account: RadioLink.Account) : Next
        /** The Person's Accounts, to choose one. */
        data class Choose(val accounts: List<RadioLink.Account>) : Next
        /** Say so, and offer Sign in again. [error]: the refusal's words on the wire, if it was one. */
        data class Problem(val words: String, val error: String? = null) : Next
    }

    /**
     * One go at signing in with a token already in hand, [tryIt] sending it for an Account
     * (null: none named). A short 429 (the service takes one sign-in per key every 2 s, which a
     * quick choose meets) is waited out with [sleep] and tried once more. An Account they
     * aren't in any more signs in again without it, as the protocol says. The provider's
     * refusal is a problem, never a loop: the phone has only just got its token.
     */
    fun step(tryIt: (account: String?) -> RadioLink.SignIn, account: String?, sleep: (Long) -> Unit): Next {
        var got = tryIt(account)
        if (got is RadioLink.SignIn.Busy && got.ms <= SHORT_WAIT_MS) {
            sleep(got.ms)
            got = tryIt(account)
        }
        if (got is RadioLink.SignIn.Refused && got.error == "No such Account" && account != null) got = tryIt(null)
        return when (got) {
            is RadioLink.SignIn.SignedIn -> Next.SignedIn(got.radio, got.person, got.account)
            is RadioLink.SignIn.Choose -> Next.Choose(got.accounts)
            RadioLink.SignIn.Provider -> Next.Problem(DIDNT_GO_THROUGH)
            is RadioLink.SignIn.Refused -> Next.Problem(refusal(got.error), got.error)
            is RadioLink.SignIn.Busy -> Next.Problem("Too many tries just now. Try again in ${(got.ms + 999) / 1_000} seconds.")
            is RadioLink.SignIn.Problem -> Next.Problem("Can't sign in: ${got.why}")
        }
    }

    /** Which screen a Channel list answer shows. */
    sealed interface Screen {
        /** Its Channels, with who is signed in ([line]; null for a Radio paired by code). */
        data class Channels(val line: String?) : Screen
        /** Signed in with no Channels: ask an Admin, and no Pairing code. */
        data class Empty(val line: String) : Screen
        /** The pairing screen with the sign-in beneath. [forget]: it isn't signed in any more. */
        data class Pairing(val forget: Boolean) : Screen
    }

    /** The screen for [got], for a Radio signed in as [signedIn], or null for one that isn't. Null: nothing to act on. */
    fun screenFor(got: RadioLink.Listed, signedIn: SignedInAs?): Screen? = when (got) {
        is RadioLink.Listed.Got -> Screen.Channels(signedIn?.let(::signedInLine))
        is RadioLink.Listed.Empty -> if (signedIn != null) Screen.Empty(emptyLine(signedIn)) else Screen.Pairing(forget = false)
        RadioLink.Listed.Pairing, RadioLink.Listed.Removed -> Screen.Pairing(forget = signedIn != null)
        is RadioLink.Listed.Busy, is RadioLink.Listed.Closed, is RadioLink.Listed.Problem -> null
    }

    /**
     * A token held for another try (a choose, or another name), in memory only, and for
     * [HOLD_MS] at most. [server] and [clientId] revoke it; null for a debug build's test token.
     */
    class Held(private val token: String, val server: ManagedOAuth.Server?, val clientId: String?, private val at: Long) {
        fun token(now: Long): String? = token.takeIf { now - at in 0..HOLD_MS }
        /** For revoking it, however old. */
        fun spent() = token
    }
}
