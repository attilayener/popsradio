package nz.chrisbarlow.popsradio

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.graphics.drawable.Icon
import android.media.session.MediaSession
import android.media.session.PlaybackState
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import android.util.Log
import android.view.KeyEvent

/**
 * Keeps the phone on its Channel with the screen off or the app in the background (#430). The
 * [PhoneRadio] holds the Channel connection; this foreground service is what lets it run:
 * - a foreground service typed "microphone" (once the microphone is allowed) and
 *   "mediaPlayback", as Android 14 and later want, so heard Turns play and a press can talk;
 * - its ongoing notification, naming the Channel and the Talker, with Talk (press, then press
 *   again to end) and Leave;
 * - a MediaSession, so a wired or Bluetooth headset's button talks ([HeadsetButton]);
 * - a partial wake lock, so pings and heard Turns keep flowing with the CPU otherwise asleep.
 *   (Not the R1's low-latency Wi-Fi lock: Android holds that only for an app in front with
 *   the screen on.)
 *
 * It runs only while the Radio is on a Channel: [PhoneRadio] starts it when it joins and stops
 * it when the person leaves or there's no Channel to be on. When the Account is closed (RFC
 * 0008, #465) it lets go on its own, and leaves its notification behind saying CLOSED.
 */
class RadioService : Service() {
    private lateinit var radio: PhoneRadio
    private lateinit var cpu: PowerManager.WakeLock
    private lateinit var session: MediaSession
    private var said: RadioNotification? = null
    private var types = 0
    /** The Account closed and it let go: nothing more to say. */
    private var letGo = false
    private val changed: () -> Unit = { update() }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        running = true
        leftBehind = false // its own notification takes the CLOSED one's place
        radio = PhoneRadio.get(this)
        getSystemService(NotificationManager::class.java)
            .createNotificationChannel(NotificationChannel(NOTIFICATION_CHANNEL_ID, "On the Channel", NotificationManager.IMPORTANCE_LOW))
        foreground()
        val pm = getSystemService(PowerManager::class.java)
        cpu = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "popsradio:channel").apply { setReferenceCounted(false); acquire() }
        session = MediaSession(this, "PopsRadio").apply {
            setCallback(object : MediaSession.Callback() {
                override fun onMediaButtonEvent(i: Intent): Boolean {
                    val e = keyEvent(i) ?: return false
                    when (HeadsetButton.of(e.keyCode, e.action, e.repeatCount)) {
                        HeadsetButton.Press.TOGGLE -> { foreground(); radio.toggle("Headset button") }
                        HeadsetButton.Press.END -> radio.endToggle("Headset button")
                        null -> return HeadsetButton.isTalkKey(e.keyCode) // a key's up, or a held key's repeat: ours, but nothing to do
                    }
                    return true
                }
            })
            // Playing, so Android sends this session the media buttons while nothing else plays.
            // A music app that starts playing after it takes them back (a person's check, #430).
            setPlaybackState(
                PlaybackState.Builder()
                    .setActions(PlaybackState.ACTION_PLAY_PAUSE or PlaybackState.ACTION_PLAY or PlaybackState.ACTION_PAUSE or PlaybackState.ACTION_STOP)
                    .setState(PlaybackState.STATE_PLAYING, PlaybackState.PLAYBACK_POSITION_UNKNOWN, 1f)
                    .build(),
            )
            isActive = true
        }
        radio.watch(changed)
        Log.i(TAG, "Radio service: on, ${typeNames()}")
        update() // the Account may have closed since it was started (#465)
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            TALK -> { foreground(); radio.toggle("Notification") }
            LEAVE -> radio.leave()
            MIC -> { foreground(); Log.i(TAG, "Radio service: ${typeNames()}") } // the microphone was allowed: add its type
        }
        // Never left running with nothing to do, and never brought back by Android on its own:
        // a phone back on the Channel is a person opening the app.
        if (radio.client == null) stopSelf()
        return START_NOT_STICKY
    }

    override fun onDestroy() {
        radio.unwatch(changed)
        session.release()
        if (cpu.isHeld) cpu.release()
        running = false
        Log.i(TAG, "Radio service: off")
        super.onDestroy()
    }

    /**
     * Foreground, typed for what it may do now: the microphone only once it's allowed (Android
     * 14). Checked again at each press, in case it was allowed in Settings since.
     */
    private fun foreground() {
        val mic = checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED
        val want = ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK or (if (mic) ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE else 0)
        if (want == types) return
        val n = notification(radio.notification())
        types = try {
            startForeground(NOTIFICATION, n, want)
            want
        } catch (e: SecurityException) {
            // The microphone's type needs the app in front when it's added; playback alone will do.
            Log.w(TAG, "Foreground with the microphone refused: ${e.message}")
            startForeground(NOTIFICATION, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK)
            ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK
        }
    }

    private fun typeNames() = listOfNotNull(
        "microphone".takeIf { types and ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE != 0 },
        "mediaPlayback".takeIf { types and ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK != 0 },
    ).joinToString("|")

    /** The Radio changed: say so in the notification, if what it says changed. */
    private fun update() {
        if (letGo) return
        val now = radio.notification()
        if (now.closed) { closed(now); return }
        if (now == said) return
        Log.i(TAG, "Notification: ${now.title}, ${now.text} [${now.talk}] [Leave]")
        getSystemService(NotificationManager::class.java).notify(NOTIFICATION, notification(now))
    }

    /**
     * The Account is closed (RFC 0008, #465): off the Channel for what may be days, so it lets go
     * of the foreground, the wake lock and the media session. Its notification stays, saying
     * CLOSED, until the Radio is back on its Channel (when the service starts again and takes it
     * over), the person leaves, or it's swiped away. No sound: the notification channel has none.
     */
    private fun closed(n: RadioNotification) {
        letGo = true
        leftBehind = true
        Log.i(TAG, "Notification: ${n.title}, ${n.text}, and the service lets go")
        getSystemService(NotificationManager::class.java).notify(NOTIFICATION, notification(n))
        stopForeground(STOP_FOREGROUND_DETACH)
        stopSelf()
    }

    private fun notification(n: RadioNotification): Notification {
        said = n
        val open = PendingIntent.getActivity(this, 0, Intent(this, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE)
        fun action(icon: Int, title: String, what: String) = Notification.Action.Builder(
            Icon.createWithResource(this, icon), title,
            PendingIntent.getService(this, what.hashCode(), Intent(this, RadioService::class.java).setAction(what), PendingIntent.FLAG_IMMUTABLE),
        ).build()
        val b = Notification.Builder(this, NOTIFICATION_CHANNEL_ID)
            .setSmallIcon(android.R.drawable.ic_btn_speak_now)
            .setContentTitle(n.title)
            .setContentText(n.text)
            .setContentIntent(open)
            .setOngoing(!n.closed)
            .setOnlyAlertOnce(true)
            .setCategory(Notification.CATEGORY_SERVICE)
        // Closed, there's nothing to press: a tap opens the app, which checks again when it may.
        if (!n.closed) {
            b.addAction(action(android.R.drawable.ic_btn_speak_now, n.talk, TALK))
            b.addAction(action(android.R.drawable.ic_menu_close_clear_cancel, "Leave", LEAVE))
        }
        // Shown at once, not after Android 12's 10 s wait for a short-lived service.
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) b.setForegroundServiceBehavior(Notification.FOREGROUND_SERVICE_IMMEDIATE)
        return b.build()
    }

    companion object {
        const val TAG = "PopsService"
        private const val NOTIFICATION = 1
        private const val NOTIFICATION_CHANNEL_ID = "on-channel"
        private const val TALK = "nz.chrisbarlow.popsradio.TALK"
        private const val LEAVE = "nz.chrisbarlow.popsradio.LEAVE"
        private const val MIC = "nz.chrisbarlow.popsradio.MIC"

        /** Running now. Main thread. */
        @Volatile var running = false
            private set

        /** On a Channel: start it, unless it's running. Called with the app in front. */
        fun start(context: Context) {
            if (running) return
            try {
                context.startForegroundService(Intent(context, RadioService::class.java))
            } catch (e: IllegalStateException) { // Android 12's ForegroundServiceStartNotAllowedException
                Log.w(TAG, "Couldn't stay on the Channel in the background: ${e.message}")
            }
        }

        /** Off the Channel: nothing for it to do. */
        fun stop(context: Context) {
            if (running) context.stopService(Intent(context, RadioService::class.java))
        }

        /** Takes away the CLOSED notification a closed Account left (#465): the person left, or it's no longer closed and on no Channel. */
        fun clearClosed(context: Context) {
            if (!leftBehind) return
            leftBehind = false
            context.getSystemService(NotificationManager::class.java).cancel(NOTIFICATION)
        }

        /** A CLOSED notification is left behind, with the service let go (#465). Main thread. */
        private var leftBehind = false

        /** The microphone was just allowed: the service may now say it uses it. */
        fun micAllowed(context: Context) {
            if (running) context.startService(Intent(context, RadioService::class.java).setAction(MIC))
        }

        @Suppress("DEPRECATION")
        private fun keyEvent(i: Intent): KeyEvent? =
            if (Build.VERSION.SDK_INT >= 33) i.getParcelableExtra(Intent.EXTRA_KEY_EVENT, KeyEvent::class.java)
            else i.getParcelableExtra(Intent.EXTRA_KEY_EVENT)
    }
}
