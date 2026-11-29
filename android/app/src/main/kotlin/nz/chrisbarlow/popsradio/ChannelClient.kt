package nz.chrisbarlow.popsradio

import android.os.Handler
import android.os.Looper
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okio.ByteString
import okio.ByteString.Companion.toByteString
import org.json.JSONObject
import java.net.URLEncoder
import java.nio.ByteBuffer
import java.util.concurrent.TimeUnit
import kotlin.random.Random

/**
 * One connection to one channel, protocol v0.1 (docs/protocol.md).
 *
 * Every callback runs on the main thread. Skeleton scope: control messages,
 * keep-alive, reconnecting, and silent 20 ms frames while talking. Real audio
 * capture and playback come on the hack day.
 */
class ChannelClient(
    private val baseUrl: String,
    private val token: String,
    private val channel: String,
    private val name: String,
    private val events: Events,
) {
    interface Events {
        fun onConnecting()
        fun onDisconnected(why: String)
        fun onJoined(you: Int, members: Map<Int, String>, talking: Int?)
        fun onMember(id: Int, name: String, present: Boolean)
        fun onGranted()
        fun onDenied(who: Int)
        fun onTalking(who: Int)
        fun onEnd(who: Int, reason: String)
        fun onFrame(sender: Int, spurt: Int, seq: Int, bytes: Int)
    }

    private val main = Handler(Looper.getMainLooper())
    private val http = OkHttpClient.Builder().readTimeout(0, TimeUnit.MILLISECONDS).build()
    private var socket: WebSocket? = null
    private var running = false
    private var backoffMs = 1_000L
    private var you = 0

    // Turn state for outgoing frames.
    private var spurt = -1
    private var seq = 0
    private var sending = false

    fun start() {
        running = true
        connect()
    }

    fun stop() {
        running = false
        stopFrames()
        main.removeCallbacksAndMessages(null)
        socket?.close(1000, "bye")
        socket = null
    }

    /** Talk button down. */
    fun requestFloor() {
        spurt = (spurt + 1) and 0xffff // one more each time we send floor
        seq = 0
        send(JSONObject().put("t", "floor"))
    }

    /** Talk button up: stop sending, then end. */
    fun endTurn() {
        stopFrames()
        send(JSONObject().put("t", "end"))
    }

    /** Called once granted: send a silent frame every 20 ms until the button comes up. */
    fun startFrames() {
        if (sending) return
        sending = true
        main.post(frameTick)
    }

    private fun stopFrames() {
        sending = false
        main.removeCallbacks(frameTick)
    }

    private val frameTick = object : Runnable {
        override fun run() {
            if (!sending) return
            val frame = ByteBuffer.allocate(HEADER_BYTES + PCM_BYTES) // big-endian; audio stays zero
            frame.put(VERSION.toByte()).put(CODEC_PCM.toByte())
                .putShort(you.toShort()).putShort(spurt.toShort()).putShort(seq.toShort())
            socket?.send(frame.array().toByteString())
            seq = (seq + 1) and 0xffff
            main.postDelayed(this, FRAME_MS)
        }
    }

    private fun connect() {
        if (!running) return
        events.onConnecting()
        val url = "$baseUrl/channel/$channel/ws?token=${enc(token)}&name=${enc(name)}"
        socket = http.newWebSocket(Request.Builder().url(url).build(), Listener())
    }

    private fun scheduleReconnect(why: String) {
        stopFrames()
        socket = null
        events.onDisconnected(why)
        if (!running) return
        // 1 s, doubling to 30 s, plus up to 1 s of jitter (protocol: Reconnecting).
        val delay = backoffMs + Random.nextLong(0, 1_000)
        backoffMs = (backoffMs * 2).coerceAtMost(30_000)
        main.postDelayed({ connect() }, delay)
    }

    private val ping = object : Runnable {
        override fun run() {
            send(JSONObject().put("t", "ping"))
            main.postDelayed(pongMissed, PONG_TIMEOUT_MS)
            main.postDelayed(this, PING_MS)
        }
    }

    private val pongMissed = Runnable { socket?.cancel() } // treat the link as down

    private fun send(msg: JSONObject) {
        // Exactly {"t":"ping"} so the service's automatic reply answers without waking the channel.
        socket?.send(if (msg.optString("t") == "ping" && msg.length() == 1) """{"t":"ping"}""" else msg.toString())
    }

    private inner class Listener : WebSocketListener() {
        override fun onOpen(webSocket: WebSocket, response: Response) = main.post {
            backoffMs = 1_000L
            main.removeCallbacks(ping)
            main.postDelayed(ping, PING_MS)
        }.let { }

        override fun onMessage(webSocket: WebSocket, text: String) = main.post { handle(text) }.let { }

        override fun onMessage(webSocket: WebSocket, bytes: ByteString) = main.post {
            if (bytes.size < HEADER_BYTES || bytes[0].toInt() != VERSION) return@post
            val b = bytes.asByteBuffer()
            events.onFrame(b.getShort(2).toInt() and 0xffff, b.getShort(4).toInt() and 0xffff,
                b.getShort(6).toInt() and 0xffff, bytes.size)
        }.let { }

        override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
            webSocket.close(1000, null)
        }

        override fun onClosed(webSocket: WebSocket, code: Int, reason: String) = main.post {
            main.removeCallbacks(ping); main.removeCallbacks(pongMissed)
            if (webSocket === socket) scheduleReconnect("closed ($code)")
        }.let { }

        override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) = main.post {
            main.removeCallbacks(ping); main.removeCallbacks(pongMissed)
            val why = response?.code?.let { "HTTP $it" } ?: (t.message ?: t.javaClass.simpleName)
            if (webSocket === socket) scheduleReconnect(why)
        }.let { }
    }

    private fun handle(text: String) {
        val m = try { JSONObject(text) } catch (e: Exception) { return }
        when (m.optString("t")) {
            "pong" -> main.removeCallbacks(pongMissed)
            "joined" -> {
                you = m.optInt("you")
                val members = mutableMapOf<Int, String>()
                val arr = m.optJSONArray("members")
                for (i in 0 until (arr?.length() ?: 0)) arr!!.getJSONObject(i).let { members[it.getInt("id")] = it.getString("name") }
                events.onJoined(you, members, if (m.isNull("talking")) null else m.optInt("talking"))
            }
            "member" -> events.onMember(m.optInt("id"), m.optString("name"), m.optBoolean("present"))
            "granted" -> events.onGranted()
            "denied" -> events.onDenied(m.optInt("who"))
            "talking" -> events.onTalking(m.optInt("who"))
            "end" -> {
                if (m.optInt("who") == you) stopFrames()
                events.onEnd(m.optInt("who"), m.optString("reason"))
            }
            else -> Unit // unknown types are ignored, so later versions can add them
        }
    }

    private fun enc(s: String) = URLEncoder.encode(s, "UTF-8")

    companion object {
        const val VERSION = 1
        const val CODEC_PCM = 0
        const val HEADER_BYTES = 8
        const val PCM_BYTES = 640 // 20 ms of 16 kHz mono 16-bit
        const val FRAME_MS = 20L
        const val PING_MS = 30_000L
        const val PONG_TIMEOUT_MS = 10_000L
    }
}
