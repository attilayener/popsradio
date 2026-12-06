package nz.chrisbarlow.popsradio

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** Reading the side button straight from its input device while the screen sleeps (#97). */
class SideButtonTest {
    @Test fun findsTheButtonsDeviceByName() {
        val p = """
            add device 1: /dev/input/event4
              name:     "mt63xx-accdet Headset"
            add device 3: /dev/input/event1
              name:     "mtk-pmic-keys"
            add device 4: /dev/input/event0
              bus:      0019
              name:     "mtk-kpd"
            add device 5: /dev/input/event2
              name:     "och1970_holl_key"
        """.trimIndent()
        assertEquals("/dev/input/event0", SideButton.devicePath(p))
    }

    @Test fun noDeviceNoPath() {
        assertNull(SideButton.devicePath("add device 1: /dev/input/event4\n  name:     \"mtk-tpd\""))
    }

    /** One arm64 `struct input_event`: 16 bytes of time, then type, code and value, little-endian. */
    private fun ev(type: Int, code: Int, value: Int) =
        java.nio.ByteBuffer.allocate(SideButton.EVENT_BYTES).order(java.nio.ByteOrder.LITTLE_ENDIAN)
            .putLong(1_733_000_000L).putLong(123_456L).putShort(type.toShort()).putShort(code.toShort()).putInt(value).array()

    @Test fun theEventsOwnTimeInMilliseconds() {
        assertEquals(1_733_000_000_123L, SideButton.timeMs(ev(1, 116, 1)))
    }

    @Test fun theScreenClockKnowsWhetherItSleptAtAMoment() {
        val c = SideButton.ScreenClock(asleepNow = false, now = 1_000)
        assertEquals(false, c.asleepAt(1_500))
        c.off(2_000)
        assertEquals(true, c.asleepAt(2_500))
        // The press wakes the screen a few ms before we read it: still asleep at the press.
        c.on(3_010)
        assertEquals(true, c.asleepAt(3_000))
        assertEquals(false, c.asleepAt(3_020))
        assertEquals(true, SideButton.ScreenClock(asleepNow = true, now = 5_000).asleepAt(5_001))
    }

    @Test fun key116DownAndUp() {
        assertEquals(true, SideButton.parse(ev(1, 116, 1)))
        assertEquals(false, SideButton.parse(ev(1, 116, 0)))
    }

    @Test fun repeatsSyncsAndOtherKeysAreIgnored() {
        assertNull(SideButton.parse(ev(1, 116, 2))) // auto-repeat
        assertNull(SideButton.parse(ev(0, 0, 0))) // sync
        assertNull(SideButton.parse(ev(1, 114, 1))) // volume down
        assertNull(SideButton.parse(ByteArray(10))) // short read
    }

    @Test fun onlyAPressThatFindsTheScreenAsleepIsOurs() {
        // Awake, the app gets F9 as a key, or another app (Zello) has it.
        val b = SideButton.Gate()
        assertEquals(null, b.on(down = true, asleep = false))
        assertEquals(null, b.on(down = false, asleep = false))
        // Asleep: the press is ours, and so is its release, whatever the screen does meanwhile.
        assertEquals(true, b.on(down = true, asleep = true))
        assertEquals(false, b.on(down = false, asleep = false))
        // A release with no press of ours is not ours.
        assertEquals(null, b.on(down = false, asleep = true))
    }
}
