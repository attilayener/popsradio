package nz.chrisbarlow.popsradio

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.ServiceInfo
import android.net.wifi.WifiManager
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import android.util.Log

/**
 * Keeps the radio on the Channel while the screen sleeps (#97). The Channel connection,
 * microphone and playback stay in the radio screen's process; this foreground service is what
 * Android needs to let them run with the screen off:
 * - the notification Android requires, typed "microphone" so capture may continue;
 * - a partial wake lock, so pings and heard Turns keep flowing with the CPU otherwise asleep;
 * - the low-latency Wi-Fi lock (from #45): without it, after 20 s or so of quiet the R1's Wi-Fi
 *   sometimes held messages for about 5 s;
 * - [SideButton], so a press on a sleeping R1 wakes it and starts talking in one go.
 */
class RadioService : Service() {
    private lateinit var cpu: PowerManager.WakeLock
    private lateinit var wifi: WifiManager.WifiLock
    private lateinit var sideButton: SideButton
    private lateinit var screenOnOff: BroadcastReceiver
    private val main = Handler(Looper.getMainLooper())

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        startForeground(NOTIFICATION, notification(), ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE)
        val pm = getSystemService(PowerManager::class.java)
        cpu = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "popsradio:channel").apply { setReferenceCounted(false); acquire() }
        wifi = getSystemService(WifiManager::class.java)
            .createWifiLock(WifiManager.WIFI_MODE_FULL_LOW_LATENCY, "popsradio:radio")
            .apply { setReferenceCounted(false); acquire() }
        val clock = SideButton.ScreenClock(asleepNow = !pm.isInteractive, now = System.currentTimeMillis())
        screenOnOff = object : BroadcastReceiver() {
            override fun onReceive(c: Context, i: Intent) {
                if (i.action == Intent.ACTION_SCREEN_OFF) clock.off(System.currentTimeMillis())
                else clock.on(System.currentTimeMillis())
            }
        }
        registerReceiver(screenOnOff, IntentFilter().apply { addAction(Intent.ACTION_SCREEN_OFF); addAction(Intent.ACTION_SCREEN_ON) })
        sideButton = SideButton(asleepAt = clock::asleepAt) { down ->
            Log.i(TAG, "Side button ${if (down) "down" else "up"} while asleep")
            if (down) wakeScreen(this)
            main.post { button?.invoke(down) }
        }.also { it.start() }
        Log.i(TAG, "Radio service: on")
    }

    override fun onDestroy() {
        sideButton.stop()
        unregisterReceiver(screenOnOff)
        if (wifi.isHeld) wifi.release()
        if (cpu.isHeld) cpu.release()
        Log.i(TAG, "Radio service: off")
        super.onDestroy()
    }

    private fun notification(): Notification {
        val nm = getSystemService(NotificationManager::class.java)
        nm.createNotificationChannel(NotificationChannel(NOTIFICATION_CHANNEL_ID, "Radio on", NotificationManager.IMPORTANCE_LOW))
        val open = PendingIntent.getActivity(
            this, 0, Intent(this, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE,
        )
        return Notification.Builder(this, NOTIFICATION_CHANNEL_ID)
            .setSmallIcon(android.R.drawable.ic_btn_speak_now)
            .setContentTitle("Pop's Radio is on")
            .setContentText("Listening on the Channel")
            .setContentIntent(open)
            .setOngoing(true)
            .build()
    }

    companion object {
        const val TAG = "PopsService"
        private const val NOTIFICATION = 1
        private const val NOTIFICATION_CHANNEL_ID = "radio"
        /** How long the screen stays lit after [wakeScreen], before the normal timeout takes over. */
        private const val WAKE_MS = 5_000L

        /** The radio screen's side button handler for presses that found the screen asleep. Main thread. */
        @Volatile var button: ((down: Boolean) -> Unit)? = null

        /** Turns the screen on, for a heard Turn or a press. Nothing happens if it's already on. */
        @Suppress("DEPRECATION") // ACQUIRE_CAUSES_WAKEUP has no replacement for a service
        fun wakeScreen(context: Context) {
            val pm = context.getSystemService(PowerManager::class.java)
            if (pm.isInteractive) return
            Log.i(TAG, "Waking the screen")
            pm.newWakeLock(
                PowerManager.SCREEN_BRIGHT_WAKE_LOCK or PowerManager.ACQUIRE_CAUSES_WAKEUP or PowerManager.ON_AFTER_RELEASE,
                "popsradio:wake",
            ).acquire(WAKE_MS)
        }
    }
}
