package nz.chrisbarlow.popsradio

import android.Manifest
import android.annotation.SuppressLint
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.media.MediaRecorder
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.util.Log
import java.util.concurrent.Executors

/**
 * The phone's Radio without its screen (#429, #430): the Channel list, pairing, the Channel
 * connection, the Floor and the Radio sounds. There's one for the app's process, so it outlives
 * the radio screen: while it's on a Channel, [RadioService] keeps the process going with the
 * screen off or the app in the background, and the screen ([MainActivity]) comes and goes,
 * drawing what's here.
 *
 * It's on a Channel from the screen's first start until the person leaves (the notification's
 * Leave, or Leave in the Channel list), or there's nothing to be on (the pairing screen). Off a
 * Channel, it runs only while the screen is in front, as before.
 *
 * Every call is on the main thread.
 */
@SuppressLint("StaticFieldLeak") // the application's Context, which lives as long as the process
class PhoneRadio private constructor(private val app: Context) : ChannelClient.Events {
    /** The radio screen, while it's started. */
    interface Screen {
        /** The state, names, Channel and chip: [shown] and the rest changed. */
        fun draw()
        /** The pairing screen comes ([on]) or goes. */
        fun pairing(on: Boolean)
        /** The pairing screen's latest answer. Says whether its code is new, for the log. */
        fun pairingAnswer(got: RadioLink.Pair): Boolean
        /** The Transcripts changed: redraw them, with the newest in view ([smooth]ly, or at once). */
        fun transcripts(smooth: Boolean?)
        /** A line under the state, until the state changes. */
        fun note(text: String?)
        /** Private or Transcribe was turned on: the banner. */
        fun modeFlipped()
        /** The person left the Channel: the screen goes too. */
        fun left()
        /** The sign-in beneath the Pairing code, or the signed-in Radio's "no Channels" line, changed (#435). */
        fun signIn()
        /** Opens the provider's sign-in at [url] in a Custom Tab. False if there's no browser to open it in. */
        fun openBrowser(url: String): Boolean
    }

    /** What the sign-in beneath the Pairing code shows (#435). */
    sealed interface SignInShows {
        /** The Sign in button, with why the last try failed, if it did. */
        data class Idle(val problem: String?) : SignInShows
        /** Waiting for the service or the provider. */
        data object Working : SignInShows
        /** The Person's Accounts, to choose one. */
        data class Choose(val accounts: List<RadioLink.Account>) : SignInShows
    }

    private var screen: Screen? = null
    /** Who else wants to know when [shown] or the names change: the [RadioService]'s notification. */
    private val watchers = mutableSetOf<() -> Unit>()

    private val keys = RadioKeys(app)
    private lateinit var link: RadioLink
    /** Follows no redirects: a provider's redirect to its login page is an answer to see (#435). */
    private val http = OkHttpLink(followRedirects = false)
    private val oauth = ManagedOAuth(http)
    private val prefs = app.getSharedPreferences("radio", Context.MODE_PRIVATE)
    private val net = Executors.newSingleThreadExecutor()
    private val main = Handler(Looper.getMainLooper())
    val cues = CuePlayer()
    private val focus = Focus()

    /** The Channel service: the built-in one, or a debug build's `--es service`. */
    private var serviceUrl = BuildConfig.SERVICE_URL
    /** "tone" in a debug build: the test tone in place of the microphone. */
    var testTone = false
        private set
    /** The microphone of the Channel joined last, to mute while a cue plays; null for the test tone. */
    private var mic: MicSource? = null

    var client: ChannelClient? = null
        private set
    var channels: List<Channel> = emptyList()
        private set
    var ref: String? = null
        private set
    val channel get() = ChannelPlan.nameOf(channels, ref) ?: ""
    /** Goes up whenever it goes off the Channel or the service changes, so an answer from before is dropped. */
    private var gen = 0
    private val listBackoff = ChannelPlan.Backoff()
    /** Whether the Account is closed, and when it may check again (RFC 0008, #465). */
    private val closed = WhileClosed()
    val isClosed get() = closed.isClosed
    /**
     * Showing the pairing screen: asking every 5 s whether an Admin has added this Radio, or,
     * signed in with no Channels, its [emptyLine] in place of the code.
     */
    var pairing = false
        private set

    // Signed in for a Person (#435, RFC 0006).

    /** The sign-in URL: the built-in one, or a debug build's `--es signin`. */
    private var signInUrl = BuildConfig.SIGN_IN_URL
    /** Who this Radio follows, while signed in. Kept in the app's storage, never the token. */
    var signedIn: SignIn.SignedInAs? = SignIn.SignedInAs.fromJson(prefs.getString(SIGNED_IN, null))
        private set(v) {
            field = v
            prefs.edit().apply { if (v == null) remove(SIGNED_IN) else putString(SIGNED_IN, v.toJson()) }.apply()
        }
    /** Signed in with no Channels: "Signed in as …. Ask an Admin to give you Channels", in place of the code. */
    var emptyLine: String? = null
        private set
    var signInShows: SignInShows = SignInShows.Idle(null)
        private set
    /** The provider's token, held in memory for another try (a choose, or another name), never stored. */
    private var held: SignIn.Held? = null
    /** The name asked for with the token held. */
    private var heldName: String? = null

    private val onChannel = OnChannel()
    /** Why it last went off the Channel, for under CONNECTING. */
    var dropNote: String? = null
    var you = 0
        private set
    val whosOn = WhosOn()
    /** The last name each sender id had on this Channel, kept after they leave, for a late Transcript. */
    val known = mutableMapOf<Int, String>()
    private var talker: Int?
        get() = whosOn.talker
        set(v) { whosOn.talker = v }
    /** The talk button is down: held on the screen, or pressed once on the notification or a headset. */
    var buttonDown = false
        private set
    private var waiting = false // denied, with the button still down
    /** The notification's and the headset's press-to-talk, press-again-to-end. */
    private val toggle = TalkToggle()
    val transcripts = TranscriptList()

    /** What the screen shows now, or null before the first state is worked out. */
    var shown: RadioState? = null
        private set

    /** The Talker's name, for LISTENING and WAIT. */
    val talkerName get() = talker?.let { known[it] ?: "Someone" }

    /** The steady line where the newest Transcript sits: the Account closed, else Transcripts paused, else none. */
    fun steadyLine(): String? = closed.line(client?.let { it.paused.line(it.serviceNow()) })

    /** What the [RadioService]'s notification says now. */
    fun notification() = RadioNotification.of(channel, shown, talkerName, whosOn.lines().size)

    init { applyExtras(null) }

    // The screen and the service.

    /** The radio screen started: draw everything, and fetch the Channel list (RFC 0004: at start). */
    fun attach(s: Screen) {
        screen = s
        s.pairing(pairing)
        s.signIn()
        s.transcripts(smooth = null)
        s.draw()
        fetchList("starting")
    }

    /** The radio screen stopped. Off a Channel, so is the Radio; on one, [RadioService] keeps it going. */
    fun detach(s: Screen) {
        if (screen !== s) return
        screen = null
        if (client == null || !RadioService.running) offChannel()
    }

    fun watch(w: () -> Unit) { watchers += w }
    fun unwatch(w: () -> Unit) { watchers -= w }

    /** Reads a debug build's extras and remembers them. Says whether the Channel service changed. */
    fun applyExtras(i: Intent?): Boolean {
        val prefs = app.getSharedPreferences("radio", Context.MODE_PRIVATE)
        val before = testTone
        if (BuildConfig.DEBUG && i != null) {
            i.getStringExtra("service")?.let {
                if (it == "default") prefs.edit().remove("service").apply() else prefs.edit().putString("service", it.trimEnd('/')).apply()
            }
            i.getStringExtra("mic")?.let { prefs.edit().putString("mic", it).apply() }
            i.getStringExtra("signin")?.let {
                if (it == "default") prefs.edit().remove("signin").apply() else prefs.edit().putString("signin", it).apply()
            }
        }
        testTone = BuildConfig.DEBUG && prefs.getString("mic", null) == "tone"
        signInUrl = (if (BuildConfig.DEBUG) prefs.getString("signin", null) else null) ?: BuildConfig.SIGN_IN_URL
        val service = (if (BuildConfig.DEBUG) prefs.getString("service", null) else null) ?: BuildConfig.SERVICE_URL
        val changed = !::link.isInitialized || service != serviceUrl
        if (changed) {
            serviceUrl = service
            link = RadioLink(serviceUrl, keys, http, model = MODEL)
            Log.i(TAG, "Channel service: $serviceUrl${if (testTone) ", sending a test tone" else ""}")
        }
        if (i == null) return changed
        if (changed) {
            if (signedIn != null) Log.i(TAG, "Another Channel service: not signed in there")
            signedIn = null
            closed.forget() // another service's Accounts
            offChannel()
            RadioService.clearClosed(app)
            channels = emptyList(); ref = null // another service's Channels
            refresh()
            fetchList("the Channel service changed")
        } else if (testTone != before && client?.live == true) ref?.let { join(it) }
        return changed
    }

    /** Whether a press can talk: the microphone is allowed, or it's the test tone. */
    fun mayTalk() = testTone || app.checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED

    /**
     * Off the Channel, and the service stopped, because the person chose to leave. The screen
     * goes too, unless [screenStays]: signing out, which shows the pairing screen next.
     */
    fun leave(screenStays: Boolean = false) {
        Log.i(TAG, "Leaving #$channel")
        offChannel()
        RadioService.clearClosed(app) // a closed Account's notification goes too
        if (!screenStays) screen?.left()
    }

    // Signing in (#435, RFC 0006, docs/client-behaviour.md "Signing in"): Access's Managed
    // OAuth in a Custom Tab (ManagedOAuth), then POST /radio/sign-in with its token as
    // `Authorization: Bearer`. The token is held in memory only, for a choose or another name,
    // then revoked. Nothing here runs by itself: a person taps Sign in each time.

    /** The Sign in button, with the name asked for (blank: the service chooses one). */
    fun signIn(name: String?) {
        if (signInShows == SignInShows.Working) return
        heldName = name?.trim()?.ifEmpty { null }
        held?.token(System.currentTimeMillis())?.let { send(it, null); return }
        dropHeld()
        showSignIn(SignInShows.Working)
        val url = signInUrl
        val name = heldName // read here: the work below is on the network thread
        Log.i(TAG, "Sign in: to the provider for $url")
        net.execute {
            val went = runCatching {
                val s = oauth.discover(url)
                val p = ManagedOAuth.Pending(s, clientFor(s), Pkce.verifier(), Pkce.state(), name, System.currentTimeMillis())
                p to oauth.authorizeUrl(s, p.clientId, Pkce.challenge(p.verifier), p.state)
            }
            main.post {
                went.onSuccess { (p, authorize) ->
                    prefs.edit().putString(PENDING, p.toJson()).apply()
                    val opened = screen?.openBrowser(authorize) == true
                    showSignIn(SignInShows.Idle(if (opened) null else "No browser to sign in with"))
                }.onFailure {
                    Log.w(TAG, "Sign in: ${it.message}")
                    showSignIn(SignInShows.Idle("Can't sign in: ${it.message}"))
                }
            }
        }
    }

    /** The app's client at the authorization server: registered once, then kept. Not a secret. Network thread. */
    private fun clientFor(s: ManagedOAuth.Server): String {
        val key = "$CLIENT_ID ${s.register}"
        prefs.getString(key, null)?.let { return it }
        return oauth.register(s).also { prefs.edit().putString(key, it).apply(); Log.i(TAG, "Sign in: registered the app") }
    }

    /** The Custom Tab came back to [uri]. Anything but this sign-in's callback is ignored. */
    fun oauthCallback(uri: String) {
        val p = ManagedOAuth.Pending.fromJson(prefs.getString(PENDING, null))?.takeIf { it.fresh(System.currentTimeMillis()) }
        val back = ManagedOAuth.callback(uri, p?.state) ?: return
        // Not this sign-in's state: ignored, so a stray link can't cancel the sign-in waiting.
        if (back == ManagedOAuth.Callback.Refused("state")) { Log.w(TAG, "Sign in: a callback that isn't this sign-in's, ignored"); return }
        prefs.edit().remove(PENDING).apply() // used once
        when (back) {
            is ManagedOAuth.Callback.Refused -> {
                Log.w(TAG, "Sign in: the provider came back without a code (${back.error})")
                showSignIn(SignInShows.Idle(SignIn.DIDNT_GO_THROUGH))
            }
            is ManagedOAuth.Callback.Code -> {
                p!! // a code counts only with this sign-in's state
                showSignIn(SignInShows.Working)
                net.execute {
                    val got = runCatching { oauth.exchange(p.server, p.clientId, back.code, p.verifier) }
                    main.post {
                        got.onSuccess { token ->
                            Log.i(TAG, "Sign in: the provider gave a token")
                            held = SignIn.Held(token, p.server, p.clientId, System.currentTimeMillis())
                            heldName = p.name
                            send(token, null)
                        }.onFailure {
                            Log.w(TAG, "Sign in: ${it.message}")
                            showSignIn(SignInShows.Idle("Can't sign in: ${it.message}"))
                        }
                    }
                }
            }
        }
    }

    /** One of the Person's Accounts, chosen from a `choose`. */
    fun choose(account: RadioLink.Account) {
        val token = held?.token(System.currentTimeMillis())
        if (token == null) { dropHeld(); showSignIn(SignInShows.Idle(SignIn.DIDNT_GO_THROUGH)); return }
        Log.i(TAG, "Sign in: chose ${account.name}")
        send(token, account.id)
    }

    /** The choose was put away without choosing. */
    fun dontChoose() {
        dropHeld()
        showSignIn(SignInShows.Idle(null))
    }

    /** `POST /radio/sign-in` with [token], for [account] (null: none named). */
    private fun send(token: String, account: String?) {
        showSignIn(SignInShows.Working)
        val l = link
        val url = signInUrl
        val name = heldName
        net.execute {
            val next = SignIn.step({ a -> l.signIn(url, token, a, name) }, account) { Thread.sleep(it) }
            main.post { signInAnswer(next) }
        }
    }

    private fun signInAnswer(next: SignIn.Next) {
        when (next) {
            is SignIn.Next.SignedIn -> {
                signedIn = SignIn.SignedInAs(next.person, next.account)
                Log.i(TAG, "Signed in as ${next.person}, in ${next.account.name}, as ${next.radio}")
                dropHeld() // the Radio proves itself with its key from now on
                showSignIn(SignInShows.Idle(null))
                // Its Channels are the Person's now: the pairing screen stops asking.
                gen++
                main.removeCallbacks(pollTick)
                fetchList("signed in")
            }
            is SignIn.Next.Choose -> {
                Log.i(TAG, "Sign in: choose from ${next.accounts.size} Accounts")
                showSignIn(SignInShows.Choose(next.accounts))
            }
            is SignIn.Next.Problem -> {
                Log.w(TAG, "Sign in: ${next.words}")
                // Another name can try again with the same token; anything else starts afresh.
                if (next.error != "Name taken" && next.error != "Bad name") dropHeld()
                showSignIn(SignInShows.Idle(next.words))
            }
        }
    }

    private fun showSignIn(s: SignInShows) {
        signInShows = s
        screen?.signIn()
    }

    /** Lets go of the provider's token, and revokes it. */
    private fun dropHeld() {
        val h = held ?: return
        held = null
        net.execute { runCatching { oauth.revoke(h.server, h.clientId, h.spent()) }.onFailure { Log.w(TAG, "Sign in: couldn't revoke the token: ${it.message}") } }
    }

    /** No longer signed in: removed, signed out, or the service doesn't know the key. */
    private fun forgetSignIn(why: String) {
        if (signedIn == null) return
        Log.i(TAG, "Not signed in any more: $why")
        signedIn = null
    }

    /**
     * Sign out (RFC 0006 "Signing Out"): off every Channel, as Leave is, then the key is given
     * up and a new one made, and the pairing screen shows its new code.
     */
    fun signOut() {
        if (signedIn == null) return
        Log.i(TAG, "Signing out")
        leave(screenStays = true)
        // The Person's words go with them.
        transcripts.replace(emptyList()); known.clear()
        screen?.transcripts(smooth = null)
        val l = link
        ask({ l.signOut() }) { got ->
            when (got) {
                RadioLink.SignOut.SignedOut -> {
                    forgetSignIn("signed out")
                    Log.i(TAG, "Signed out: a new Radio key")
                    showPairing()
                }
                is RadioLink.SignOut.Problem -> {
                    Log.w(TAG, "Couldn't sign out: ${got.why}")
                    screen?.note("Couldn't sign out: ${got.why}")
                    fetchList("signing out failed")
                }
            }
        }
    }

    private fun offChannel() {
        gen++ // drops any answer still on its way, and stops the pairing screen asking
        main.removeCallbacks(pollTick); main.removeCallbacks(listTick); main.removeCallbacks(turnLimit)
        client?.stop()
        client = null
        onChannel.restarted(); whosOn.clear(); you = 0
        if (closed.isClosed) onChannel.accountClosed() // still CLOSED when the screen comes back
        letGo()
        RadioService.stop(app)
        focus.want(false)
    }

    /** The talk button is up, however it was down, with nothing left of the press. */
    private fun letGo() {
        buttonDown = false; waiting = false
        toggle.ended()
        main.removeCallbacks(turnLimit)
    }

    /** Joins the Channel [to], by its reference, leaving the one it was on. */
    private fun join(to: String) {
        // Moved while the button is down (the Channel list changed): that press ends with the old Channel.
        if (buttonDown) { letGo(); onChannel.released() }
        client?.stop()
        ref = to
        hidePairing()
        Log.i(TAG, "Joining #$channel ($to) of ${channels.joinToString { "#${it.name}" }}")
        // The last Channel's words and names don't belong on this one (#116).
        if (transcripts.channel(to)) known.clear()
        screen?.transcripts(smooth = null)
        whosOn.clear(); you = 0; waiting = false
        onChannel.restarted(); dropNote = null
        scheduleGraceOver()
        val source: FrameSource = if (testTone) {
            mic = null
            ToneSource { SEND_CODEC }
        } else {
            val m = MicSource(MediaRecorder.AudioSource.VOICE_COMMUNICATION, "VOICE_COMMUNICATION", { SEND_CODEC })
            mic = m
            OpenAtPress(m)
        }
        // TEMPORARY(hack day): the shared test token, baked in from secrets.properties.
        client = ChannelClient(link, BuildConfig.TEST_TOKEN, to, channel, this, source, SinkFanOut(focus.gate(PlaybackSink()), heardTurns))
            .also { it.start() }
        RadioService.start(app) // on a Channel: stay on it with the screen off (#430)
        refresh()
    }

    // The Channel list and the pairing screen (#208, RFC 0003 and 0004), as on the R1. The requests
    // run one at a time on [net]; their answers come back on the main thread, unless [gen] moved on.

    private fun <T> ask(work: () -> T, then: (T) -> Unit) {
        val asked = gen
        net.execute {
            val answer = try {
                work()
            } catch (e: Exception) {
                Log.w(TAG, "Couldn't ask the Channel service: ${e.message}")
                main.post { if (asked == gen) { main.removeCallbacks(listTick); main.postDelayed(listTick, closed.afterProblem(listBackoff.next())) } }
                return@execute
            }
            main.post { if (asked == gen) then(answer) }
        }
    }

    private fun fetchList(why: String) {
        main.removeCallbacks(listTick)
        // While the Account is closed, never sooner than Retry-After, whatever asks (RFC 0008, #465).
        val wait = closed.fetchWait(SystemClock.elapsedRealtime())
        if (wait > 0) {
            Log.i(TAG, "Not fetching the Channel list yet ($why): the Account is closed, so in ${wait / 1_000} s")
            main.postDelayed(listTick, wait)
            return
        }
        Log.i(TAG, "Fetching the Channel list: $why")
        ask({ link.channels() }) { got -> onList(got) }
    }

    private val listTick = Runnable { fetchList("checking again") }

    private fun onList(got: RadioLink.Listed) {
        val wasClosed = closed.isClosed
        val closedFor = closed.listed(SystemClock.elapsedRealtime(), got)
        // Signed in, but removed or unknown to the service now: never signed in again by itself (#435).
        val shows = SignIn.screenFor(got, signedIn)
        if (shows is SignIn.Screen.Pairing && shows.forget) forgetSignIn(if (got == RadioLink.Listed.Removed) "removed" else "the service doesn't know this Radio")
        // Open again (RFC 0008): back to its Channel quietly, as after any reconnect, and the line goes.
        if (wasClosed && !closed.isClosed) { Log.i(TAG, "The Account is open again"); screen?.transcripts(smooth = null) }
        when (got) {
            is RadioLink.Listed.Got -> {
                listBackoff.reset()
                if (got.changed) Log.i(TAG, "Channel list for ${got.radio}: ${got.list.joinToString { "#${it.name}" }}")
                channels = got.list
                val to = ChannelPlan.whereNext(got.list, ref)!!
                // Still on its Channel: leave the connection alone, and show a new name if it has one.
                val c = client
                if (to == ref && c?.live == true) { c.label = channel; refresh() } else join(to)
                main.postDelayed(listTick, ChannelPlan.LIST_EVERY_MS)
            }
            RadioLink.Listed.Pairing, RadioLink.Listed.Removed -> showPairing()
            // Signed in with none: ask an Admin, never a Pairing code. Paired by code: the pairing screen.
            is RadioLink.Listed.Empty -> if (shows is SignIn.Screen.Empty) showEmpty(shows.line) else showPairing()
            is RadioLink.Listed.Busy -> main.postDelayed(listTick, got.ms)
            is RadioLink.Listed.Closed -> accountClosed(closedFor ?: got.ms, "the Channel list answered 423")
            is RadioLink.Listed.Problem -> {
                Log.w(TAG, "Channel list: ${got.why}")
                if (client?.live != true) { dropNote = got.why; refresh() }
                // Still closed as far as it knows: no sooner than a closed Account's wait (RFC 0008).
                main.postDelayed(listTick, closed.afterProblem(listBackoff.next()))
            }
        }
    }

    /** Off the Channel, onto the pairing screen, asking every 5 s whether an Admin has added this Radio. */
    private fun showPairing() {
        if (client != null) Log.i(TAG, "No Channels: the pairing screen")
        if (!offToPairing(null)) return
        poll()
    }

    /**
     * Off the Channel and onto the pairing screen, with [empty] in place of the code, or the
     * code for null. False with the screen away: nobody is there to pair it, so it's off until
     * the screen comes back and fetches the Channel list, and never joins in the background.
     */
    private fun offToPairing(empty: String?): Boolean {
        channels = emptyList(); ref = null
        RadioService.clearClosed(app) // after erasure: a closed Account's notification goes
        if (screen == null) { offChannel(); refresh(); return false }
        client?.stop(); client = null
        RadioService.stop(app) // nothing to stay on
        main.removeCallbacks(pollTick); main.removeCallbacks(listTick)
        letGo()
        refresh() // and the audio focus goes
        if (!pairing) { pairing = true; screen?.pairing(true) }
        if (emptyLine != empty) { emptyLine = empty; screen?.signIn() }
        return true
    }

    /**
     * Signed in with no Channels (#435, docs/client-behaviour.md "The Channel list"): off the
     * Channel, onto the pairing screen with [line] in place of the code, looking again every
     * 15 s while the screen is there. It never asks for a Pairing code.
     */
    private fun showEmpty(line: String) {
        if (emptyLine == null) Log.i(TAG, "No Channels yet: $line")
        if (!offToPairing(line)) return
        main.postDelayed(listTick, SignIn.EMPTY_EVERY_MS)
    }

    private fun hidePairing() {
        main.removeCallbacks(pollTick)
        if (emptyLine != null) { emptyLine = null; screen?.signIn() }
        if (pairing) { pairing = false; screen?.pairing(false) }
    }

    private val pollTick = Runnable { poll() }

    private fun poll() {
        main.removeCallbacks(pollTick)
        ask({ link.pair() }) { got ->
            if (!pairing) return@ask
            when (got) {
                is RadioLink.Pair.Waiting -> if (screen?.pairingAnswer(got) == true) Log.i(TAG, "Pairing code ${got.code}")
                is RadioLink.Pair.Paired -> { Log.i(TAG, "Added as ${got.name}"); fetchList("added in the Portal") }
                is RadioLink.Pair.Problem -> { Log.w(TAG, "Pairing: ${got.why}"); screen?.pairingAnswer(got) }
                else -> Unit
            }
            if (got !is RadioLink.Pair.Paired) main.postDelayed(pollTick, ChannelPlan.pollAfter(got))
        }
    }

    // Changing Channel.

    /** Leave this Channel and join the one [by] along the Channel list. Says whether it moved. */
    fun changeChannel(by: Int, how: String): Boolean {
        val from = ref ?: return false
        // Every Channel is closed with the Account, and a join would ask before Retry-After.
        if (buttonDown || closed.isClosed) return false
        val to = ChannelPlan.wheel(channels, from, by)
        if (to == from) return false
        Log.i(TAG, "$how: #$channel -> #${ChannelPlan.nameOf(channels, to)}")
        cues.play(CuePlayer.Cue.TICK)
        moveTo(to)
        return true
    }

    /** Leave this Channel and join [to], picked from the Channel list. */
    fun pick(to: String) {
        if (to == ref || buttonDown || closed.isClosed) return
        Log.i(TAG, "Picked: #$channel -> #${ChannelPlan.nameOf(channels, to)}")
        moveTo(to)
    }

    private fun moveTo(to: String) {
        join(to)
        dropNote = "Channel #$channel"
        refresh()
    }

    // The talk button: held on the screen ([pressed], [released]), or pressed once on the
    // notification or a headset, and again to end ([toggle]).

    fun pressed() {
        if (buttonDown) return
        buttonDown = true
        // A press off the Channel: the low double buzz, and NOT CONNECTED while it's held (#114).
        if (onChannel.pressed()) {
            cues.play(CuePlayer.Cue.BUZZ)
            // Closed (RFC 0008): a press checks again too, at most once a minute, for someone just told it's open.
            if (closed.pressChecks(SystemClock.elapsedRealtime())) fetchList("the talk button, while the Account is closed")
            refresh()
            return
        }
        val c = client ?: return
        c.talkDown()
        refresh()
    }

    fun released() {
        if (!buttonDown) return
        letGo()
        onChannel.released()
        client?.talkUp()
        refresh()
    }

    /** A press of the notification's Talk or a headset's button ([how], for the log). */
    fun toggle(how: String) {
        if (client == null) return
        // Held on the screen: a press elsewhere ends it, as a second press would.
        if (buttonDown && !toggle.down) { Log.i(TAG, "$how: end"); released(); return }
        if (!toggle.down) {
            // Nothing to hold NOT CONNECTED up with, so a press off the Channel only buzzes.
            val noMic = !mayTalk()
            if (client?.connected != true || noMic) {
                Log.w(TAG, "$how: ${if (noMic) "talking needs the microphone" else "not on the Channel"}")
                if (noMic) screen?.note("Talking needs the microphone")
                cues.play(CuePlayer.Cue.BUZZ)
                return
            }
        }
        val now = SystemClock.elapsedRealtime()
        when (toggle.press(now)) {
            TalkToggle.Do.DOWN -> {
                Log.i(TAG, "$how: talk")
                pressed()
                toggle.left(now)?.let { main.postDelayed(turnLimit, it) }
            }
            TalkToggle.Do.UP -> { Log.i(TAG, "$how: end"); released() }
        }
    }

    /** A headset's stop: ends a Turn started by a press, and does nothing otherwise. */
    fun endToggle(how: String) {
        if (toggle.down) { Log.i(TAG, "$how: end"); released() }
    }

    /** A Turn from a press, left talking: it ends at 60 s, as the service would end it. */
    private val turnLimit = Runnable {
        if (toggle.tick(SystemClock.elapsedRealtime()) == TalkToggle.Do.UP) {
            Log.i(TAG, "The Turn reached 60 s: end")
            released()
        }
    }

    // ChannelClient.Events, all on the main thread.

    override fun onConnecting() = refresh()

    override fun onDisconnected(why: String) {
        you = 0; whosOn.clear(); waiting = false
        onChannel.dropped(SystemClock.elapsedRealtime())
        dropNote = why
        scheduleGraceOver()
        refresh()
    }

    private val graceOver = Runnable { refresh() }

    private fun scheduleGraceOver() {
        main.removeCallbacks(graceOver)
        onChannel.graceLeft(SystemClock.elapsedRealtime())?.let { main.postDelayed(graceOver, it) }
    }

    override fun onJoined(you: Int, members: Map<Int, String>, talking: Int?) {
        onChannel.joined(); dropNote = null
        scheduleGraceOver()
        this.you = you
        whosOn.joined(you, members, talking)
        known.putAll(members)
        Log.i(TAG, "On #$channel as ${members[you] ?: you}, with ${members.size} on")
        refresh()
    }

    override fun onMember(id: Int, name: String, present: Boolean) {
        whosOn.member(id, name, present)
        if (present) known[id] = name
        refresh()
    }

    override fun onGranted() {
        mic?.muteFor(CHIRP_MUTE_MS) // the chirp mustn't go out in the Turn
        cues.play(CuePlayer.Cue.CHIRP)
        talker = you
        refresh()
    }

    override fun onDenied(who: Int) {
        cues.play(CuePlayer.Cue.BUSY)
        talker = who
        // A press that can't be held has nothing to wait with: the busy sound says so, and it's up.
        if (toggle.ended()) released()
        else if (buttonDown) waiting = true // WAIT stays up until the button comes up or the Turn ends
        refresh()
    }

    override fun onTalking(who: Int) {
        talker = who
        refresh()
    }

    override fun onEnd(who: Int, reason: String) {
        waiting = false
        if (talker == who) talker = null
        // Our Turn, ended by the service (silence, or the 60 s limit): a press's Turn is over.
        if (who == you && toggle.ended()) released()
        refresh()
        screen?.note(if (who == you) "Your turn ended ($reason)" else "${known[who] ?: "Turn"} ended ($reason)")
    }

    override fun onTranscript(t: Transcript) {
        Log.i(TAG, "Transcript of ${t.who}'s Turn ${t.spurt}: ${t.line(known)}")
        transcripts.add(t)
        screen?.transcripts(smooth = true)
    }

    override fun onTranscripts(list: List<Transcript>) {
        Log.i(TAG, "Transcripts on join: ${list.size}")
        transcripts.replace(list)
        screen?.transcripts(smooth = false)
    }

    override fun onPrivate(f: ChannelMode.Flip) {
        if (buttonDown) mic?.muteFor(CHIME_MUTE_MS)
        cues.play(if (f.on) CuePlayer.Cue.PRIVATE else CuePlayer.Cue.TRANSCRIBE)
        screen?.modeFlipped()
    }

    override fun onPaused() { screen?.transcripts(smooth = null) }

    override fun onListChanged(why: String) = fetchList(why)

    override fun onRefused(r: ChannelPlan.Refused, why: String) {
        Log.w(TAG, "Refused: $why")
        when (r) {
            ChannelPlan.Refused.FETCH_LIST -> fetchList(why)
            ChannelPlan.Refused.PAIRING -> { forgetSignIn("the service doesn't know this Radio"); showPairing() }
            ChannelPlan.Refused.NEW_KEY -> ask({ link.removed() }) { forgetSignIn("removed"); showPairing() }
            ChannelPlan.Refused.RECONNECT -> Unit
            ChannelPlan.Refused.ACCOUNT_CLOSED -> Unit // comes as onAccountClosed
        }
    }

    // The Account is closed (RFC 0008): closed with `closed`, or a 423 on the join or a Transcript.
    override fun onAccountClosed(retryMs: Long, why: String) = accountClosed(retryMs, why)

    /**
     * The Account is closed (RFC 0008, docs/client-behaviour.md "Account closed", #465): off the
     * Channel, keeping the key, the Channel list and the Channel, and CLOSED with its line,
     * silently. The list is fetched again after [retryMs], and never sooner.
     *
     * Off the Channel for what may be days, so the foreground service lets go: no microphone,
     * wake lock or media session. Its notification stays behind, saying CLOSED. With the screen
     * away, it's off altogether until the screen comes back, so reopening never joins in the
     * background.
     */
    private fun accountClosed(retryMs: Long, why: String) {
        val wait = closed.closed(SystemClock.elapsedRealtime(), retryMs)
        Log.i(TAG, "The Account is closed ($why): checking again in ${wait / 1_000} s")
        client?.stop(); client = null
        onChannel.accountClosed(); whosOn.clear(); you = 0; dropNote = null
        letGo()
        main.removeCallbacks(listTick); main.removeCallbacks(graceOver)
        refresh() // CLOSED: the service sees it and lets go, leaving its notification saying so
        screen?.transcripts(smooth = null) // the line
        if (screen == null) { offChannel(); return }
        RadioService.stop(app)
        main.postDelayed(listTick, wait)
    }

    /** Counts each heard Turn's Frames for the log. Sink calls come on the network thread. */
    private val heardTurns = object : FrameSink {
        private val heard = HeardTurns()
        override fun frame(header: FrameHeader, audio: ByteArray) = heard.frame(header)
        override fun ended(who: Int) { heard.ended(who)?.let { Log.i(TAG, it) } }
        override fun stop() = heard.stop()
    }

    /** Works out the state, logs a new one, and tells the screen and the notification. */
    fun refresh() {
        RadioState.of(onChannel.shows(SystemClock.elapsedRealtime()), buttonDown, waiting, talker, you)?.let {
            if (it != shown) Log.i(TAG, "Screen: ${it.word}")
            shown = it
        }
        focus.want(shown in BUSY && client != null)
        screen?.draw()
        watchers.toList().forEach { it() }
    }

    /**
     * Audio focus (#430), held while a Turn is heard or being sent, so music ducks or pauses
     * under it. While another app has taken it, such as a phone call, heard Turns aren't played.
     */
    private inner class Focus {
        private val audio = app.getSystemService(AudioManager::class.java)
        private val request = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK)
            .setAudioAttributes(
                AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_MEDIA) // as PlaybackSink plays
                    .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                    .build(),
            )
            .setOnAudioFocusChangeListener({ change ->
                // Ducking is the system's to do; a loss means another app is talking over us.
                quiet = change == AudioManager.AUDIOFOCUS_LOSS || change == AudioManager.AUDIOFOCUS_LOSS_TRANSIENT
                Log.i(TAG, "Audio focus: $change${if (quiet) ", heard Turns quiet" else ""}")
                if (change == AudioManager.AUDIOFOCUS_LOSS) held = false // asked for again at the next busy state
            }, main)
            .build()
        private var held = false
        /** Another app has the audio focus: heard Frames aren't played. Read on the network thread. */
        @Volatile private var quiet = false

        fun want(on: Boolean) {
            if (on == held) return
            held = on
            if (on) {
                val got = audio.requestAudioFocus(request)
                quiet = got == AudioManager.AUDIOFOCUS_REQUEST_FAILED
                // Refused, such as during a call: asked for again at the next state, since a
                // refused request hears nothing when the call ends.
                if (quiet) { held = false; Log.i(TAG, "Audio focus refused: heard Turns quiet") }
            } else {
                audio.abandonAudioFocusRequest(request)
                quiet = false
            }
        }

        /** [sink], but nothing reaches it while [quiet]. */
        fun gate(sink: FrameSink) = object : FrameSink by sink {
            override fun frame(header: FrameHeader, audio: ByteArray) { if (!quiet) sink.frame(header, audio) }
        }
    }

    /**
     * The microphone, opened at each press rather than while on the Channel, so a phone's
     * microphone-in-use dot shows only while the button is down. [MicSource] keeps it open
     * on the R1, where opening takes longer than `granted` does to arrive.
     */
    private class OpenAtPress(private val mic: MicSource) : FrameSource by mic {
        override fun open() = mic.prepareEncoder()
    }

    companion object {
        const val TAG = "PopsRadio"
        // The app's storage (#435): who it's signed in as, a sign-in waiting for its callback, and the OAuth client.
        const val SIGNED_IN = "signed_in"
        const val PENDING = "sign_in_pending"
        const val CLIENT_ID = "oauth_client"
        /** Overline's `model`, shown to the Admin (#427). */
        const val MODEL = "Android"
        /** Opus: a phone is often on mobile data (#55's codec 1). */
        const val SEND_CODEC = FrameHeader.CODEC_OPUS
        const val CHIRP_MUTE_MS = 360L // the 100 ms chirp, the speaker's latency, and a margin (as the R1's)
        const val CHIME_MUTE_MS = 600L
        /** The states that keep the screen on and hold the audio focus. */
        val BUSY = setOf(RadioState.ASKING, RadioState.TALKING, RadioState.LISTENING, RadioState.WAIT)

        @Volatile private var one: PhoneRadio? = null

        /** The process's Radio, made at first ask. Main thread. */
        fun get(context: Context): PhoneRadio = one ?: PhoneRadio(context.applicationContext).also { one = it }
    }
}
