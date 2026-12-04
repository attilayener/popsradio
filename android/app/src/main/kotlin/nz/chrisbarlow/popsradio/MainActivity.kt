package nz.chrisbarlow.popsradio

import android.annotation.SuppressLint
import android.app.Activity
import android.content.Intent
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.media.MediaRecorder
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.os.SystemClock
import android.provider.Settings
import android.text.SpannableStringBuilder
import android.text.Spanned
import android.text.TextUtils
import android.text.style.ForegroundColorSpan
import android.text.style.RelativeSizeSpan
import android.text.style.StyleSpan
import android.util.TypedValue
import android.view.Gravity
import android.util.Log
import android.view.KeyEvent
import android.view.MotionEvent
import android.view.View
import android.view.WindowInsets
import android.view.WindowInsetsController
import android.view.WindowManager
import android.widget.Button
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import java.time.LocalDate

/**
 * The radio screen: one big state word, an on-screen talk button, and the side button
 * (F9, from our Magisk remap), connected to the Channel service. It wires the
 * microphone and playback into the Channel client through the audio seam.
 *
 * Name, channel and microphone source can be set once over adb, and are remembered:
 *   adb shell am start -n nz.chrisbarlow.popsradio/.MainActivity --es name "R1 A" --es channel family --es mic voice
 *
 * Which codec it sends (#55, [SendCodec]) is set the same way, and takes effect from the next press:
 *   adb shell am start -n nz.chrisbarlow.popsradio/.MainActivity --es codec 1   # Opus
 *   adb shell am start -n nz.chrisbarlow.popsradio/.MainActivity --es codec 0   # raw PCM, the default
 */
class MainActivity : Activity(), ChannelClient.Events {

    // The colours decided on #112 (docs/protocol.md "What clients show and play"). White on
    // the amber is only about 3:1, so NOT CONNECTED and WAIT take dark text.
    private enum class State(val word: String, val colour: Int, val dark: Boolean = false) {
        CONNECTING("CONNECTING", Color.rgb(0x55, 0x55, 0x55)),
        NOT_CONNECTED("NOT CONNECTED", AMBER, dark = true),
        READY("READY", Color.rgb(0x4A, 0x4A, 0x4A)),
        ASKING("…", Color.rgb(0x6A, 0x6A, 0x6A)),
        TALKING("TALKING", Color.rgb(0xC6, 0x28, 0x28)),
        WAIT("WAIT", AMBER, dark = true),
        LISTENING("LISTENING", Color.rgb(0x2E, 0x7D, 0x32)),
    }

    /** Whether the R1 is on the Channel, and what the screen shows while it isn't (#114). */
    private val onChannel = OnChannel()
    /** Why the R1 last went off the Channel, for under CONNECTING. */
    private var dropNote: String? = null
    /** Dark text for the amber states, white for the rest (#112). Null until the first state is drawn. */
    private var darkInk: Boolean? = null

    private lateinit var root: LinearLayout
    private lateinit var word: TextView
    private lateinit var talkerLine: TextView // the Talker's name, in LISTENING and WAIT
    private lateinit var strip: TextView // "#family · 3 on", top left
    private lateinit var note: TextView // what just happened, when there's something to say
    private lateinit var talk: Button
    private var client: ChannelClient? = null
    private lateinit var cues: CuePlayer // the Talker's chirp, buzz and busy tone (#46)

    private var name = ""
    private var channel = ""
    private var mic = DEFAULT_MIC
    private var you = 0
    /** The Members on the Channel now, and the Talker, for the strip and the who's-on panel (#126). */
    private val whosOn = WhosOn(PANEL_MS)
    private lateinit var panel: TextView // who's on, over the middle of the screen when the strip is tapped
    /** A touch that began on a dimmed screen only brightens it (#111). */
    private val wakeTouch = WakeTouch()
    /** The last name each sender id had on this Channel, kept after they leave, for a late Transcript. */
    private val known = mutableMapOf<Int, String>()
    private var talker: Int?
        get() = whosOn.talker
        set(v) { whosOn.talker = v }
    private var buttonDown = false
    private var waiting = false // denied, with the button still down
    private var lastReason = ""

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        // The screen sleeps after the normal timeout (#97). The radio stays on the Channel
        // through RadioService, and a heard Turn or the side button wakes it.
        setShowWhenLocked(true)
        applyExtras(intent)
        buildUi()
        cues = CuePlayer()
        RadioService.button = { down -> if (down) pressed() else released() }
    }

    override fun onDestroy() {
        offChannel()
        RadioService.button = null
        cues.release()
        super.onDestroy()
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        if (applyExtras(intent)) restart()
    }

    override fun onStart() {
        super.onStart()
        // RadioService runs exactly while the radio is on the Channel. Started here, in front,
        // because Android only lets a service keep the microphone if it began that way.
        if (client == null) { startForegroundService(Intent(this, RadioService::class.java)); restart() }
        wake()
        fullScreen()
        ticker.post(tick)
    }

    // The bars come back after a swipe from the edge, and Android may bring them back when the
    // screen sleeps and wakes or a dialog takes focus: hide them again each time we have it.
    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        if (hasFocus) fullScreen()
    }

    /**
     * Sticky immersive (#111): no status or navigation bar on the radio screen, which gives the
     * state word, the Transcript and the talk button the whole display, and takes away the Back
     * and Home buttons Pop could hit by mistake. A swipe from the edge shows them for a moment,
     * so Zello and settings can still be reached. The home screen keeps its bars.
     */
    private fun fullScreen() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) return // the R1 runs Android 13
        window.insetsController?.apply {
            hide(WindowInsets.Type.systemBars())
            systemBarsBehavior = WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
        }
    }

    override fun onStop() {
        ticker.removeCallbacks(tick)
        // The screen went to sleep: stay on the Channel (#97). Pop left the radio for the
        // home screen or Zello: get off it, so two radios never talk at once.
        if (getSystemService(PowerManager::class.java).isInteractive) offChannel()
        super.onStop()
    }

    private fun offChannel() {
        client?.stop()
        client = null
        stopService(Intent(this, RadioService::class.java))
    }

    /** Reads name/channel extras, remembers them, and says whether anything changed. */
    private fun applyExtras(i: Intent): Boolean {
        val prefs = getSharedPreferences("radio", MODE_PRIVATE)
        val before = Triple(name, channel, mic)
        i.getStringExtra("name")?.let { prefs.edit().putString("name", it).apply() }
        i.getStringExtra("channel")?.let { prefs.edit().putString("channel", it).apply() }
        i.getStringExtra("mic")?.let { prefs.edit().putString("mic", it).apply() }
        mic = prefs.getString("mic", null) ?: DEFAULT_MIC
        // The send-codec switch (#55): takes effect from the next press, so no restart is needed.
        i.getStringExtra(SendCodec.PREF)?.let { s ->
            val c = SendCodec.parse(s)
            if (c == null) Log.w(ChannelClient.TAG, "Ignoring --es codec $s: use 0 or 1")
            else prefs.edit().putInt(SendCodec.PREF, c).apply()
        }
        val codec = SendCodec.remembered(prefs.getInt(SendCodec.PREF, SendCodec.DEFAULT))
        if (codec != sendCodec) Log.i(ChannelClient.TAG, "Send codec: ${SendCodec.describe(codec)}, from the next press")
        sendCodec = codec
        micIn?.prepareEncoder() // switched on: the next press needn't wait for an encoder
        @SuppressLint("HardwareIds")
        val fallback = "R1-" + (Settings.Secure.getString(contentResolver, Settings.Secure.ANDROID_ID) ?: "0000").takeLast(4)
        name = prefs.getString("name", null) ?: fallback
        channel = prefs.getString("channel", null) ?: BuildConfig.DEFAULT_CHANNEL
        return before != Triple(name, channel, mic)
    }

    /**
     * The microphone source: "voice" (VOICE_COMMUNICATION, the default) or "mic" (MIC), or
     * "tone", a test aid that sends a tone in place of what the microphone hears (#55).
     */
    private var micIn: MicSource? = null

    /** The codec this R1's Turns go out in (#55, [SendCodec]): codec 0 unless `--es codec 1`. Set on the main thread. */
    @Volatile private var sendCodec = SendCodec.DEFAULT // read by the encoder-preparing thread too

    private fun micSource() = when (mic) {
        "mic" -> MicSource(MediaRecorder.AudioSource.MIC, "MIC", { sendCodec })
        "tone" -> MicSource(MediaRecorder.AudioSource.VOICE_COMMUNICATION, "TEST TONE", { sendCodec }, testTone = true)
        else -> MicSource(MediaRecorder.AudioSource.VOICE_COMMUNICATION, "VOICE_COMMUNICATION", { sendCodec })
    }

    private fun restart() {
        client?.stop()
        // The last Channel's words and names don't belong on this one (#116). A restart on the
        // same Channel, for a new name or microphone, keeps them.
        if (transcripts.channel(channel)) known.clear()
        showTranscripts()
        whosOn.clear(); you = 0; waiting = false
        onChannel.restarted(); dropNote = null
        scheduleGraceOver()
        // The audio seam: what this R1 sends, and where what it hears goes.
        val source: FrameSource = micSource().also { micIn = it }
        val sink: FrameSink = SinkFanOut(PlaybackSink(), counter)
        // TEMPORARY(hack day): the shared test token, baked in from secrets.properties.
        client = ChannelClient(BuildConfig.SERVICE_URL, BuildConfig.TEST_TOKEN, channel, name, this, source, sink)
            .also { it.start() }
    }

    @SuppressLint("ClickableViewAccessibility")
    private fun buildUi() {
        // The radio screen has the R1's whole 480 x 640 px (320 dpi), with no status or nav
        // bar (#111). Each line has a fixed height and only the Transcript stretches (#99's
        // screen review), so the extra height all goes to the Transcript.
        root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(16, 8, 16, 16)
        }
        strip = TextView(this).apply {
            textSize = 13f
            maxLines = 1
            ellipsize = TextUtils.TruncateAt.END
            setPadding(0, 12, 0, 12) // a taller target for a thumb
            // Tap to see who's on (#126); tap again, or wait 5 s, to close it.
            setOnClickListener {
                val now = SystemClock.elapsedRealtime()
                if (whosOn.isOpen(now)) whosOn.close() else whosOn.open(now)
                showPanel()
                ticker.removeCallbacks(closePanel)
                ticker.postDelayed(closePanel, PANEL_MS) // on the dot, not at the next tick
            }
        }
        panel = TextView(this).apply {
            setTextColor(Color.WHITE)
            setBackgroundColor(Color.rgb(0x10, 0x10, 0x10)) // opaque: the state word mustn't show through
            gravity = Gravity.START or Gravity.TOP
            setPadding(16, 8, 16, 8)
            // Up to ten Members (the service's limit) shrink to fit the space.
            setAutoSizeTextTypeUniformWithConfiguration(12, 20, 1, TypedValue.COMPLEX_UNIT_SP)
            visibility = View.GONE
            setOnClickListener { whosOn.close(); showPanel() }
        }
        // The Channel's Transcribe / Private switch (#124), as a compact chip at the right end
        // of the strip, so a long Channel name still fits (Chris's design: an icon and a few words).
        // It always names Private: an open padlock and "Private: off", quiet, for Transcribe;
        // a closed padlock and "Private: on", filled, which is also the steady Private marker.
        // One tap flips it, with no confirm: it asks the service, and shows the mode the
        // service sends back. Up in the strip, away from the talk button, so a thumb sliding
        // off it can't hit it.
        modeChip = TextView(this).apply {
            textSize = 12f // readable, and short enough to leave the Channel name room
            typeface = Typeface.DEFAULT_BOLD
            maxLines = 1
            gravity = Gravity.CENTER
            compoundDrawablePadding = CHIP_GAP_PX
            setPadding(CHIP_PAD_PX, 8, CHIP_PAD_PX, 8)
            minHeight = CHIP_MIN_HEIGHT_PX // a thumb-sized target
            // The width of the longer label, for both, so the strip doesn't jump on a flip.
            minWidth = (paint.measureText("Private: off") + CHIP_ICON_PX + CHIP_GAP_PX + 2 * CHIP_PAD_PX + 1).toInt()
            setOnClickListener {
                val c = client
                if (c == null || !c.connected) return@setOnClickListener
                c.setPrivate(!c.mode.private)
            }
        }
        val top = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            addView(strip, LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f))
            // marginEnd keeps the chip's words clear of Android's privacy dot: with the bars hidden
            // (#111), the mic-in-use indicator is drawn in the top right corner, over "off".
            addView(modeChip, LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT).apply { marginStart = 8; marginEnd = CHIP_CLEAR_OF_DOT_PX })
        }
        // For 5 s after a flip, who flipped it (#124). GONE the rest of the time.
        modeLine = TextView(this).apply {
            textSize = 14f
            maxLines = 2 // a long name still fits: "Chris browser 2 turned transcripts back on"
            ellipsize = TextUtils.TruncateAt.END
            setTextColor(Color.WHITE)
            gravity = Gravity.CENTER
            setPadding(0, 4, 0, 4)
            visibility = View.GONE
        }
        word = TextView(this).apply {
            maxLines = 1
            typeface = Typeface.DEFAULT_BOLD
            setTextColor(Color.WHITE)
            gravity = Gravity.CENTER
            // Shrinks to fit one line: "NOT CONNECTED" needs about 22sp on the R1.
            setAutoSizeTextTypeUniformWithConfiguration(22, 40, 2, TypedValue.COMPLEX_UNIT_SP)
        }
        talkerLine = TextView(this).apply {
            textSize = 26f
            maxLines = 1
            ellipsize = TextUtils.TruncateAt.END
            typeface = Typeface.DEFAULT_BOLD
            setTextColor(Color.WHITE)
            gravity = Gravity.CENTER
            visibility = View.GONE
        }
        note = TextView(this).apply {
            textSize = 14f
            maxLines = 1
            ellipsize = TextUtils.TruncateAt.END
            gravity = Gravity.CENTER
            visibility = View.GONE
        }
        // The Transcripts, newest at the top, scrolled by a finger (#116). Each is shown in full.
        transcriptRows = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        transcriptScroll = ScrollView(this).apply {
            isFocusable = false // the wheel changes Channel; it never moves focus or scrolls here
            isVerticalScrollBarEnabled = true
            isScrollbarFadingEnabled = false // a thin bar says there's more below
            overScrollMode = View.OVER_SCROLL_NEVER
            addView(transcriptRows, FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.WRAP_CONTENT))
            visibility = View.GONE
        }
        // The Transcripts take whatever height is left; the box holds that space when they're hidden.
        val transcriptBox = FrameLayout(this).apply {
            addView(transcriptScroll, FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT))
        }
        // Orange, as on every client (#112), so it reads as the one thing to press.
        talk = Button(this).apply {
            text = "HOLD TO TALK"
            textSize = 22f
            typeface = Typeface.DEFAULT_BOLD
            setTextColor(Color.WHITE)
            background = GradientDrawable().apply {
                cornerRadius = 24f
                setColor(TALK_COLOUR)
            }
            stateListAnimator = null // no Material lift and shadow over the orange
            setOnTouchListener { _, e ->
                when (e.actionMasked) {
                    MotionEvent.ACTION_DOWN -> pressed()
                    MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> released()
                }
                true
            }
        }
        val wrap = LinearLayout.LayoutParams.WRAP_CONTENT
        val full = LinearLayout.LayoutParams.MATCH_PARENT
        root.addView(top, LinearLayout.LayoutParams(full, wrap))
        root.addView(modeLine, LinearLayout.LayoutParams(full, wrap))
        // Everything between the strip and the talk button, with the who's-on panel over it:
        // the Transcript's space alone holds only a line or two (#126).
        val middle = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            // Autosize needs a fixed height: one line of 40sp.
            addView(word, LinearLayout.LayoutParams(full, TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_SP, 52f, resources.displayMetrics).toInt()))
            addView(talkerLine, LinearLayout.LayoutParams(full, wrap))
            addView(note, LinearLayout.LayoutParams(full, wrap))
            addView(transcriptBox, LinearLayout.LayoutParams(full, 0, 1f))
        }
        val centre = FrameLayout(this).apply {
            addView(middle, FrameLayout.LayoutParams(full, full))
            addView(panel, FrameLayout.LayoutParams(full, full))
        }
        root.addView(centre, LinearLayout.LayoutParams(full, 0, 1f))
        root.addView(talk, LinearLayout.LayoutParams(full, TALK_HEIGHT_PX))
        setContentView(root)
        show(State.CONNECTING)
    }

    // The side button sends F9 (tools/r1/magisk-module-ptt). Ignore key repeats.
    override fun onKeyDown(keyCode: Int, event: KeyEvent): Boolean {
        if (keyCode == KeyEvent.KEYCODE_F9) { if (event.repeatCount == 0) pressed(); return true }
        return super.onKeyDown(keyCode, event)
    }

    // The wheel (#57): DPAD up and down. It turns smoothly, with no clicks to feel, so
    // [Wheel] counts events: a short turn of 4 to 6 events moves one Channel. Caught here,
    // before the views see them, so they never move focus around the screen.
    override fun dispatchKeyEvent(event: KeyEvent): Boolean {
        wake() // the side button and the wheel brighten a dimmed screen
        val dir = when (event.keyCode) {
            KeyEvent.KEYCODE_DPAD_DOWN -> +1
            KeyEvent.KEYCODE_DPAD_UP -> -1
            else -> return super.dispatchKeyEvent(event)
        }
        if (event.action == KeyEvent.ACTION_DOWN) wheel.step(dir, event.eventTime)?.let { changeChannel(it) }
        return true
    }

    private val wheel = Wheel()

    // Transcripts (#99, docs/protocol.md "Transcripts"): ChannelClient sends each of our own
    // Turns to /transcribe, unless the Channel is Private (#124), and the service sends every
    // Turn's words, ours included, to the whole Channel. They show under the state, newest at
    // the top, and a finger scrolls back through the last 20 (#116). On each join the service
    // sends the Channel's recent ones, so Pop sees what he missed (#120). There's no show/hide:
    // the Channel's Transcribe / Private switch is the only control.
    private val transcripts = TranscriptList()
    private lateinit var transcriptScroll: ScrollView
    private lateinit var transcriptRows: LinearLayout
    private var drawnOn: LocalDate? = null // the day the times were drawn for: "7:51" turns into "Yesterday 7:51"
    private lateinit var modeChip: TextView
    private var chipShows: Boolean? = null // the mode the chip was last drawn for
    private lateinit var modeLine: TextView

    override fun onTranscript(t: Transcript) {
        Log.i(TAG, "Transcript of ${t.who}'s Turn ${t.spurt}: ${t.line(known)}")
        transcripts.add(t)
        showTranscripts()
        // Back to the top, so the newest is in view even if Pop had scrolled down (#116).
        if (transcriptScroll.scrollY > 0) Log.i(TAG, "Transcripts: back to the top from ${transcriptScroll.scrollY} px")
        transcriptScroll.post { transcriptScroll.smoothScrollTo(0, 0) }
        wake()
    }

    // Straight after each join, a rejoin after a drop included: what the R1 shows is replaced,
    // so nothing shows twice (#120). It isn't news, so the screen isn't woken for it.
    override fun onTranscripts(list: List<Transcript>) {
        Log.i(TAG, "Transcripts on join: ${list.size}")
        transcripts.replace(list)
        showTranscripts()
        transcriptScroll.post { transcriptScroll.scrollTo(0, 0) }
    }

    // Private (#124, docs/protocol.md "Private"): someone flipped the Channel's mode. Say who
    // for 5 s and play the chime; a dimmed screen brightens, but a sleeping one isn't woken.
    override fun onPrivate(f: ChannelMode.Flip) {
        // While the button is down (the Pre-roll, or our Turn), the chime mustn't go out in it.
        if (buttonDown) micIn?.muteFor(CHIME_MUTE_MS)
        cues.play(if (f.on) CuePlayer.Cue.PRIVATE else CuePlayer.Cue.TRANSCRIBE)
        wake()
        showMode()
        ticker.removeCallbacks(endBanner)
        ticker.postDelayed(endBanner, ChannelMode.BANNER_MS) // on the dot, not at the next tick
    }

    private val endBanner = Runnable { showMode() }

    /** The chip and the banner, as the Channel's mode says. */
    private fun showMode() {
        val c = client
        val private = c?.mode?.private ?: false
        modeChip.alpha = if (c?.connected == true) 1f else 0.5f // off the Channel a flip would go nowhere
        if (chipShows != private) drawChip(private)
        val banner = c?.mode?.banner(SystemClock.elapsedRealtime())
        modeLine.text = banner ?: ""
        modeLine.visibility = if (banner != null) View.VISIBLE else View.GONE
    }

    private fun drawChip(private: Boolean) {
        chipShows = private
        val ink = if (private) Color.WHITE else ink(0xDD) // the filled purple takes white either way
        modeChip.text = if (private) "Private: on" else "Private: off"
        modeChip.contentDescription = if (private) "Private is on: tap to transcribe" else "Private is off: tap for Private"
        modeChip.setTextColor(ink)
        val icon = getDrawable(if (private) R.drawable.ic_mode_locked else R.drawable.ic_mode_open)!!.mutate().apply {
            setTint(ink)
            setBounds(0, 0, CHIP_ICON_PX, CHIP_ICON_PX)
        }
        modeChip.setCompoundDrawables(icon, null, null, null)
        modeChip.background = GradientDrawable().apply {
            cornerRadius = 14f
            if (private) setColor(PRIVATE_COLOUR) else setStroke(2, ink)
        }
    }

    /** Draws the list again: at most 20 short rows, so it's cheap. GONE when there's nothing to show. */
    private fun showTranscripts() {
        transcriptRows.removeAllViews()
        drawnOn = LocalDate.now()
        transcripts.items.forEachIndexed { i, t -> transcriptRows.addView(transcriptRow(t, newest = i == 0)) }
        transcriptScroll.visibility = if (transcripts.items.isEmpty()) View.GONE else View.VISIBLE
    }

    /**
     * One Transcript as "7:51 <b>Pop:</b> Dinner's at six", in full, the time small and faint
     * (#120). The newest is larger and brighter.
     */
    private fun transcriptRow(t: Transcript, newest: Boolean) = TextView(this).apply {
        text = SpannableStringBuilder().apply {
            t.at?.let { at ->
                val time = SaidAt.label(at, System.currentTimeMillis())
                append(time)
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
        setPadding(0, if (newest) 8 else 14, 8, 0) // a little room on the right for the scroll bar
    }

    // Every touch brightens the screen. One that began on a dimmed screen does nothing else:
    // no view sees it, from the finger going down to it lifting (#111, WakeTouch).
    override fun dispatchTouchEvent(ev: MotionEvent): Boolean {
        val phase = when (ev.actionMasked) {
            MotionEvent.ACTION_DOWN -> WakeTouch.Phase.DOWN
            MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> WakeTouch.Phase.UP
            else -> WakeTouch.Phase.MOVE
        }
        val swallow = wakeTouch.swallows(phase, dimmed)
        if (swallow && phase == WakeTouch.Phase.DOWN) Log.i(TAG, "Touch on a dimmed screen: only brightens it")
        wake()
        return swallow || super.dispatchTouchEvent(ev)
    }

    // Dim the screen after 30 s with nothing happening (#96): it has to stay on to stay
    // connected (until #97), and the backlight is most of what that costs.
    private val idleDim = IdleDim()
    private val ticker = Handler(Looper.getMainLooper())
    private var dimmed = false
    private val tick = object : Runnable {
        override fun run() {
            applyDim(); showPanel(); showMode()
            if (drawnOn != LocalDate.now()) showTranscripts() // past midnight: "Yesterday 7:51"
            ticker.postDelayed(this, 1_000)
        }
    }

    private fun wake() {
        idleDim.active(SystemClock.elapsedRealtime())
        applyDim()
    }

    private fun applyDim() {
        val dim = idleDim.dim(SystemClock.elapsedRealtime(), busy = buttonDown || talker != null)
        if (dim == dimmed) return
        dimmed = dim
        window.attributes = window.attributes.apply {
            screenBrightness = if (dim) DIM_BRIGHTNESS else WindowManager.LayoutParams.BRIGHTNESS_OVERRIDE_NONE
        }
        Log.i(TAG, if (dim) "Screen dimmed" else "Screen bright")
    }

    /** Leave this Channel and join the next one in [CHANNELS], and say which. */
    private fun changeChannel(by: Int) {
        if (buttonDown) return // not while talking
        val to = Wheel.next(CHANNELS, channel, by)
        if (to == channel) return
        Log.i(TAG, "Wheel: #$channel -> #$to")
        cues.play(CuePlayer.Cue.TICK) // the wheel has nothing to feel, so each move is heard
        channel = to
        getSharedPreferences("radio", MODE_PRIVATE).edit().putString("channel", to).apply()
        restart()
        dropNote = "Channel #$to"
        refresh()
    }

    override fun onKeyUp(keyCode: Int, event: KeyEvent): Boolean {
        if (keyCode == KeyEvent.KEYCODE_F9) { released(); return true }
        return super.onKeyUp(keyCode, event)
    }

    private fun pressed() {
        if (buttonDown) return
        buttonDown = true
        val c = client
        // A press off the Channel: the low double buzz, and NOT CONNECTED while it's held (#114).
        if (onChannel.pressed()) {
            cues.play(CuePlayer.Cue.BUZZ)
            refresh()
            return
        }
        if (c == null) return
        show(State.ASKING)
        c.talkDown()
    }

    private fun released() {
        if (!buttonDown) return
        buttonDown = false
        waiting = false
        onChannel.released()
        client?.talkUp()
        refresh()
    }

    private fun show(state: State, extra: String? = null) {
        wake() // every screen update comes from something happening
        word.text = state.word
        root.setBackgroundColor(state.colour)
        if (darkInk != state.dark) { darkInk = state.dark; inkText() }
        // LISTENING and WAIT name the Talker on their own line, so the word stays one line.
        val who = if (state == State.LISTENING || state == State.WAIT) talker?.let { known[it] ?: "Someone" } else null
        talkerLine.text = who ?: ""
        talkerLine.visibility = if (who != null) View.VISIBLE else View.GONE
        strip.text = if (whosOn.count == 0) "#$channel" else "#$channel · ${whosOn.count} on"
        showPanel()
        showMode()
        note.text = extra ?: ""
        note.visibility = if (extra != null) View.VISIBLE else View.GONE
    }

    // ChannelClient.Events, all on the main thread.

    // Grey CONNECTING while off the Channel, and silent (#112). A drop keeps the screen for
    // 2 s while the R1 rejoins, then shows CONNECTING with why it went below.
    override fun onConnecting() = refresh()

    override fun onDisconnected(why: String) {
        you = 0; whosOn.clear(); waiting = false
        onChannel.dropped(SystemClock.elapsedRealtime())
        dropNote = why
        scheduleGraceOver()
        refresh()
    }

    private val graceOver = Runnable { refresh() }

    /** Redraws when a short drop's grace runs out, on the dot rather than at the next tick; or cancels it. */
    private fun scheduleGraceOver() {
        ticker.removeCallbacks(graceOver)
        onChannel.graceLeft(SystemClock.elapsedRealtime())?.let { ticker.postDelayed(graceOver, it) }
    }

    override fun onJoined(you: Int, members: Map<Int, String>, talking: Int?) {
        // Under PopsChannel, with the join it belongs to, so `adb logcat -s PopsChannel` shows both (#55).
        Log.i(ChannelClient.TAG, "Sending ${SendCodec.describe(sendCodec)}; playing codec 0 and codec 1")
        onChannel.joined(); dropNote = null
        scheduleGraceOver()
        this.you = you
        whosOn.joined(you, members, talking)
        known.putAll(members)
        if (talking != null) show(State.LISTENING) else show(State.READY)
    }

    override fun onMember(id: Int, name: String, present: Boolean) {
        whosOn.member(id, name, present)
        if (present) known[id] = name
        refresh()
    }

    // Only called while the button is still down: no chirp if it came up before granted.
    override fun onGranted() {
        // The chirp plays through the speaker while the microphone captures: send silence
        // for its 100 ms plus the speaker's and microphone's latency, so it isn't in the Turn.
        micIn?.muteFor(CHIRP_MUTE_MS)
        cues.play(CuePlayer.Cue.CHIRP)
        talker = you
        show(State.TALKING)
    }

    override fun onDenied(who: Int) {
        cues.play(CuePlayer.Cue.BUSY)
        talker = who
        if (!buttonDown) return refresh()
        waiting = true // WAIT stays up until the button comes up or the Turn ends
        refresh()
    }

    override fun onTalking(who: Int) {
        talker = who
        if (who != you) RadioService.wakeScreen(this) // a heard Turn wakes a sleeping radio
        show(State.LISTENING)
    }

    override fun onEnd(who: Int, reason: String) {
        lastReason = reason
        waiting = false
        if (talker == who) talker = null
        show(State.READY, if (who == you) "Your turn ended ($reason)" else "${known[who] ?: "Turn"} ended ($reason)")
    }

    /** Counts the Talker's Frames for the log (the screen has no room). Sink calls come on the network thread. */
    private val counter = object : FrameSink {
        @Volatile private var heard = 0
        override fun talking(who: Int) { heard = 0 }
        override fun frame(header: FrameHeader, audio: ByteArray) {
            val n = ++heard
            if (n % 50 == 1) Log.d(TAG, "Heard $n frames from ${header.sender}, seq ${header.seq}")
        }
    }

    private val closePanel = Runnable { showPanel() }

    /** The who's-on panel, open or not, with who's on now. Called on every change and each second. */
    private fun showPanel() {
        val open = whosOn.isOpen(SystemClock.elapsedRealtime())
        panel.visibility = if (open) View.VISIBLE else View.GONE
        if (!open) return
        val lines = whosOn.lines()
        panel.text = if (lines.isEmpty()) "Not on #$channel yet" else lines.joinToString("\n")
    }

    private fun refresh() = when (onChannel.shows(SystemClock.elapsedRealtime())) {
        OnChannel.Shows.KEEP -> Unit // a short drop: the screen stays as it was
        OnChannel.Shows.CONNECTING -> show(State.CONNECTING, dropNote)
        OnChannel.Shows.NOT_CONNECTED -> show(State.NOT_CONNECTED, "Press again once connected")
        OnChannel.Shows.CHANNEL -> showChannel()
    }

    /** The text colour for the state on screen now. */
    private fun ink() = if (darkInk == true) DARK_TEXT else Color.WHITE

    /** The same colour at [alpha], for the lines that matter less. */
    private fun ink(alpha: Int) = (ink() and 0x00FFFFFF) or (alpha shl 24)

    /** Colours every line for the state's background: dark on the amber, white on the rest. */
    private fun inkText() {
        word.setTextColor(ink())
        talkerLine.setTextColor(ink())
        modeLine.setTextColor(ink())
        strip.setTextColor(ink(0xDD))
        note.setTextColor(ink(0xDD))
        chipShows = null; showMode()
        showTranscripts()
    }

    private fun showChannel() = when {
        waiting -> show(State.WAIT)
        talker == you -> show(State.TALKING)
        talker != null -> show(State.LISTENING)
        else -> show(State.READY)
    }

    companion object {
        /** Which microphone source the R1 uses unless told otherwise (#44). */
        const val DEFAULT_MIC = "voice"
        /** The dimmed screen's brightness, 0 to 1: the lowest that's still readable. */
        const val DIM_BRIGHTNESS = 0.01f
        /** The talk button's height: big enough for a thumb, small enough to leave the Transcript room. */
        const val TALK_HEIGHT_PX = 112
        /** How long the who's-on panel stays open (#126). */
        const val PANEL_MS = 5_000L
        /** The Transcribe / Private chip (#124): as wide as its words, tall enough for a thumb. */
        const val CHIP_MIN_HEIGHT_PX = 52
        const val CHIP_ICON_PX = 26
        const val CHIP_GAP_PX = 6 // between the padlock and the words
        const val CHIP_PAD_PX = 11
        const val CHIP_CLEAR_OF_DOT_PX = 48
        /** NOT CONNECTED and WAIT's amber, with [DARK_TEXT] on it (#112). */
        val AMBER = Color.rgb(0xC7, 0x7C, 0x02)
        val DARK_TEXT = Color.rgb(0x1C, 0x1C, 0x1C)
        /** The talk button, on every client (#112). */
        val TALK_COLOUR = Color.rgb(0xE8, 0x6A, 0x1C)
        /** The Private chip's fill, as talk.html's PRIVATE marker (#125). */
        val PRIVATE_COLOUR = Color.rgb(0x6A, 0x1B, 0x9A)
        const val CHIME_MUTE_MS = 600L // the 330 ms chime, about 240 ms of R1 speaker latency (#90), and a margin
        const val CHIRP_MUTE_MS = 360L // the 100 ms chirp, about 240 ms of R1 speaker latency (measured, #90), and a margin

        /** The Channels the wheel moves through (#57), in order. */
        val CHANNELS = listOf("family", "test")

        const val TAG = "PopsRadio"
    }
}
