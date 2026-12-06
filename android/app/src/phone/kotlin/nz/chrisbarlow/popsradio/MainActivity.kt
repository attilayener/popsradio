package nz.chrisbarlow.popsradio

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.app.AlertDialog
import android.content.ActivityNotFoundException
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.media.AudioManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.provider.Settings
import android.text.InputFilter
import android.text.InputType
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
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import java.time.LocalDate

/**
 * The phone's radio screen (#429): the same Radio as the R1, on the shared Overline code in
 * src/main, laid out for a touch screen in portrait from 320 dp wide, with large text. It draws
 * the [PhoneRadio], which holds the Channel connection and stays on the Channel when this screen
 * goes, with the screen off or the app in the background ([RadioService], #430).
 *
 * - **Pairing:** with no Channels it shows the pairing screen ([PairingScreen]), and once an
 *   Admin adds it in the Portal it joins the first Channel on its Channel list, by reference.
 * - **Channels:** a swipe left or right moves along the Channel list ([Swipe]); a tap on the
 *   Channel name shows the whole list to pick from, and Leave.
 * - **Talking:** a big HOLD TO TALK button, with every state's word and colour ([RadioState]),
 *   the Members' names and the Radio sounds. The microphone is asked for at the first press.
 * - **Transcripts:** newest first, the paused line where the newest sits, and the Private chip.
 * - **A closed Account:** CLOSED, with its line where the newest Transcript sits (#465).
 *
 * A debug build can be pointed at another Channel service, such as `wrangler dev`, and can send
 * a test tone in place of the microphone (CI's emulator has none). Both are remembered:
 *   adb shell am start -n nz.chrisbarlow.popsradio/.MainActivity --es service ws://10.0.2.2:8787
 *   adb shell am start -n nz.chrisbarlow.popsradio/.MainActivity --es mic tone   # or voice
 */
class MainActivity : Activity(), PhoneRadio.Screen {
    private lateinit var radio: PhoneRadio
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
    // The sign-in beneath the Pairing code, and the signed-in Radio with no Channels (#435).
    private lateinit var signInBox: LinearLayout
    private lateinit var nameField: EditText
    private lateinit var signInButton: Button
    private lateinit var signInNote: TextView
    private lateinit var emptyText: TextView
    private lateinit var emptyNote: TextView
    private lateinit var emptySignOut: Button
    /** The choose last put up, so a redraw doesn't put it up again. */
    private var chooseShown: PhoneRadio.SignInShows.Choose? = null

    private val ticker = Handler(Looper.getMainLooper())
    private var drawnOn: LocalDate? = null
    private var chipShows: Boolean? = null
    private var lineShows: String? = null // the closed or paused line last drawn (#465, #371)

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        volumeControlStream = AudioManager.STREAM_MUSIC // the volume keys set what Turns play at
        radio = PhoneRadio.get(this)
        buildUi()
        radio.applyExtras(intent)
        signInCallback(intent)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        radio.applyExtras(intent)
        signInCallback(intent)
    }

    /** Access sending the Custom Tab back to the app with a code (#435). Used once. */
    private fun signInCallback(i: Intent) {
        val uri = i.data ?: return
        if (i.action != Intent.ACTION_VIEW) return
        i.data = null
        radio.oauthCallback(uri.toString())
    }

    override fun onStart() {
        super.onStart()
        radio.attach(this)
        ticker.post(tick)
    }

    override fun onStop() {
        ticker.removeCallbacks(tick)
        ticker.removeCallbacks(endBanner)
        radio.detach(this) // on a Channel, it stays on (#430)
        super.onStop()
    }

    // PhoneRadio.Screen, all on the main thread.

    override fun draw() {
        show(radio.shown ?: RadioState.CONNECTING)
        if (radio.client != null) askForNotifications()
    }

    override fun pairing(on: Boolean) {
        if (on) {
            if (pairingScroll.visibility != View.VISIBLE) { pairing.waiting(); pairingScroll.visibility = View.VISIBLE }
            frame.setBackgroundColor(PAIRING_COLOUR)
        } else {
            pairingScroll.visibility = View.GONE
            shown?.let { frame.setBackgroundColor(it.colour) }
        }
    }

    override fun pairingAnswer(got: RadioLink.Pair): Boolean = when (got) {
        is RadioLink.Pair.Waiting -> pairing.show(got)
        is RadioLink.Pair.Problem -> { pairing.problem(got.why); false }
        else -> false
    }

    override fun transcripts(smooth: Boolean?) {
        showTranscripts()
        when (smooth) {
            true -> transcriptScroll.post { transcriptScroll.smoothScrollTo(0, 0) } // the newest, in view
            false -> transcriptScroll.post { transcriptScroll.scrollTo(0, 0) }
            null -> Unit
        }
    }

    override fun note(text: String?) = setNote(text)

    override fun modeFlipped() {
        showMode()
        ticker.removeCallbacks(endBanner)
        ticker.postDelayed(endBanner, ChannelMode.BANNER_MS)
    }

    private val endBanner = Runnable { showMode() }

    override fun left() = finish()

    override fun signIn() {
        val empty = radio.emptyLine
        pairing.visibility = if (empty == null) View.VISIBLE else View.GONE
        signInBox.visibility = if (empty == null) View.VISIBLE else View.GONE
        for (v in listOf(emptyText, emptyNote, emptySignOut)) v.visibility = if (empty != null) View.VISIBLE else View.GONE
        emptyText.text = empty ?: ""
        when (val s = radio.signInShows) {
            is PhoneRadio.SignInShows.Idle -> {
                signInButton.isEnabled = true
                setSignInNote(s.problem)
                chooseShown = null
            }
            PhoneRadio.SignInShows.Working -> {
                signInButton.isEnabled = false
                setSignInNote("Signing in…")
                chooseShown = null // a choose that comes again is put up again
            }
            is PhoneRadio.SignInShows.Choose -> {
                signInButton.isEnabled = false
                setSignInNote("Choose an Account")
                if (chooseShown != s) { chooseShown = s; chooseAccount(s.accounts) }
            }
        }
    }

    private fun setSignInNote(text: String?) {
        signInNote.text = text ?: ""
        signInNote.visibility = if (text != null) View.VISIBLE else View.GONE
    }

    /** The `choose` answer's Account names as a plain list (docs/client-behaviour.md "Signing in"). */
    private fun chooseAccount(accounts: List<RadioLink.Account>) {
        AlertDialog.Builder(this)
            .setTitle("Choose an Account")
            .setItems(accounts.map { it.name }.toTypedArray()) { _, i -> radio.choose(accounts[i]) }
            .setOnCancelListener { radio.dontChoose() }
            .setNegativeButton("Cancel") { _, _ -> radio.dontChoose() }
            .show()
    }

    /**
     * Access's sign-in in a Custom Tab: the browser's own sheet, with its cookies and password
     * manager, never a WebView. Opened with the Custom Tabs extra itself, so no library is
     * needed; a browser without Custom Tabs opens it as an ordinary page.
     */
    override fun openBrowser(url: String): Boolean = try {
        startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)).putExtras(Bundle().apply { putBinder(CUSTOM_TAB_SESSION, null) }))
        true
    } catch (e: ActivityNotFoundException) {
        Log.w(TAG, "No browser for the sign-in: ${e.message}")
        false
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
                val c = radio.client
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
            addView(buildPairingBox(), FrameLayout.LayoutParams(full, wrap))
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

    /**
     * The pairing screen (#429) with the sign-in beneath it (#435): the Pairing code stays first,
     * then "Or sign in, if an Admin has added you", a name for the Radio (the phone's model to
     * start with, #427) and **Sign in**. Signed in with no Channels, its line and **Sign out**
     * take the code's place.
     */
    private fun buildPairingBox(): LinearLayout {
        val wrap = LinearLayout.LayoutParams.WRAP_CONTENT
        val full = LinearLayout.LayoutParams.MATCH_PARENT
        val white = RadioState.WHITE
        val faint = (white and 0x00FFFFFF) or (0xCC shl 24)
        fun button(label: String, onTap: () -> Unit) = Button(this).apply {
            text = label
            typeface = Typeface.DEFAULT_BOLD
            setTextColor(RadioState.WHITE)
            minHeight = dp(56)
            background = GradientDrawable().apply { cornerRadius = dp(28).toFloat(); setColor(RadioState.TALK_BUTTON) }
            stateListAnimator = null
            setOnClickListener { onTap() }
        }
        emptyText = TextView(this).apply {
            textSize = 22f
            typeface = Typeface.DEFAULT_BOLD
            setTextColor(white)
            gravity = Gravity.CENTER
            setPadding(dp(8), dp(48), dp(8), 0)
        }
        emptyNote = TextView(this).apply {
            text = "Pop's Radio looks again every 15 seconds."
            textSize = 15f
            setTextColor(faint)
            gravity = Gravity.CENTER
        }
        emptySignOut = button("Sign out") { confirmSignOut() }
        nameField = EditText(this).apply {
            setText(Build.MODEL)
            hint = "Name for this Radio"
            contentDescription = "Name for this Radio"
            isSingleLine = true
            filters = arrayOf(InputFilter.LengthFilter(32))
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_CAP_WORDS
            setTextColor(white)
            setHintTextColor(faint)
            minHeight = dp(48)
        }
        signInButton = button("Sign in") {
            nameField.clearFocus()
            radio.signIn(nameField.text.toString())
        }
        signInNote = TextView(this).apply {
            textSize = 15f
            setTextColor(white)
            gravity = Gravity.CENTER
            visibility = View.GONE
        }
        signInBox = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(16), dp(8), dp(16), dp(24))
            addView(TextView(context).apply {
                text = SignIn.OR_SIGN_IN
                textSize = 16f
                setTextColor(faint)
                gravity = Gravity.CENTER
            }, LinearLayout.LayoutParams(full, wrap))
            addView(TextView(context).apply {
                text = "Name for this Radio"
                textSize = 13f
                setTextColor(faint)
            }, LinearLayout.LayoutParams(full, wrap).apply { topMargin = dp(12) })
            addView(nameField, LinearLayout.LayoutParams(full, wrap))
            addView(signInButton, LinearLayout.LayoutParams(full, wrap).apply { topMargin = dp(8) })
            addView(signInNote, LinearLayout.LayoutParams(full, wrap).apply { topMargin = dp(8) })
        }
        return LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(PAIRING_COLOUR)
            addView(pairing, LinearLayout.LayoutParams(full, wrap))
            addView(emptyText, LinearLayout.LayoutParams(full, wrap))
            addView(emptyNote, LinearLayout.LayoutParams(full, wrap).apply { topMargin = dp(12) })
            addView(emptySignOut, LinearLayout.LayoutParams(full, wrap).apply { setMargins(dp(16), dp(32), dp(16), dp(16)) })
            addView(signInBox, LinearLayout.LayoutParams(full, wrap))
        }
    }

    /** Sign out asks once (docs/client-behaviour.md "Signing in"). */
    private fun confirmSignOut() {
        AlertDialog.Builder(this)
            .setTitle("Sign out?")
            .setMessage(SignIn.SIGN_OUT_ASK)
            .setPositiveButton("Sign out") { _, _ -> radio.signOut() }
            .setNegativeButton("Cancel", null)
            .show()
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
                mayBeSwipe = !r.contains(ev.rawX.toInt(), ev.rawY.toInt()) && !radio.pairing
            }
            MotionEvent.ACTION_UP -> if (mayBeSwipe) {
                mayBeSwipe = false
                val step = swipe.step(ev.rawX - downX, ev.rawY - downY)
                if (step != null && !radio.buttonDown) {
                    // The views see it end as a cancel, so a swipe across the Channel name isn't a tap.
                    val cancel = MotionEvent.obtain(ev).apply { action = MotionEvent.ACTION_CANCEL }
                    super.dispatchTouchEvent(cancel)
                    cancel.recycle()
                    radio.changeChannel(step, "Swipe")
                    return true
                }
            }
        }
        return super.dispatchTouchEvent(ev)
    }

    /** The whole Channel list, the one it's on ticked, to pick from; and Leave. */
    private fun pickChannel() {
        val channels = radio.channels
        if (channels.isEmpty() || radio.buttonDown) return
        val names = channels.map { (if (it.ref == radio.ref) "✓ " else "    ") + "#${it.name}" }.toTypedArray()
        val signedIn = radio.signedIn
        AlertDialog.Builder(this)
            .apply {
                if (signedIn == null) setTitle("Channels")
                else setCustomTitle(TextView(context).apply {
                    // While signed in, the Radio's settings say who and where (#435).
                    text = SpannableStringBuilder("Channels\n").apply {
                        setSpan(RelativeSizeSpan(1.3f), 0, length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
                        setSpan(StyleSpan(Typeface.BOLD), 0, length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
                        append(SignIn.signedInLine(signedIn))
                    }
                    textSize = 15f
                    setPadding(dp(24), dp(20), dp(24), dp(8))
                })
            }
            .setItems(names) { _, i -> radio.pick(channels[i].ref) }
            .setNeutralButton("Leave") { _, _ -> radio.leave() }
            .apply { if (signedIn != null) setNegativeButton("Sign out") { _, _ -> confirmSignOut() } }
            .show()
    }

    // The talk button.

    private fun pressed() {
        if (radio.buttonDown) return
        // Closed, a press only buzzes and checks again (#465): it needn't ask for the microphone.
        if (!radio.mayTalk() && !radio.isClosed) { askForMicrophone(); return }
        radio.pressed()
    }

    private fun released() = radio.released()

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

    /**
     * Android 13's notification permission, asked for once, the first time it's on a Channel:
     * without it the notification that keeps it on the Channel isn't shown (#430).
     */
    private fun askForNotifications() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) return
        if (checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED) return
        val prefs = getSharedPreferences("radio", MODE_PRIVATE)
        if (prefs.getBoolean(ASKED_NOTIFY, false)) return
        prefs.edit().putBoolean(ASKED_NOTIFY, true).apply()
        requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), NOTIFY_REQUEST)
    }

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
        val granted = grantResults.firstOrNull() == PackageManager.PERMISSION_GRANTED
        when (requestCode) {
            MIC_REQUEST -> {
                Log.i(TAG, "Microphone ${if (granted) "allowed" else "refused"}")
                if (granted) RadioService.micAllowed(this) // the service may now say it uses the microphone
                radio.dropNote = null
                setNote(if (granted) "Hold the button to talk" else "Talking needs the microphone")
            }
            NOTIFY_REQUEST -> Log.i(TAG, "Notifications ${if (granted) "allowed" else "refused"}")
        }
    }

    // Drawing.

    private fun show(state: RadioState) {
        val changed = state != shown
        val inkChanged = shown?.ink != state.ink
        shown = state
        word.text = state.word
        if (pairingScroll.visibility != View.VISIBLE) frame.setBackgroundColor(state.colour)
        root.setBackgroundColor(state.colour)
        val who = if (state.namesTalker) radio.talkerName else null
        talkerLine.text = who ?: ""
        talkerLine.visibility = if (who != null) View.VISIBLE else View.GONE
        val channel = radio.channel
        channelName.text = if (channel.isEmpty()) "" else "#$channel ▾"
        channelName.contentDescription = if (channel.isEmpty()) null else "Channel $channel. Tap for your Channels"
        val names = radio.whosOn.lines()
        whoIsOn.text = if (names.isEmpty()) "" else "${names.size} on: ${names.joinToString(", ")}"
        // Why it's off the Channel stays up while it is; any other note goes with the state.
        when {
            state == RadioState.CONNECTING -> setNote(radio.dropNote)
            state == RadioState.NOT_CONNECTED -> setNote("Press again once connected")
            changed -> setNote(null)
        }
        // A Turn keeps the screen on, as the R1 stays bright while busy.
        if (state in PhoneRadio.BUSY) window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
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
        val c = radio.client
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

    /** The list again, the closed or paused line where the newest sits: at most 21 short rows. */
    private fun showTranscripts() {
        transcriptRows.removeAllViews()
        drawnOn = LocalDate.now()
        lineShows = radio.steadyLine()
        lineShows?.let { transcriptRows.addView(steadyRow(it)) }
        radio.transcripts.items.forEachIndexed { i, t -> transcriptRows.addView(transcriptRow(t, newest = i == 0)) }
        transcriptScroll.visibility = if (radio.transcripts.items.isEmpty() && lineShows == null) View.GONE else View.VISIBLE
    }

    /** The closed or paused line: plain, in the older Transcripts' ink, with no colour of its own. */
    private fun steadyRow(line: String) = TextView(this).apply {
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
            append(t.line(radio.known))
            setSpan(StyleSpan(Typeface.BOLD), from, from + t.name(radio.known).length + 1, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        }
        textSize = if (newest) 20f else 16f
        setTextColor(if (newest) ink() else ink(0xCC))
        setPadding(0, if (newest) dp(4) else dp(10), dp(8), 0)
    }

    private val tick = object : Runnable {
        override fun run() {
            showMode()
            // Past midnight ("Yesterday 7:51"), or the closed or paused line came or went (#465, #371).
            if (drawnOn != LocalDate.now() || radio.steadyLine() != lineShows) showTranscripts()
            ticker.postDelayed(this, 1_000)
        }
    }

    companion object {
        const val MIC_REQUEST = 1
        const val NOTIFY_REQUEST = 2
        const val ASKED_MIC = "asked_mic"
        const val ASKED_NOTIFY = "asked_notify"
        val PAIRING_COLOUR = 0xFF222222.toInt()
        /** The Custom Tabs protocol's session extra: present, even null, opens the page as a Custom Tab. */
        const val CUSTOM_TAB_SESSION = "android.support.customtabs.extra.SESSION"
        const val TAG = PhoneRadio.TAG
    }
}
