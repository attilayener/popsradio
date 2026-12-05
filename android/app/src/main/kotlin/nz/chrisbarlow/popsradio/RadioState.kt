package nz.chrisbarlow.popsradio

/** The amber, outside the enum, which can't read its own companion while its entries are made. */
private const val AMBER_ARGB = 0xFFC77C02.toInt()

/**
 * The radio screen's states, each with its word and colours, as decided on #112
 * (docs/client-behaviour.md "The same on every Radio"). Shared by the R1 and the phone (#429);
 * iOS's RadioState is the same table. Colours are ARGB, so plain Kotlin tests can read them.
 * White on the amber is only about 3:1, so NOT CONNECTED and WAIT take [dark] text.
 */
enum class RadioState(val word: String, val colour: Int, val dark: Boolean = false) {
    CONNECTING("CONNECTING", 0xFF555555.toInt()),
    NOT_CONNECTED("NOT CONNECTED", AMBER_ARGB, dark = true),
    READY("READY", 0xFF4A4A4A.toInt()),
    /** Button down, waiting for `granted`. */
    ASKING("…", 0xFF6A6A6A.toInt()),
    TALKING("TALKING", 0xFFC62828.toInt()),
    /** Denied, until the button comes up or the Turn ends. */
    WAIT("WAIT", AMBER_ARGB, dark = true),
    LISTENING("LISTENING", 0xFF2E7D32.toInt()),
    /** The Account is closed (RFC 0008): CONNECTING's grey, so nobody waits for a connection that won't come. */
    CLOSED("CLOSED", 0xFF555555.toInt());

    /** The text colour on this state's background. */
    val ink get() = if (dark) DARK_TEXT else WHITE

    /** LISTENING and WAIT name the Talker on their own line. */
    val namesTalker get() = this == LISTENING || this == WAIT

    companion object {
        /** NOT CONNECTED and WAIT's amber, with [DARK_TEXT] on it. */
        const val AMBER = AMBER_ARGB
        const val DARK_TEXT = 0xFF1C1C1C.toInt()
        const val WHITE = 0xFFFFFFFF.toInt()
        /** The talk button, on every client, labelled HOLD TO TALK. */
        const val TALK_BUTTON = 0xFFE86A1C.toInt()
        /** The Private chip's fill, as talk.html's PRIVATE marker (#125). */
        const val PRIVATE_CHIP = 0xFF6A1B9A.toInt()

        /**
         * The state to show, or null to keep the screen as it is (a short drop, [OnChannel]).
         * Off the Channel comes first; on it, the Floor's: WAIT after `denied`, TALKING once
         * `granted`, … while [asking] (the button down), LISTENING while someone else talks.
         */
        fun of(shows: OnChannel.Shows, asking: Boolean, waiting: Boolean, talker: Int?, you: Int): RadioState? = when (shows) {
            OnChannel.Shows.KEEP -> null
            OnChannel.Shows.CONNECTING -> CONNECTING
            OnChannel.Shows.NOT_CONNECTED -> NOT_CONNECTED
            OnChannel.Shows.CLOSED -> CLOSED
            OnChannel.Shows.CHANNEL -> when {
                waiting -> WAIT
                talker != null && talker == you -> TALKING
                asking -> ASKING
                talker != null -> LISTENING
                else -> READY
            }
        }
    }
}
