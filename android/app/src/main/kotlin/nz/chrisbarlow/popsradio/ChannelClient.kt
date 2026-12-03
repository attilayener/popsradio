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
import java.util.concurrent.TimeUnit
import kotlin.random.Random

/**
 * One connection to one Channel, protocol v0.1 (docs/protocol.md).
 *
 * It has no audio code. The Talker's audio comes from [source], and heard audio goes
 * to [sink] (the audio seam, AudioSeam.kt). [Events] callbacks run on the main thread;
 * sink calls run on the network thread, in wire order.
 */
class ChannelClient(
    private val baseUrl: String,
    private val token: String,
    private val channel: String,
    private val name: String,
    private val events: Events,
    source: FrameSource,
    private val sink: FrameSink,
) {
    interface Events {
        fun onConnecting()
        fun onDisconnected(why: String)
        fun onJoined(you: Int, members: Map<Int, String>, talking: Int?)
        fun onMember(id: Int, name: String, present: Boolean)
        /** Our Turn is live: `granted` while the button is still down. */
        fun onGranted()
        fun onDenied(who: Int)
        fun onTalking(who: Int)
        fun onEnd(who: Int, reason: String)
    }

    private val main = Handler(Looper.getMainLooper())
    private val http = OkHttpClient.Builder().readTimeout(0, TimeUnit.MILLISECONDS).build()
    private var socket: WebSocket? = null
    private var running = false
    private var backoffMs = 1_000L
    private var you = 0

    private val turn = TurnSender(source, object : TurnSender.Out {
        override fun floor() = send(JSONObject().put("t", "floor"))
        override fun end() = send(JSONObject().put("t", "end"))
        override fun frame(bytes: ByteArray) { socket?.send(bytes.toByteString()) }
    })

    val connected get() = you != 0

    fun start() {
        running = true
        connect()
    }

    fun stop() {
        running = false
        turn.reset()
        sink.close()
        main.removeCallbacksAndMessages(null)
        socket?.close(1000, "bye")
        socket = null
    }

    /** Talk button down: start the source (Pre-roll) and ask for the Floor. */
    fun talkDown() {
        if (!connected) return
        turn.down()
    }

    /** Talk button up: the rest of the Turn's audio goes, then `end`. */
    fun talkUp() {
        turn.up()
    }

    /** While sending: every 20 ms, send what the source has ready. */
    private val frameTick = object : Runnable {
        override fun run() {
            turn.tick()
            if (turn.state == TurnSender.State.SENDING) main.postDelayed(this, FrameHeader.FRAME_MS)
        }
    }

    private fun connect() {
        if (!running) return
        events.onConnecting()
        val url = "$baseUrl/channel/$channel/ws?token=${enc(token)}&name=${enc(name)}"
        socket = http.newWebSocket(Request.Builder().url(url).build(), Listener())
    }

    private fun scheduleReconnect(why: String) {
        turn.reset()
        sink.stop()
        main.removeCallbacks(frameTick)
        socket = null
        you = 0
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

        override fun onMessage(webSocket: WebSocket, text: String) {
            val m = try { JSONObject(text) } catch (e: Exception) { return }
            // The sink hears about Turns here, on the network thread, in order with the Frames.
            when (m.optString("t")) {
                "talking" -> sink.talking(m.optInt("who"))
                "end" -> sink.ended(m.optInt("who"))
            }
            main.post { handle(m) }
        }

        override fun onMessage(webSocket: WebSocket, bytes: ByteString) {
            val frame = bytes.toByteArray()
            val header = FrameHeader.read(frame) ?: return
            sink.frame(header, frame.copyOfRange(FrameHeader.BYTES, frame.size))
        }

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

    private fun handle(m: JSONObject) {
        when (m.optString("t")) {
            "pong" -> main.removeCallbacks(pongMissed)
            "joined" -> {
                you = m.optInt("you")
                turn.you = you
                val members = mutableMapOf<Int, String>()
                val arr = m.optJSONArray("members")
                for (i in 0 until (arr?.length() ?: 0)) arr!!.getJSONObject(i).let { members[it.getInt("id")] = it.getString("name") }
                events.onJoined(you, members, if (m.isNull("talking")) null else m.optInt("talking"))
            }
            "member" -> events.onMember(m.optInt("id"), m.optString("name"), m.optBoolean("present"))
            "granted" -> if (turn.granted()) {
                main.removeCallbacks(frameTick)
                main.postDelayed(frameTick, FrameHeader.FRAME_MS)
                events.onGranted()
            }
            "denied" -> { turn.denied(); events.onDenied(m.optInt("who")) }
            "talking" -> events.onTalking(m.optInt("who"))
            "end" -> {
                if (m.optInt("who") == you) turn.endedByService()
                events.onEnd(m.optInt("who"), m.optString("reason"))
            }
            else -> Unit // unknown types are ignored, so later versions can add them
        }
    }

    private fun enc(s: String) = URLEncoder.encode(s, "UTF-8")

    companion object {
        const val PING_MS = 30_000L
        const val PONG_TIMEOUT_MS = 10_000L
    }
}
