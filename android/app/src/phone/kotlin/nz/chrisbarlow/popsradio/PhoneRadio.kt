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
    }

    private var screen: Screen? = null
    /** Who else wants to know when [shown] or the names change: the [RadioService]'s notification. */
    private val watchers = mutableSetOf<() -> Unit>()

    private val keys = RadioKeys(app)
    private lateinit var link: RadioLink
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
    /** Showing the pairing screen, asking every 5 s whether an Admin has added this Radio. */
    var pairing = false
        private set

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
        }
        testTone = BuildConfig.DEBUG && prefs.getString("mic", null) == "tone"
        val service = (if (BuildConfig.DEBUG) prefs.getString("service", null) else null) ?: BuildConfig.SERVICE_URL
        val changed = !::link.isInitialized || service != serviceUrl
        if (changed) {
            serviceUrl = service
            link = RadioLink(serviceUrl, keys, OkHttpLink(), model = MODEL)
            Log.i(TAG, "Channel service: $serviceUrl${if (testTone) ", sending a test tone" else ""}")
        }
        if (i == null) return changed
        if (changed) {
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

    /** Off the Channel, and the service stopped, because the person chose to leave. */
    fun leave() {
        Log.i(TAG, "Leaving #$channel")
        offChannel()
        RadioService.clearClosed(app) // a closed Account's notification goes too
        screen?.left()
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
            RadioLink.Listed.Pairing, RadioLink.Listed.Removed, is RadioLink.Listed.Empty -> showPairing()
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
        channels = emptyList(); ref = null
        RadioService.clearClosed(app) // after erasure: a closed Account's notification goes
        // With the screen away, nobody is there to pair it: off, until the screen comes back
        // and fetches the Channel list. So a pairing never joins a Channel in the background.
        if (screen == null) { offChannel(); refresh(); return }
        client?.stop(); client = null
        RadioService.stop(app) // nothing to stay on
        main.removeCallbacks(listTick)
        letGo()
        refresh() // and the audio focus goes
        if (!pairing) { pairing = true; screen?.pairing(true) }
        poll()
    }

    private fun hidePairing() {
        main.removeCallbacks(pollTick)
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
            ChannelPlan.Refused.PAIRING -> showPairing()
            ChannelPlan.Refused.NEW_KEY -> ask({ link.removed() }) { showPairing() }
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
