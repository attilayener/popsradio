package nz.chrisbarlow.popsradio

import android.view.KeyEvent

/**
 * A wired or Bluetooth headset's button as the talk button (#430), from the media button keys
 * the [RadioService]'s MediaSession is sent. A press toggles, as [TalkToggle]: a headset
 * button can't reliably be held, since many send their key only when it comes up.
 */
object HeadsetButton {
    enum class Press { TOGGLE, END }

    /** What a media key does, or null if it isn't the talk button or isn't a new press. */
    fun of(keyCode: Int, action: Int, repeatCount: Int): Press? {
        if (action != KeyEvent.ACTION_DOWN || repeatCount != 0) return null
        return when (keyCode) {
            // A wired headset's one button; a Bluetooth one's play/pause. Some headsets send
            // play and pause by turns, guessing what's playing, so either one toggles too.
            KeyEvent.KEYCODE_HEADSETHOOK, KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE,
            KeyEvent.KEYCODE_MEDIA_PLAY, KeyEvent.KEYCODE_MEDIA_PAUSE -> Press.TOGGLE
            KeyEvent.KEYCODE_MEDIA_STOP -> Press.END
            else -> null
        }
    }
}
