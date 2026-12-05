package nz.chrisbarlow.popsradio

/**
 * What the [RadioService]'s ongoing notification says (#430): the Channel, the Talker or who's
 * on, and its Talk action's label, "End" while this phone is talking or asking to.
 */
data class RadioNotification(val title: String, val text: String, val talk: String) {
    companion object {
        fun of(channel: String, state: RadioState?, talker: String?, on: Int): RadioNotification {
            val who = talker ?: "Someone"
            val text = when (state) {
                null, RadioState.CONNECTING -> "Connecting…"
                RadioState.NOT_CONNECTED -> "Not connected"
                RadioState.CLOSED -> "The Account is closed"
                RadioState.READY -> "$on on"
                RadioState.ASKING -> "Asking for the Floor…"
                RadioState.TALKING -> "You're talking"
                RadioState.WAIT -> "Wait: $who is talking"
                RadioState.LISTENING -> "$who is talking"
            }
            val ending = state == RadioState.ASKING || state == RadioState.TALKING || state == RadioState.WAIT
            return RadioNotification(
                title = if (channel.isEmpty()) "Pop's Radio" else "#$channel",
                text = text,
                talk = if (ending) "End" else "Talk",
            )
        }
    }
}
