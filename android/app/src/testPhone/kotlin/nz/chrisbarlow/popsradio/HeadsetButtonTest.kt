package nz.chrisbarlow.popsradio

import android.view.KeyEvent
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** A headset's media button is the talk button, press to talk and press again to end (#430). */
class HeadsetButtonTest {
    private fun down(key: Int, repeat: Int = 0) = HeadsetButton.of(key, KeyEvent.ACTION_DOWN, repeat)

    @Test fun aWiredHeadsetsButtonToggles() = assertEquals(HeadsetButton.Press.TOGGLE, down(KeyEvent.KEYCODE_HEADSETHOOK))

    @Test fun aBluetoothHeadsetsPlayPauseToggles() = assertEquals(HeadsetButton.Press.TOGGLE, down(KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE))

    // Some headsets send play and pause by turns, guessing what's playing: either one toggles.
    @Test fun playOrPauseToggles() {
        assertEquals(HeadsetButton.Press.TOGGLE, down(KeyEvent.KEYCODE_MEDIA_PLAY))
        assertEquals(HeadsetButton.Press.TOGGLE, down(KeyEvent.KEYCODE_MEDIA_PAUSE))
    }

    @Test fun stopOnlyEnds() = assertEquals(HeadsetButton.Press.END, down(KeyEvent.KEYCODE_MEDIA_STOP))

    @Test fun onlyTheFirstDownCounts() {
        assertNull(HeadsetButton.of(KeyEvent.KEYCODE_HEADSETHOOK, KeyEvent.ACTION_UP, 0))
        assertNull(down(KeyEvent.KEYCODE_HEADSETHOOK, repeat = 1)) // held: one press, not many
    }

    @Test fun otherKeysAreNotTheTalkButton() {
        assertNull(down(KeyEvent.KEYCODE_MEDIA_NEXT))
        assertNull(down(KeyEvent.KEYCODE_VOLUME_UP))
    }
}
