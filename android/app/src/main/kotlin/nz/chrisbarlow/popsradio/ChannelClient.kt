package nz.chrisbarlow.popsradio

import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.util.Log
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
 * One connection to one Channel, Overline v1 (docs/protocol.md).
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
    private val source: FrameSource,
    private val sink: FrameSink,
) {
    interface Events {
        fun onConnecting()
        fun onDisconnected(why: String)
        /** Joined: [mode] has the Channel's Transcribe / Private mode now (#124). */
        fun onJoined(you: Int, members: Map<Int, String>, talking: Int?)
        fun onMember(id: Int, name: String, present: Boolean)
        /** Our Turn is live: `granted` while the button is still down. */
        fun onGranted()
        fun onDenied(who: Int)
        fun onTalking(who: Int)
        fun onEnd(who: Int, reason: String)
        /** The words of someone's Turn, our own included (`transcript`, #99). */
        fun onTranscript(t: Transcript)
        /** The Channel's recent Transcripts, oldest first, straight after each `joined` (`transcripts`, #120). */
        fun onTranscripts(list: List<Transcript>)
        /** Someone flipped the Channel's Transcribe / Private switch (#124); [mode] has the new mode. */
        fun onPrivate(f: ChannelMode.Flip)
    }

    /** The Channel's Transcribe / Private mode, from `joined` and `private` (#124). Main thread only. */
    val mode = ChannelMode()

    private val main = Handler(Looper.getMainLooper())
    private val http = OkHttpClient.Builder().readTimeout(0, TimeUnit.MILLISECONDS).build()
    @Volatile private var socket: WebSocket? = null
    private var running = false
    private var backoffMs = 1_000L
    private var you = 0
    /** What the 101 said about the subprotocol (#151), checked against `joined`'s `v`. */
    private var agreed: Subprotocol.Answer = Subprotocol.check(null)

    private var framesSent = 0 // in this Turn, for the log

    // What TurnSender sends passes through [own] on its way out, which keeps our Turn for
    // its Transcript (#99) and hands it to [transcribe] when the Turn ends.
    private val own = OwnTurnCollector(object : TurnSender.Out {
        override fun floor() { framesSent = 0; mode.turnStarted(); Log.d(TAG, "→ floor"); send(JSONObject().put("t", "floor")) }
        override fun end() { Log.d(TAG, "→ end, after $framesSent Frames"); send(JSONObject().put("t", "end")) }
        override fun frame(bytes: ByteArray, pcm: ByteArray) { framesSent++; socket?.send(bytes.toByteString()) }
    }) { transcribe(it) }

    private val turn = TurnSender(source, own)

    /**
     * Our Turn ended: POST it to /transcribe on its own thread, unless the Channel was
     * Private at any moment while it was held (#124, docs/protocol.md "Private"). The
     * service sends its words back to everyone as `transcript` ("Transcripts").
     */
    private fun transcribe(t: OwnTurnCollector.Turn) {
        if (!mode.mayTranscribe()) {
            Log.i(TAG, "Not transcribing our Turn ${t.spurt}: the Channel is Private")
            return
        }
        // TEMPORARY(hack day): the shared test token, as on the Channel route.
        val url = Transcriber.url(baseUrl, token, channel, t.who, t.spurt)
        Thread {
            try {
                val words = Transcriber.post(url, t.wav)
                Log.i(TAG, "Transcribed our Turn ${t.spurt} (${"%.1f".format(t.seconds)} s): $words")
            } catch (e: Exception) {
                Log.w(TAG, "Transcribing our Turn ${t.spurt} failed: ${e.message}")
            }
        }.start()
    }

    val connected get() = you != 0

    fun start() {
        running = true
        source.open()
        connect()
    }

    fun stop() {
        running = false
        turn.reset()
        own.reset()
        source.close()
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

    /** The Transcribe / Private switch (#124): ask for [private]. The mode changes when the service's `private` comes back. */
    fun setPrivate(private: Boolean) {
        Log.i(TAG, "→ private $private")
        send(JSONObject().put("t", "private").put("on", private))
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
        Log.i(TAG, "Connecting to #$channel as $name")
        events.onConnecting()
        val url = "$baseUrl/channel/$channel/ws?token=${enc(token)}&name=${enc(name)}"
        // RFC 0001: offer overline.v1. OkHttp sends the header but doesn't check the answer, so onOpen does.
        val request = Request.Builder().url(url).header(Subprotocol.HEADER, Subprotocol.OFFER).build()
        socket = http.newWebSocket(request, Listener())
    }

    private fun scheduleReconnect(why: String) {
        turn.reset()
        own.reset()
        sink.stop()
        main.removeCallbacks(frameTick)
        main.removeCallbacks(ping); main.removeCallbacks(pongMissed) // the old socket's, so they can't touch the next
        socket = null
        you = 0
        Log.i(TAG, "Disconnected: $why")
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
            if (webSocket !== socket) return@post
            val answer = Subprotocol.check(response.header(Subprotocol.HEADER))
            if (answer is Subprotocol.Answer.Fail) {
                // Fail the connection (RFC 6455 4.1, protocol.md "When they disagree"): not connected.
                Log.w(TAG, "Subprotocol: ${answer.why}; failing the connection")
                webSocket.cancel()
                scheduleReconnect("bad subprotocol")
                return@post
            }
            agreed = answer
            Log.i(TAG, "Subprotocol: offered ${Subprotocol.OFFER}, the service answered ${(answer as Subprotocol.Answer.Agreed).subprotocol ?: "nothing"}")
            main.removeCallbacks(ping)
            main.postDelayed(ping, PING_MS)
        }.let { }

        // A socket that's been replaced or stopped may still deliver a message or two:
        // only the current socket is listened to.

        override fun onMessage(webSocket: WebSocket, text: String) {
            if (webSocket !== socket) return
            val m = try { JSONObject(text) } catch (e: Exception) { return }
            // The sink hears about Turns here, on the network thread, in order with the Frames.
            when (m.optString("t")) {
                "talking" -> sink.talking(m.optInt("who"))
                "end" -> sink.ended(m.optInt("who"))
            }
            main.post { if (webSocket === socket) handle(m) }
        }

        override fun onMessage(webSocket: WebSocket, bytes: ByteString) {
            if (webSocket !== socket) return
            val frame = bytes.toByteArray()
            val header = FrameHeader.read(frame) ?: return
            sink.frame(header, frame.copyOfRange(FrameHeader.BYTES, frame.size))
        }

        override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
            webSocket.close(1000, null)
        }

        // scheduleReconnect clears the ping timers; a replaced socket's late close leaves the new one's alone.
        override fun onClosed(webSocket: WebSocket, code: Int, reason: String) = main.post {
            if (webSocket === socket) scheduleReconnect("closed ($code)")
        }.let { }

        override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) = main.post {
            val why = response?.code?.let { "HTTP $it" } ?: (t.message ?: t.javaClass.simpleName)
            if (webSocket === socket) scheduleReconnect(why)
        }.let { }
    }

    private fun handle(m: JSONObject) {
        if (m.optString("t") != "pong") Log.d(TAG, "← $m")
        when (m.optString("t")) {
            "pong" -> main.removeCallbacks(pongMissed)
            "joined" -> {
                val v = if (m.has("v")) m.optInt("v") else null
                Subprotocol.checkJoined(agreed, v)?.let { why ->
                    // A service fault, not something to work round (protocol.md "When they disagree").
                    Log.w(TAG, "Protocol error: $why; closing with ${Subprotocol.PROTOCOL_ERROR}")
                    socket?.close(Subprotocol.PROTOCOL_ERROR, "version mismatch")
                    scheduleReconnect("protocol error")
                    return
                }
                backoffMs = 1_000L // only a good join resets the backoff, so a faulty service isn't hammered
                you = m.optInt("you")
                Log.i(TAG, "Joined #$channel as id $you, Overline v$v")
                turn.you = you
                val members = mutableMapOf<Int, String>()
                val arr = m.optJSONArray("members")
                for (i in 0 until (arr?.length() ?: 0)) arr!!.getJSONObject(i).let { members[it.getInt("id")] = it.getString("name") }
                mode.joined(ChannelMode.fromJoined(m))
                events.onJoined(you, members, if (m.isNull("talking")) null else m.optInt("talking"))
            }
            "member" -> events.onMember(m.optInt("id"), m.optString("name"), m.optBoolean("present"))
            "granted" -> if (turn.granted()) {
                main.removeCallbacks(frameTick)
                main.postDelayed(frameTick, FrameHeader.FRAME_MS)
                events.onGranted()
            }
            "denied" -> {
                turn.denied()
                Log.d(TAG, "denied: $framesSent Frames sent, the Pre-roll thrown away")
                events.onDenied(m.optInt("who"))
            }
            "talking" -> events.onTalking(m.optInt("who"))
            "transcript" -> Transcript.from(m)?.let { events.onTranscript(it) }
            "transcripts" -> Transcript.list(m)?.let { events.onTranscripts(it) }
            "private" -> ChannelMode.Flip.from(m)?.let {
                mode.flipped(it, SystemClock.elapsedRealtime())
                Log.i(TAG, it.line)
                events.onPrivate(it)
            }
            "end" -> {
                if (m.optInt("who") == you) {
                    turn.endedByService()
                    own.ended() // ended by the service; after our own `end` nothing is left
                }
                events.onEnd(m.optInt("who"), m.optString("reason"))
            }
            else -> Unit // unknown types are ignored, so later versions can add them
        }
    }

    private fun enc(s: String) = URLEncoder.encode(s, "UTF-8")

    companion object {
        const val TAG = "PopsChannel"
        const val PING_MS = 30_000L
        const val PONG_TIMEOUT_MS = 10_000L
    }
}
