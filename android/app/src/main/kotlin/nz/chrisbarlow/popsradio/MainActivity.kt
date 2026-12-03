package nz.chrisbarlow.popsradio

import android.annotation.SuppressLint
import android.app.Activity
import android.content.Intent
import android.graphics.Color
import android.graphics.Typeface
import android.media.MediaRecorder
import android.net.wifi.WifiManager
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.provider.Settings
import android.view.Gravity
import android.util.Log
import android.view.KeyEvent
import android.view.MotionEvent
import android.view.View
import android.view.WindowManager
import android.widget.Button
import android.widget.CheckBox
import android.widget.LinearLayout
import android.widget.TextView

/**
 * The radio screen: one big state word, an on-screen talk button, and the side button
 * (F9, from our Magisk remap), connected to the Channel service. It wires the
 * microphone and playback into the Channel client through the audio seam.
 *
 * Name, channel and microphone source can be set once over adb, and are remembered:
 *   adb shell am start -n nz.chrisbarlow.popsradio/.MainActivity --es name "R1 A" --es channel family --es mic voice
 */
class MainActivity : Activity(), ChannelClient.Events {

    private enum class State(val word: String, val colour: Int) {
        NOT_CONNECTED("NOT CONNECTED", Color.rgb(0xC7, 0x7C, 0x02)),
        READY("READY", Color.rgb(0x4A, 0x4A, 0x4A)),
        ASKING("…", Color.rgb(0x6A, 0x6A, 0x6A)),
        TALKING("TALKING", Color.rgb(0xC6, 0x28, 0x28)),
        WAIT("WAIT", Color.rgb(0xC7, 0x7C, 0x02)),
        LISTENING("LISTENING", Color.rgb(0x2E, 0x7D, 0x32)),
    }

    private lateinit var root: LinearLayout
    private lateinit var word: TextView
    private lateinit var detail: TextView
    private lateinit var talk: Button
    private var client: ChannelClient? = null
    private lateinit var cues: CuePlayer // the Talker's chirp, buzz and busy tone (#46)

    private var name = ""
    private var channel = ""
    private var mic = DEFAULT_MIC
    private var you = 0
    private val members = mutableMapOf<Int, String>()
    private var talker: Int? = null
    private var buttonDown = false
    private var waiting = false // denied, with the button still down
    private var lastReason = ""

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        applyExtras(intent)
        buildUi()
        cues = CuePlayer()
    }

    override fun onDestroy() {
        cues.release()
        super.onDestroy()
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        if (applyExtras(intent)) restart()
    }

    /**
     * Keeps Wi-Fi out of power save while the radio screen is in front. Without it,
     * after 20 s or so of quiet the R1's Wi-Fi sometimes held messages for about 5 s:
     * `granted` came too late, and the service had already ended the Turn on silence.
     */
    private val wifiLock by lazy {
        getSystemService(WifiManager::class.java)
            .createWifiLock(WifiManager.WIFI_MODE_FULL_LOW_LATENCY, "popsradio:radio")
            .apply { setReferenceCounted(false) }
    }

    override fun onStart() {
        super.onStart()
        wifiLock.acquire()
        restart()
        wake()
        ticker.post(tick)
    }

    override fun onStop() {
        ticker.removeCallbacks(tick)
        client?.stop()
        client = null
        wifiLock.release()
        super.onStop()
    }

    /** Reads name/channel extras, remembers them, and says whether anything changed. */
    private fun applyExtras(i: Intent): Boolean {
        val prefs = getSharedPreferences("radio", MODE_PRIVATE)
        val before = Triple(name, channel, mic)
        i.getStringExtra("name")?.let { prefs.edit().putString("name", it).apply() }
        i.getStringExtra("channel")?.let { prefs.edit().putString("channel", it).apply() }
        i.getStringExtra("mic")?.let { prefs.edit().putString("mic", it).apply() }
        mic = prefs.getString("mic", null) ?: DEFAULT_MIC
        @SuppressLint("HardwareIds")
        val fallback = "R1-" + (Settings.Secure.getString(contentResolver, Settings.Secure.ANDROID_ID) ?: "0000").takeLast(4)
        name = prefs.getString("name", null) ?: fallback
        channel = prefs.getString("channel", null) ?: BuildConfig.DEFAULT_CHANNEL
        return before != Triple(name, channel, mic)
    }

    /** The microphone source: "voice" (VOICE_COMMUNICATION, the default) or "mic" (MIC). */
    private var micIn: MicSource? = null

    private fun micSource() =
        if (mic == "mic") MicSource(MediaRecorder.AudioSource.MIC, "MIC")
        else MicSource(MediaRecorder.AudioSource.VOICE_COMMUNICATION, "VOICE_COMMUNICATION")

    private fun restart() {
        client?.stop()
        members.clear(); talker = null; you = 0
        // The audio seam: what this R1 sends, and where what it hears goes.
        val source: FrameSource = micSource().also { micIn = it }
        val sink: FrameSink = SinkFanOut(PlaybackSink(), counter, TurnCollector(::heardTurn))
        // TEMPORARY(hack day): the shared test token, baked in from secrets.properties.
        client = ChannelClient(BuildConfig.SERVICE_URL, BuildConfig.TEST_TOKEN, channel, name, this, source, sink)
            .also { it.start() }
    }

    @SuppressLint("ClickableViewAccessibility")
    private fun buildUi() {
        root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER
            setPadding(24, 24, 24, 24)
        }
        word = TextView(this).apply {
            textSize = 40f
            maxLines = 2
            typeface = Typeface.DEFAULT_BOLD
            setTextColor(Color.WHITE)
            gravity = Gravity.CENTER
        }
        detail = TextView(this).apply {
            textSize = 14f
            maxLines = 3
            setTextColor(Color.argb(0xDD, 0xFF, 0xFF, 0xFF))
            gravity = Gravity.CENTER
            setPadding(0, 8, 0, 16)
        }
        transcript = TextView(this).apply {
            textSize = 16f
            maxLines = 4
            setTextColor(Color.WHITE)
            gravity = Gravity.CENTER
            setPadding(0, 0, 0, 12)
        }
        transcriptsOn = getSharedPreferences("radio", MODE_PRIVATE).getBoolean("transcripts", true)
        transcriptsBox = CheckBox(this).apply {
            text = "Transcripts"
            textSize = 14f
            setTextColor(Color.WHITE)
            isChecked = transcriptsOn
            setOnCheckedChangeListener { _, on ->
                transcriptsOn = on
                getSharedPreferences("radio", MODE_PRIVATE).edit().putBoolean("transcripts", on).apply()
                if (!on) transcript.text = ""
                Log.i(TAG, "Transcripts ${if (on) "on" else "off"}")
            }
        }
        talk = Button(this).apply {
            text = "HOLD TO TALK"
            textSize = 22f
            setOnTouchListener { _, e ->
                when (e.actionMasked) {
                    MotionEvent.ACTION_DOWN -> pressed()
                    MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> released()
                }
                true
            }
        }
        root.addView(word, LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, 0, 1f))
        root.addView(detail)
        root.addView(transcript)
        root.addView(transcriptsBox)
        root.addView(talk, LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, 170))
        setContentView(root)
        show(State.NOT_CONNECTED, "Connecting…")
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

    // Transcripts (#99): each heard Turn goes to /transcribe when it ends, and its words
    // show under the state until the next one. On by default (Chris, 4 December); the
    // toggle is remembered. Only heard Turns: the service never sends a Talker their own.
    private lateinit var transcript: TextView
    private lateinit var transcriptsBox: CheckBox
    @Volatile private var transcriptsOn = true
    private val transcribeUrl by lazy {
        // TEMPORARY(hack day): the shared test token, baked in from secrets.properties.
        Transcriber.url(BuildConfig.SERVICE_URL, BuildConfig.TEST_TOKEN)
    }

    /** A heard Turn ended (on the network thread). */
    private fun heardTurn(turn: TurnCollector.Turn) {
        if (!transcriptsOn) return
        runOnUiThread {
            val who = members[turn.sender] ?: "Someone"
            transcript.text = "$who: …"
            Thread {
                val said = try {
                    Transcriber.post(transcribeUrl, turn.wav).ifEmpty { "(nothing heard)" }
                } catch (e: Exception) {
                    Log.w(TAG, "Transcript failed: ${e.message}")
                    "(no Transcript)"
                }
                Log.i(TAG, "Transcript of ${"%.1f".format(turn.seconds)} s from $who: $said")
                runOnUiThread { if (transcriptsOn) { transcript.text = "$who: $said"; wake() } }
            }.start()
        }
    }

    override fun dispatchTouchEvent(ev: MotionEvent): Boolean {
        wake()
        return super.dispatchTouchEvent(ev)
    }

    // Dim the screen after 30 s with nothing happening (#96): it has to stay on to stay
    // connected (until #97), and the backlight is most of what that costs.
    private val idleDim = IdleDim()
    private val ticker = Handler(Looper.getMainLooper())
    private var dimmed = false
    private val tick = object : Runnable {
        override fun run() { applyDim(); ticker.postDelayed(this, 1_000) }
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
        show(State.NOT_CONNECTED, "Channel #$to")
    }

    override fun onKeyUp(keyCode: Int, event: KeyEvent): Boolean {
        if (keyCode == KeyEvent.KEYCODE_F9) { released(); return true }
        return super.onKeyUp(keyCode, event)
    }

    private fun pressed() {
        if (buttonDown) return
        buttonDown = true
        val c = client
        if (c == null || !c.connected) {
            cues.play(CuePlayer.Cue.BUZZ)
            show(State.NOT_CONNECTED, "Press again once connected")
            return
        }
        show(State.ASKING)
        c.talkDown()
    }

    private fun released() {
        if (!buttonDown) return
        buttonDown = false
        waiting = false
        client?.talkUp()
        if (talker == null) show(State.READY) else refresh()
    }

    private fun show(state: State, extra: String? = null) {
        wake() // every screen update comes from something happening
        val label = if (state == State.LISTENING) "${state.word}\n${members[talker] ?: "?"}" else state.word
        word.text = label
        root.setBackgroundColor(state.colour)
        val who = members.entries.sortedBy { it.key }.joinToString(", ") { (id, n) -> if (id == you) "$n (you)" else n }
        detail.text = buildString {
            append("#$channel · $name")
            if (who.isNotEmpty()) append("\n$who")
            if (extra != null) append("\n$extra")
        }
    }

    // ChannelClient.Events, all on the main thread.

    // Amber NOT CONNECTED until joined, as protocol v0.1's table has it, with what it's doing below.
    override fun onConnecting() = show(State.NOT_CONNECTED, "Connecting…")

    override fun onDisconnected(why: String) {
        you = 0; talker = null; members.clear()
        show(State.NOT_CONNECTED, why)
    }

    override fun onJoined(you: Int, members: Map<Int, String>, talking: Int?) {
        this.you = you
        this.members.clear(); this.members.putAll(members)
        talker = talking
        if (talking != null) show(State.LISTENING) else show(State.READY)
    }

    override fun onMember(id: Int, name: String, present: Boolean) {
        if (present) members[id] = name else members.remove(id)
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
        show(State.LISTENING)
    }

    override fun onEnd(who: Int, reason: String) {
        lastReason = reason
        waiting = false
        if (talker == who) talker = null
        show(State.READY, if (who == you) "Your turn ended ($reason)" else "${members[who] ?: "Turn"} ended ($reason)")
    }

    /** Counts the Talker's Frames for the screen. Sink calls come on the network thread. */
    private val counter = object : FrameSink {
        @Volatile private var heard = 0
        override fun talking(who: Int) { heard = 0 }
        override fun frame(header: FrameHeader, audio: ByteArray) {
            val n = ++heard
            if (n % 10 == 1) runOnUiThread { if (!waiting && talker != null && talker != you) show(State.LISTENING, "$n frames · seq ${header.seq}") }
        }
    }

    private fun refresh() = when {
        waiting -> show(State.WAIT, "${members[talker] ?: "Someone"} is talking")
        talker == you -> show(State.TALKING)
        talker != null -> show(State.LISTENING)
        else -> show(State.READY)
    }

    companion object {
        /** Which microphone source the R1 uses unless told otherwise (#44). */
        const val DEFAULT_MIC = "voice"
        /** The dimmed screen's brightness, 0 to 1: the lowest that's still readable. */
        const val DIM_BRIGHTNESS = 0.01f
        const val CHIRP_MUTE_MS = 360L // the 100 ms chirp, about 240 ms of R1 speaker latency (measured, #90), and a margin

        /** The Channels the wheel moves through (#57), in order. */
        val CHANNELS = listOf("family", "test")

        const val TAG = "PopsRadio"
    }
}
