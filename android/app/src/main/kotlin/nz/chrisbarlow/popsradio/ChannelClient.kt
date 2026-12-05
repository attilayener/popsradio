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
import java.util.concurrent.TimeUnit
import kotlin.random.Random

/**
 * One connection to one Channel, Overline v1 (docs/protocol.md), joined by its reference
 * and signed with the Radio key through [link] (#208, RFC 0004). The name others see is the
 * Radio's, from its record, so it isn't sent.
 *
 * It has no audio code. The Talker's audio comes from [source], and heard audio goes
 * to [sink] (the audio seam, AudioSeam.kt). [Events] callbacks run on the main thread;
 * sink calls run on the network thread, in wire order.
 */
class ChannelClient(
    private val link: RadioLink,
    private val token: String,
    /** The Channel's reference, from the Channel list. */
    val ref: String,
    /** Its Channel name, for the log: an Admin may rename it while the R1 is on it. Main thread. */
    var label: String,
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
        /** The Account's Transcripts were paused, or resumed early (#371); [paused] has it now. */
        fun onPaused()
        /**
         * The Radio's Channel list needs fetching again (#208): a `channels` message, or the
         * service closed this Channel because an Admin archived or deleted it.
         */
        fun onListChanged(why: String)
        /** The join, or a Turn's Transcript, was refused in a way reconnecting won't mend. The join's refusal stops the client. */
        fun onRefused(r: ChannelPlan.Refused, why: String)
        /**
         * The Account is closed (RFC 0008): closed with `closed`, or a 423 on the join or a
         * Transcript. Check again in [retryMs], never sooner. The join's and the close's stop the client.
         */
        fun onAccountClosed(retryMs: Long, why: String)
    }

    /** The Channel's Transcribe / Private mode, from `joined` and `private` (#124). Main thread only. */
    val mode = ChannelMode()

    /** Whether the Account's Transcripts are paused, from `paused` and /transcribe's 429 (#371). Main thread only. */
    val paused = TranscriptsPaused()

    /** Now by the service's clock, which `paused`'s `resumes` is in: ours plus the offset from the last `Date` (RFC 0003). */
    fun serviceNow() = System.currentTimeMillis() + link.offset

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
     * Private at any moment while it was held (#124, docs/protocol.md "Private"), or the
     * Account's Transcripts are paused (#371). The service sends its words back to
     * everyone as `transcript` ("Transcripts"). A Turn refused because they're paused is
     * never sent again.
     */
    private fun transcribe(t: OwnTurnCollector.Turn) {
        if (!mode.mayTranscribe()) {
            Log.i(TAG, "Not transcribing our Turn ${t.spurt}: the Channel is Private")
            return
        }
        if (paused.paused(serviceNow())) {
            Log.i(TAG, "Not transcribing our Turn ${t.spurt}: the Account's Transcripts are paused")
            return
        }
        Thread {
            try {
                // By reference, signed over the WAV (#208). TEMPORARY(hack day): the shared test token too.
                val post = { Transcriber.post(link.transcribeUrl(token, ref, t.who, t.spurt, t.wav), t.wav) }
                val words = try {
                    post()
                } catch (e: Transcriber.Refused) {
                    if (!e.clock) throw e
                    // RFC 0003 "Clocks": take the service's time from this answer and try once more, signed afresh.
                    link.learnDate(e.date)
                    post()
                }
                Log.i(TAG, "Transcribed our Turn ${t.spurt} (${"%.1f".format(t.seconds)} s): $words")
            } catch (e: Transcriber.Refused) {
                Log.w(TAG, "Transcribing our Turn ${t.spurt} was refused: ${e.message}")
                val resumes = e.resumes
                val r = ChannelPlan.refused(e.status)
                val closedMs = e.closedMs
                if (resumes != null) {
                    // 429 Transcripts paused (#371): this Turn has no Transcript, and isn't sent again.
                    main.post { if (running) { paused.update(TranscriptsPaused.Update(resumes)); events.onPaused() } }
                } else if (closedMs != null) {
                    // 423 Account closed (RFC 0008): the connection goes too, with `closed`.
                    main.post { if (running) events.onAccountClosed(closedMs, "Transcript refused: the Account is closed") }
                } else if (r != ChannelPlan.Refused.RECONNECT) {
                    main.post { if (running) events.onRefused(r, "Transcript refused (${e.message})") }
                }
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

    /** Whether it's still trying to be on the Channel: false once stopped, or refused for good. */
    val live get() = running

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
        Log.i(TAG, "Connecting to #$label by reference $ref")
        events.onConnecting()
        // Signed afresh for every try: a new nonce, by the service's clock as last seen.
        // TEMPORARY(hack day): the shared test token, inside the signed query.
        val url = link.joinUrl(ref, token)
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
            when (val answer = Subprotocol.check(response.header(Subprotocol.HEADER))) {
                is Subprotocol.Answer.Fail -> {
                    // Fail the connection (RFC 6455 4.1, protocol.md "When they disagree"): not connected.
                    Log.w(TAG, "Subprotocol: ${answer.why}; failing the connection")
                    webSocket.cancel()
                    scheduleReconnect("bad subprotocol")
                }
                is Subprotocol.Answer.Agreed -> {
                    agreed = answer
                    Log.i(TAG, "Subprotocol: offered ${Subprotocol.OFFER}, the service answered ${answer.subprotocol ?: "nothing"}")
                    main.removeCallbacks(ping)
                    main.postDelayed(ping, PING_MS)
                }
            }
        }.let { }

        // A socket that's been replaced or stopped may still deliver a message or two:
        // only the current socket is listened to.

        override fun onMessage(webSocket: WebSocket, text: String) {
            if (webSocket !== socket) return
            val m = try { JSONObject(text) } catch (e: Exception) { return }
            // The sink hears about Turns here, on the network thread, in order with the Frames.
            when (m.optString("t")) {
                "talking" -> Members.who(m)?.let(sink::talking) // without a `who`, handle ignores it too
                "end" -> Members.who(m)?.let(sink::ended)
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
            if (webSocket !== socket) return@post
            when (ChannelPlan.closed(reason)) {
                // An Admin archived or deleted the Channel (#208): the Channel list says where next.
                ChannelPlan.Closed.FETCH_LIST -> {
                    giveUp("#$label was $reason")
                    events.onListChanged("#$label was $reason")
                }
                // The Account is closed (RFC 0008). A close carries no Retry-After: a minute.
                ChannelPlan.Closed.ACCOUNT_CLOSED -> {
                    giveUp("the Account is closed")
                    events.onAccountClosed(ChannelPlan.closedWait(null), "closed with `closed`")
                }
                ChannelPlan.Closed.RECONNECT -> scheduleReconnect("closed ($code)")
            }
        }.let { }

        override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
            // Read here, on OkHttp's thread: the refusal's plain-text line and its Date.
            val words = response?.let { runCatching { it.body.string().trim().take(80) }.getOrNull() }
            val date = response?.header("Date")
            val retryAfter = response?.header("Retry-After")
            main.post {
                if (webSocket !== socket) return@post
                link.learnDate(date) // after a 401 Clock, the next try signs by the service's clock
                val status = response?.code
                val why = status?.let { "HTTP $it" + if (words.isNullOrEmpty()) "" else " $words" } ?: (t.message ?: t.javaClass.simpleName)
                when (val r = ChannelPlan.refused(status)) {
                    ChannelPlan.Refused.RECONNECT -> scheduleReconnect(why)
                    // 423 Account closed (RFC 0008): wait Retry-After, not a backoff join.
                    ChannelPlan.Refused.ACCOUNT_CLOSED -> {
                        giveUp("join refused: $why")
                        events.onAccountClosed(ChannelPlan.closedWait(retryAfter), "join refused: $why")
                    }
                    else -> {
                        giveUp("join refused: $why")
                        events.onRefused(r, why)
                    }
                }
            }
        }
    }

    /** Off the Channel for good, since reconnecting won't help: the Channel list decides what next. */
    private fun giveUp(why: String) {
        running = false
        scheduleReconnect(why) // tidies the Turn and the timers away; with running false it doesn't reconnect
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
                Log.i(TAG, "Joined #$label as id $you, Overline v$v")
                turn.you = you
                val members = Members.joined(m)
                val listed = m.optJSONArray("members")?.length() ?: 0
                if (members.size < listed) Log.w(TAG, "joined: read ${members.size} Members from $listed entries; the others aren't {id, name} or repeat an id")
                mode.joined(ChannelMode.fromJoined(m))
                paused.joined() // if the Account is still paused, a `paused` follows `transcripts`
                events.onJoined(you, members, Members.talking(m))
            }
            "member" -> Members.member(m)?.let { events.onMember(it.id, it.name, it.present) }
                ?: ignored(m, "without an integer id, a string name and a boolean present")
            "granted" -> if (turn.granted()) {
                main.removeCallbacks(frameTick)
                main.postDelayed(frameTick, FrameHeader.FRAME_MS)
                events.onGranted()
            }
            "denied" -> {
                val who = Members.who(m) ?: return ignored(m, "without an integer who")
                turn.denied()
                Log.d(TAG, "denied: $framesSent Frames sent, the Pre-roll thrown away")
                events.onDenied(who)
            }
            "talking" -> events.onTalking(Members.who(m) ?: return ignored(m, "without an integer who"))
            "transcript" -> Transcript.from(m)?.let { events.onTranscript(it) }
            "transcripts" -> Transcript.list(m)?.let { events.onTranscripts(it) }
            "private" -> ChannelMode.Flip.from(m)?.let {
                mode.flipped(it, SystemClock.elapsedRealtime())
                Log.i(TAG, it.line)
                events.onPrivate(it)
            }
            "paused" -> TranscriptsPaused.message(m)?.let {
                paused.update(it)
                Log.i(TAG, if (it.resumes != null) "The Account's Transcripts are paused until ${it.resumes}" else "The Account's Transcripts resumed")
                events.onPaused()
            }
            "channels" -> events.onListChanged("the Channel list changed") // RFC 0004: fetch it again
            "end" -> {
                val who = Members.who(m) ?: return ignored(m, "without an integer who")
                if (who == you) {
                    turn.endedByService()
                    own.ended() // ended by the service; after our own `end` nothing is left
                }
                events.onEnd(who, m.optString("reason"))
            }
            else -> Unit // unknown types are ignored, so later versions can add them
        }
    }

    /** A message missing a field it needs: a service fault, logged and otherwise ignored, like an unknown `t`. */
    private fun ignored(m: JSONObject, why: String) { Log.w(TAG, "Ignored a ${m.optString("t")} $why: $m") }

    companion object {
        const val TAG = "PopsChannel"
        const val PING_MS = 30_000L
        const val PONG_TIMEOUT_MS = 10_000L
    }
}
