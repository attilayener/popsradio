package nz.chrisbarlow.popsradio

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.app.AlertDialog
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.media.AudioManager
import android.media.MediaRecorder
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.provider.Settings
import android.text.SpannableStringBuilder
import android.text.Spanned
import android.text.TextUtils
import android.text.style.ForegroundColorSpan
import android.text.style.RelativeSizeSpan
import android.text.style.StyleSpan
import android.util.Log
import android.util.TypedValue
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.WindowInsets
import android.view.WindowManager
import android.widget.Button
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import java.time.LocalDate
import java.util.concurrent.Executors

/**
 * The phone's radio screen (#429): the same Radio as the R1, on the shared Overline code in
 * src/main, laid out for a touch screen in portrait from 320 dp wide, with large text.
 *
 * - **Pairing:** with no Channels it shows the pairing screen ([PairingScreen]), and once an
 *   Admin adds it in the Portal it joins the first Channel on its Channel list, by reference.
 * - **Channels:** a swipe left or right moves along the Channel list ([Swipe]); a tap on the
 *   Channel name shows the whole list to pick from.
 * - **Talking:** a big HOLD TO TALK button, with every state's word and colour ([RadioState]),
 *   the Members' names and the Radio sounds. The microphone is asked for at the first press.
 * - **Transcripts:** newest first, the paused line where the newest sits, and the Private chip.
 *
 * It's on the Channel while it's in front. Staying on with the screen off is the next ticket.
 *
 * A debug build can be pointed at another Channel service, such as `wrangler dev`, and can send
 * a test tone in place of the microphone (CI's emulator has none). Both are remembered:
 *   adb shell am start -n nz.chrisbarlow.popsradio/.MainActivity --es service ws://10.0.2.2:8787
 *   adb shell am start -n nz.chrisbarlow.popsradio/.MainActivity --es mic tone   # or voice
 */
class MainActivity : Activity(), ChannelClient.Events {
    private val onChannel = OnChannel()
    /** Why it last went off the Channel, for under CONNECTING. */
    private var dropNote: String? = null
    /** What the screen shows now, or null before the first state is drawn. */
    private var shown: RadioState? = null

    private lateinit var frame: FrameLayout
    private lateinit var root: LinearLayout
    private lateinit var channelName: TextView // "#kitchen ▾": tap for the Channel list
    private lateinit var whoIsOn: TextView // "2 on: Nana, Pop (you)"
    private lateinit var modeChip: TextView
    private lateinit var modeLine: TextView // "Bob turned Private on", for 5 s
    private lateinit var word: TextView
    private lateinit var talkerLine: TextView // the Talker's name, in LISTENING and WAIT
    private lateinit var note: TextView
    private lateinit var transcriptScroll: ScrollView
    private lateinit var transcriptRows: LinearLayout
    private lateinit var talk: Button
    private lateinit var pairing: PairingScreen
    private lateinit var pairingScroll: ScrollView

    private var client: ChannelClient? = null
    private lateinit var cues: CuePlayer
    private lateinit var keys: RadioKeys
    private lateinit var link: RadioLink
    private val net = Executors.newSingleThreadExecutor()
    private val ticker = Handler(Looper.getMainLooper())
    /** The Channel service: the built-in one, or a debug build's `--es service`. */
    private var serviceUrl = BuildConfig.SERVICE_URL
    /** "tone" in a debug build: the test tone in place of the microphone. */
    private var testTone = false
    /** The microphone of the Channel joined last, to mute while a cue plays; null for the test tone. */
    private var mic: MicSource? = null

    private var channels: List<Channel> = emptyList()
    private var ref: String? = null
    private val channel get() = ChannelPlan.nameOf(channels, ref) ?: ""
    /** Goes up whenever the screen stops or the service changes, so an answer from before is dropped. */
    private var gen = 0
    private val listBackoff = ChannelPlan.Backoff()

    private var you = 0
    private val whosOn = WhosOn()
    /** The last name each sender id had on this Channel, kept after they leave, for a late Transcript. */
    private val known = mutableMapOf<Int, String>()
    private var talker: Int?
        get() = whosOn.talker
        set(v) { whosOn.talker = v }
    private var buttonDown = false
    private var waiting = false // denied, with the button still down

    private val transcripts = TranscriptList()
    private var drawnOn: LocalDate? = null
    private var chipShows: Boolean? = null
    private var pausedShows: String? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        volumeControlStream = AudioManager.STREAM_MUSIC // the volume keys set what Turns play at
        keys = RadioKeys(this)
        applyExtras(intent)
        buildUi()
        cues = CuePlayer()
    }

    override fun onDestroy() {
        offChannel()
        net.shutdownNow()
        cues.release()
        super.onDestroy()
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        val before = testTone
        if (applyExtras(intent)) {
            offChannel()
            channels = emptyList(); ref = null // another service's Channels
            refresh()
            fetchList("the Channel service changed")
        } else if (testTone != before && client?.live == true) ref?.let { join(it) }
    }

    override fun onStart() {
        super.onStart()
        // The Channel list says where to be, or that it's the pairing screen (RFC 0004: fetched at start).
        fetchList("starting")
        ticker.post(tick)
    }

    override fun onStop() {
        ticker.removeCallbacks(tick)
        offChannel() // on the Channel only while in front, until the next ticket
        super.onStop()
    }

    /** Reads a debug build's extras and remembers them. Says whether the Channel service changed. */
    private fun applyExtras(i: Intent): Boolean {
        val prefs = getSharedPreferences("radio", MODE_PRIVATE)
        if (BuildConfig.DEBUG) {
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
        return changed
    }

    private fun offChannel() {
        gen++ // drops any answer still on its way, and stops the pairing screen asking
        ticker.removeCallbacks(pollTick); ticker.removeCallbacks(listTick)
        client?.stop()
        client = null
        onChannel.restarted(); whosOn.clear(); you = 0
        buttonDown = false; waiting = false
    }

    /** Joins the Channel [to], by its reference, leaving the one it was on. */
    private fun join(to: String) {
        // Moved while the button is down (the Channel list changed): that press ends with the old Channel.
        if (buttonDown) { buttonDown = false; onChannel.released() }
        client?.stop()
        ref = to
        hidePairing()
        Log.i(TAG, "Joining #$channel ($to) of ${channels.joinToString { "#${it.name}" }}")
        // The last Channel's words and names don't belong on this one (#116).
        if (transcripts.channel(to)) known.clear()
        showTranscripts()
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
        client = ChannelClient(link, BuildConfig.TEST_TOKEN, to, channel, this, source, SinkFanOut(PlaybackSink(), heardTurns))
            .also { it.start() }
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
                ticker.post { if (asked == gen) { ticker.removeCallbacks(listTick); ticker.postDelayed(listTick, listBackoff.next()) } }
                return@execute
            }
            ticker.post { if (asked == gen) then(answer) }
        }
    }

    private fun fetchList(why: String) {
        Log.i(TAG, "Fetching the Channel list: $why")
        ticker.removeCallbacks(listTick)
        ask({ link.channels() }) { got -> onList(got) }
    }

    private val listTick = Runnable { fetchList("checking again") }

    private fun onList(got: RadioLink.Listed) {
        when (got) {
            is RadioLink.Listed.Got -> {
                listBackoff.reset()
                if (got.changed) Log.i(TAG, "Channel list for ${got.radio}: ${got.list.joinToString { "#${it.name}" }}")
                channels = got.list
                val to = ChannelPlan.whereNext(got.list, ref)!!
                // Still on its Channel: leave the connection alone, and show a new name if it has one.
                val c = client
                if (to == ref && c?.live == true) { c.label = channel; refresh() } else join(to)
                ticker.postDelayed(listTick, ChannelPlan.LIST_EVERY_MS)
            }
            RadioLink.Listed.Pairing, RadioLink.Listed.Removed -> showPairing()
            is RadioLink.Listed.Busy -> ticker.postDelayed(listTick, got.ms)
            is RadioLink.Listed.Closed -> accountClosed(got.ms)
            is RadioLink.Listed.Problem -> {
                Log.w(TAG, "Channel list: ${got.why}")
                if (client?.live != true) { dropNote = got.why; refresh() }
                ticker.postDelayed(listTick, listBackoff.next())
            }
        }
    }

    /** Off the Channel, onto the pairing screen, asking every 5 s whether an Admin has added this Radio. */
    private fun showPairing() {
        if (client != null) Log.i(TAG, "No Channels: the pairing screen")
        client?.stop(); client = null
        ticker.removeCallbacks(listTick)
        channels = emptyList(); ref = null
        if (pairingScroll.visibility != View.VISIBLE) { pairing.waiting(); pairingScroll.visibility = View.VISIBLE }
        frame.setBackgroundColor(PAIRING_COLOUR)
        poll()
    }

    private fun hidePairing() {
        ticker.removeCallbacks(pollTick)
        pairingScroll.visibility = View.GONE
    }

    private val pollTick = Runnable { poll() }

    private fun poll() {
        ticker.removeCallbacks(pollTick)
        ask({ link.pair() }) { got ->
            if (pairingScroll.visibility != View.VISIBLE) return@ask
            when (got) {
                is RadioLink.Pair.Waiting -> if (pairing.show(got)) Log.i(TAG, "Pairing code ${got.code}")
                is RadioLink.Pair.Paired -> { Log.i(TAG, "Added as ${got.name}"); fetchList("added in the Portal") }
                is RadioLink.Pair.Problem -> { Log.w(TAG, "Pairing: ${got.why}"); pairing.problem(got.why) }
                else -> Unit
            }
            if (got !is RadioLink.Pair.Paired) ticker.postDelayed(pollTick, ChannelPlan.pollAfter(got))
        }
    }

    // The screen.

    private fun dp(v: Int) = TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v.toFloat(), resources.displayMetrics).toInt()
    private fun sp(v: Int) = TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_SP, v.toFloat(), resources.displayMetrics).toInt()

    @SuppressLint("ClickableViewAccessibility")
    private fun buildUi() {
        val wrap = LinearLayout.LayoutParams.WRAP_CONTENT
        val full = LinearLayout.LayoutParams.MATCH_PARENT
        root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(16), dp(8), dp(16), dp(16))
        }
        channelName = TextView(this).apply {
            textSize = 22f
            typeface = Typeface.DEFAULT_BOLD
            maxLines = 1
            ellipsize = TextUtils.TruncateAt.END
            minHeight = dp(48) // a thumb-sized target
            gravity = Gravity.CENTER_VERTICAL
            setOnClickListener { pickChannel() }
        }
        // The Private chip (#124), as on the R1: one tap flips it, and it shows what the service sends back.
        modeChip = TextView(this).apply {
            textSize = 14f
            typeface = Typeface.DEFAULT_BOLD
            maxLines = 1
            gravity = Gravity.CENTER
            compoundDrawablePadding = dp(4)
            setPadding(dp(10), dp(6), dp(10), dp(6))
            minHeight = dp(48)
            // The width of the longer label, for both, so the bar doesn't jump on a flip.
            minWidth = (paint.measureText("Private: off") + sp(18) + dp(4) + 2 * dp(10) + 1).toInt()
            setOnClickListener {
                val c = client
                if (c == null || !c.connected) return@setOnClickListener
                c.setPrivate(!c.mode.private)
            }
        }
        // The Channel name and the chip side by side; with large text, the chip goes under the
        // name, so a long name still shows.
        val largeText = resources.configuration.fontScale >= 1.3f
        val top = LinearLayout(this).apply {
            if (largeText) {
                orientation = LinearLayout.VERTICAL
                addView(channelName, LinearLayout.LayoutParams(full, wrap))
                addView(modeChip, LinearLayout.LayoutParams(wrap, wrap))
            } else {
                orientation = LinearLayout.HORIZONTAL
                gravity = Gravity.CENTER_VERTICAL
                addView(channelName, LinearLayout.LayoutParams(0, wrap, 1f))
                addView(modeChip, LinearLayout.LayoutParams(wrap, wrap).apply { marginStart = dp(8) })
            }
        }
        whoIsOn = TextView(this).apply {
            textSize = 15f
            maxLines = 2
            ellipsize = TextUtils.TruncateAt.END
        }
        modeLine = TextView(this).apply {
            textSize = 16f
            maxLines = 2
            ellipsize = TextUtils.TruncateAt.END
            gravity = Gravity.CENTER
            setPadding(0, dp(4), 0, dp(4))
            visibility = View.GONE
        }
        word = TextView(this).apply {
            maxLines = 1
            typeface = Typeface.DEFAULT_BOLD
            gravity = Gravity.CENTER
            // Shrinks to fit one line: "NOT CONNECTED" on a 320 dp phone, or with large text.
            setAutoSizeTextTypeUniformWithConfiguration(24, 64, 2, TypedValue.COMPLEX_UNIT_SP)
        }
        talkerLine = TextView(this).apply {
            textSize = 28f
            maxLines = 1
            ellipsize = TextUtils.TruncateAt.END
            typeface = Typeface.DEFAULT_BOLD
            gravity = Gravity.CENTER
            visibility = View.GONE
        }
        note = TextView(this).apply {
            textSize = 15f
            maxLines = 2
            ellipsize = TextUtils.TruncateAt.END
            gravity = Gravity.CENTER
            visibility = View.GONE
        }
        transcriptRows = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        transcriptScroll = ScrollView(this).apply {
            isVerticalScrollBarEnabled = true
            isScrollbarFadingEnabled = false
            addView(transcriptRows, FrameLayout.LayoutParams(full, wrap))
            visibility = View.GONE
        }
        talk = Button(this).apply {
            text = "HOLD TO TALK"
            contentDescription = "Hold to talk"
            maxLines = 1
            typeface = Typeface.DEFAULT_BOLD
            setTextColor(RadioState.WHITE)
            setAutoSizeTextTypeUniformWithConfiguration(16, 32, 1, TypedValue.COMPLEX_UNIT_SP)
            background = GradientDrawable().apply {
                cornerRadius = dp(28).toFloat()
                setColor(RadioState.TALK_BUTTON)
            }
            stateListAnimator = null
            setOnTouchListener { _, e ->
                when (e.actionMasked) {
                    MotionEvent.ACTION_DOWN -> pressed()
                    MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> released()
                }
                true
            }
        }
        root.addView(top, LinearLayout.LayoutParams(full, wrap))
        root.addView(whoIsOn, LinearLayout.LayoutParams(full, wrap))
        root.addView(modeLine, LinearLayout.LayoutParams(full, wrap))
        root.addView(word, LinearLayout.LayoutParams(full, sp(84)).apply { topMargin = dp(8) })
        root.addView(talkerLine, LinearLayout.LayoutParams(full, wrap))
        root.addView(note, LinearLayout.LayoutParams(full, wrap))
        // The Transcripts take whatever height is left; the box holds that space when they're hidden,
        // so the talk button stays at the bottom, under the thumb.
        val transcriptBox = FrameLayout(this).apply {
            addView(transcriptScroll, FrameLayout.LayoutParams(full, full))
        }
        root.addView(transcriptBox, LinearLayout.LayoutParams(full, 0, 1f).apply { topMargin = dp(8) })
        // A big share of the height, on a small screen too.
        val buttonDp = (resources.configuration.screenHeightDp * 0.28f).toInt().coerceIn(120, 220)
        root.addView(talk, LinearLayout.LayoutParams(full, dp(buttonDp)).apply { topMargin = dp(12) })

        pairing = PairingScreen(this, qrPx = dp(220))
        pairingScroll = ScrollView(this).apply {
            isFillViewport = true
            addView(pairing, FrameLayout.LayoutParams(full, wrap))
            visibility = View.GONE
        }
        frame = FrameLayout(this).apply {
            addView(root, FrameLayout.LayoutParams(full, full))
            addView(pairingScroll, FrameLayout.LayoutParams(full, full))
        }
        // Edge to edge on every version (Android 15 makes it so anyway): the state's colour goes
        // behind the bars, and the content keeps clear of them.
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            window.setDecorFitsSystemWindows(false)
            @Suppress("DEPRECATION") // ignored from Android 15, where the bars are clear already
            window.statusBarColor = 0
            @Suppress("DEPRECATION")
            window.navigationBarColor = 0
            frame.setOnApplyWindowInsetsListener { v, insets ->
                val i = insets.getInsets(WindowInsets.Type.systemBars() or WindowInsets.Type.displayCutout())
                v.setPadding(i.left, i.top, i.right, i.bottom)
                WindowInsets.CONSUMED
            }
        }
        setContentView(frame)
        show(RadioState.CONNECTING)
    }

    // A swipe left or right changes Channel. Watched here, before the views, so it works over the
    // whole screen; a swipe that began on the talk button is never one.

    private val swipe by lazy { Swipe(minPx = dp(80).toFloat()) }
    private var downX = 0f
    private var downY = 0f
    private var mayBeSwipe = false

    override fun dispatchTouchEvent(ev: MotionEvent): Boolean {
        when (ev.actionMasked) {
            MotionEvent.ACTION_DOWN -> {
                downX = ev.rawX; downY = ev.rawY
                val r = android.graphics.Rect()
                talk.getGlobalVisibleRect(r)
                mayBeSwipe = !r.contains(ev.rawX.toInt(), ev.rawY.toInt()) && pairingScroll.visibility != View.VISIBLE
            }
            MotionEvent.ACTION_UP -> if (mayBeSwipe) {
                mayBeSwipe = false
                val step = swipe.step(ev.rawX - downX, ev.rawY - downY)
                if (step != null && !buttonDown) {
                    // The views see it end as a cancel, so a swipe across the Channel name isn't a tap.
                    val cancel = MotionEvent.obtain(ev).apply { action = MotionEvent.ACTION_CANCEL }
                    super.dispatchTouchEvent(cancel)
                    cancel.recycle()
                    changeChannel(step)
                    return true
                }
            }
        }
        return super.dispatchTouchEvent(ev)
    }

    /** Leave this Channel and join the next one on the Channel list, and say which. */
    private fun changeChannel(by: Int) {
        val from = ref ?: return
        val to = ChannelPlan.wheel(channels, from, by)
        if (to == from) return
        Log.i(TAG, "Swipe: #$channel -> #${ChannelPlan.nameOf(channels, to)}")
        cues.play(CuePlayer.Cue.TICK)
        join(to)
        dropNote = "Channel #$channel"
        refresh()
    }

    /** The whole Channel list, the one it's on ticked, to pick from. */
    private fun pickChannel() {
        if (channels.isEmpty() || buttonDown) return
        val names = channels.map { (if (it.ref == ref) "✓ " else "    ") + "#${it.name}" }.toTypedArray()
        AlertDialog.Builder(this)
            .setTitle("Channels")
            .setItems(names) { _, i ->
                val to = channels[i].ref
                if (to == ref) return@setItems
                Log.i(TAG, "Picked: #$channel -> #${channels[i].name}")
                join(to)
                dropNote = "Channel #$channel"
                refresh()
            }
            .show()
    }

    // The talk button.

    private fun pressed() {
        if (buttonDown) return
        if (!testTone && checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            askForMicrophone()
            return
        }
        buttonDown = true
        // A press off the Channel: the low double buzz, and NOT CONNECTED while it's held (#114).
        if (onChannel.pressed()) {
            cues.play(CuePlayer.Cue.BUZZ)
            refresh()
            return
        }
        val c = client ?: return
        c.talkDown()
        refresh()
    }

    private fun released() {
        if (!buttonDown) return
        buttonDown = false
        waiting = false
        onChannel.released()
        client?.talkUp()
        refresh()
    }

    /**
     * The microphone, asked for at the first press, with why. Once Android won't ask again
     * (refused twice), the only way is the app's settings, so the button there opens them.
     */
    private fun askForMicrophone() {
        val prefs = getSharedPreferences("radio", MODE_PRIVATE)
        val settingsOnly = prefs.getBoolean(ASKED_MIC, false) && !shouldShowRequestPermissionRationale(Manifest.permission.RECORD_AUDIO)
        AlertDialog.Builder(this)
            .setTitle("Talking needs the microphone")
            .setMessage("So the others on the Channel can hear you. Pop's Radio listens only while you hold the button." +
                if (settingsOnly) "\n\nTurn on the microphone for Pop's Radio in its settings." else "")
            .setPositiveButton(if (settingsOnly) "Open settings" else "Continue") { _, _ ->
                if (settingsOnly) {
                    startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", packageName, null)))
                } else {
                    prefs.edit().putBoolean(ASKED_MIC, true).apply()
                    requestPermissions(arrayOf(Manifest.permission.RECORD_AUDIO), MIC_REQUEST)
                }
            }
            .setNegativeButton("Not now", null)
            .show()
    }

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
        if (requestCode != MIC_REQUEST) return
        val granted = grantResults.firstOrNull() == PackageManager.PERMISSION_GRANTED
        Log.i(TAG, "Microphone ${if (granted) "allowed" else "refused"}")
        dropNote = null
        setNote(if (granted) "Hold the button to talk" else "Talking needs the microphone")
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
        ticker.removeCallbacks(graceOver)
        onChannel.graceLeft(SystemClock.elapsedRealtime())?.let { ticker.postDelayed(graceOver, it) }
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
        if (buttonDown) waiting = true // WAIT stays up until the button comes up or the Turn ends
        refresh()
    }

    override fun onTalking(who: Int) {
        talker = who
        refresh()
    }

    override fun onEnd(who: Int, reason: String) {
        waiting = false
        if (talker == who) talker = null
        refresh()
        setNote(if (who == you) "Your turn ended ($reason)" else "${known[who] ?: "Turn"} ended ($reason)")
    }

    override fun onTranscript(t: Transcript) {
        Log.i(TAG, "Transcript of ${t.who}'s Turn ${t.spurt}: ${t.line(known)}")
        transcripts.add(t)
        showTranscripts()
        transcriptScroll.post { transcriptScroll.smoothScrollTo(0, 0) } // the newest, in view
    }

    override fun onTranscripts(list: List<Transcript>) {
        Log.i(TAG, "Transcripts on join: ${list.size}")
        transcripts.replace(list)
        showTranscripts()
        transcriptScroll.post { transcriptScroll.scrollTo(0, 0) }
    }

    override fun onPrivate(f: ChannelMode.Flip) {
        if (buttonDown) mic?.muteFor(CHIME_MUTE_MS)
        cues.play(if (f.on) CuePlayer.Cue.PRIVATE else CuePlayer.Cue.TRANSCRIBE)
        showMode()
        ticker.removeCallbacks(endBanner)
        ticker.postDelayed(endBanner, ChannelMode.BANNER_MS)
    }

    private val endBanner = Runnable { showMode() }

    override fun onPaused() = showTranscripts()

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

    override fun onAccountClosed(retryMs: Long, why: String) = accountClosed(retryMs)

    /**
     * The Account is closed (RFC 0008): CLOSED, keeping the list and the Channel, and the list
     * again after [retryMs]. The R1's line, its press check and its gate on every fetch are a
     * follow-up here.
     */
    private fun accountClosed(retryMs: Long) {
        Log.i(TAG, "The Account is closed: checking again in ${retryMs / 1_000} s")
        client?.stop(); client = null
        onChannel.accountClosed(); whosOn.clear(); you = 0; waiting = false
        ticker.removeCallbacks(listTick)
        ticker.postDelayed(listTick, retryMs)
        refresh()
    }

    /** Counts each heard Turn's Frames for the log. Sink calls come on the network thread. */
    private val heardTurns = object : FrameSink {
        private val heard = HeardTurns()
        override fun frame(header: FrameHeader, audio: ByteArray) = heard.frame(header)
        override fun ended(who: Int) { heard.ended(who)?.let { Log.i(TAG, it) } }
        override fun stop() = heard.stop()
    }

    // Drawing.

    private fun refresh() {
        val s = RadioState.of(onChannel.shows(SystemClock.elapsedRealtime()), buttonDown, waiting, talker, you) ?: return
        show(s)
    }

    private fun show(state: RadioState) {
        val changed = state != shown
        if (changed) Log.i(TAG, "Screen: ${state.word}")
        val inkChanged = shown?.ink != state.ink
        shown = state
        word.text = state.word
        if (pairingScroll.visibility != View.VISIBLE) frame.setBackgroundColor(state.colour)
        root.setBackgroundColor(state.colour)
        val who = if (state.namesTalker) talker?.let { known[it] ?: "Someone" } else null
        talkerLine.text = who ?: ""
        talkerLine.visibility = if (who != null) View.VISIBLE else View.GONE
        channelName.text = if (channel.isEmpty()) "" else "#$channel ▾"
        channelName.contentDescription = if (channel.isEmpty()) null else "Channel $channel. Tap for your Channels"
        val names = whosOn.lines()
        whoIsOn.text = if (names.isEmpty()) "" else "${names.size} on: ${names.joinToString(", ")}"
        // Why it's off the Channel stays up while it is; any other note goes with the state.
        when {
            state == RadioState.CONNECTING -> setNote(dropNote)
            state == RadioState.NOT_CONNECTED -> setNote("Press again once connected")
            changed -> setNote(null)
        }
        // A Turn keeps the screen on, as the R1 stays bright while busy.
        if (state in BUSY) window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        else window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        if (inkChanged) inkText()
        showMode()
    }

    /** A line under the state, such as "Nana ended (released)", until the state changes. */
    private fun setNote(text: String?) {
        note.text = text ?: ""
        note.visibility = if (text != null) View.VISIBLE else View.GONE
    }

    private fun ink() = shown?.ink ?: RadioState.WHITE
    private fun ink(alpha: Int) = (ink() and 0x00FFFFFF) or (alpha shl 24)

    private fun inkText() {
        word.setTextColor(ink())
        talkerLine.setTextColor(ink())
        modeLine.setTextColor(ink())
        channelName.setTextColor(ink())
        whoIsOn.setTextColor(ink(0xDD))
        note.setTextColor(ink(0xDD))
        chipShows = null; showMode()
        showTranscripts()
    }

    private fun showMode() {
        val c = client
        val private = c?.mode?.private ?: false
        modeChip.alpha = if (c?.connected == true) 1f else 0.5f
        if (chipShows != private) drawChip(private)
        val banner = c?.mode?.banner(SystemClock.elapsedRealtime())
        modeLine.text = banner ?: ""
        modeLine.visibility = if (banner != null) View.VISIBLE else View.GONE
    }

    private fun drawChip(private: Boolean) {
        chipShows = private
        val ink = if (private) RadioState.WHITE else ink(0xDD)
        modeChip.text = if (private) "Private: on" else "Private: off"
        modeChip.contentDescription = if (private) "Private is on: tap to transcribe" else "Private is off: tap for Private"
        modeChip.setTextColor(ink)
        val icon = getDrawable(if (private) R.drawable.ic_mode_locked else R.drawable.ic_mode_open)!!.mutate().apply {
            setTint(ink)
            setBounds(0, 0, sp(18), sp(18))
        }
        modeChip.setCompoundDrawables(icon, null, null, null)
        modeChip.background = GradientDrawable().apply {
            cornerRadius = dp(16).toFloat()
            if (private) setColor(RadioState.PRIVATE_CHIP) else setStroke(dp(1), ink)
        }
    }

    private fun pausedLine() = client?.let { it.paused.line(it.serviceNow()) }

    /** The list again, the paused line where the newest sits: at most 21 short rows. */
    private fun showTranscripts() {
        transcriptRows.removeAllViews()
        drawnOn = LocalDate.now()
        pausedShows = pausedLine()
        pausedShows?.let { transcriptRows.addView(pausedRow(it)) }
        transcripts.items.forEachIndexed { i, t -> transcriptRows.addView(transcriptRow(t, newest = i == 0)) }
        transcriptScroll.visibility = if (transcripts.items.isEmpty() && pausedShows == null) View.GONE else View.VISIBLE
    }

    private fun pausedRow(line: String) = TextView(this).apply {
        text = line
        textSize = 16f
        setTypeface(typeface, Typeface.ITALIC)
        setTextColor(ink(0xCC))
        setPadding(0, dp(4), dp(8), 0)
    }

    /** One Transcript as "7:51 **Pop:** Dinner's at six", the time small and faint; the newest larger and brighter. */
    private fun transcriptRow(t: Transcript, newest: Boolean) = TextView(this).apply {
        text = SpannableStringBuilder().apply {
            t.at?.let { at ->
                append(SaidAt.label(at, System.currentTimeMillis()))
                setSpan(RelativeSizeSpan(0.8f), 0, length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
                setSpan(ForegroundColorSpan(ink(0xAA)), 0, length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
                append("  ")
            }
            val from = length
            append(t.line(known))
            setSpan(StyleSpan(Typeface.BOLD), from, from + t.name(known).length + 1, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        }
        textSize = if (newest) 20f else 16f
        setTextColor(if (newest) ink() else ink(0xCC))
        setPadding(0, if (newest) dp(4) else dp(10), dp(8), 0)
    }

    private val tick = object : Runnable {
        override fun run() {
            showMode()
            // Past midnight ("Yesterday 7:51"), or the paused line came or went (#371).
            if (drawnOn != LocalDate.now() || pausedLine() != pausedShows) showTranscripts()
            ticker.postDelayed(this, 1_000)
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
        /** Overline's `model`, shown to the Admin (#427). */
        const val MODEL = "Android"
        /** Opus: a phone is often on mobile data (#55's codec 1). */
        const val SEND_CODEC = FrameHeader.CODEC_OPUS
        const val CHIRP_MUTE_MS = 360L // the 100 ms chirp, the speaker's latency, and a margin (as the R1's)
        const val CHIME_MUTE_MS = 600L
        const val MIC_REQUEST = 1
        const val ASKED_MIC = "asked_mic"
        val PAIRING_COLOUR = 0xFF222222.toInt()
        /** The states that keep the screen on. */
        val BUSY = setOf(RadioState.ASKING, RadioState.TALKING, RadioState.LISTENING, RadioState.WAIT)
        const val TAG = "PopsRadio"
    }
}
