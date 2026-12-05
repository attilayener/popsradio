package nz.chrisbarlow.popsradio

import java.net.HttpURLConnection
import java.net.URL

/**
 * Sends this R1's own Turn as a WAV to the Channel service's /transcribe (Workers AI
 * Whisper, #52), naming the Channel by its reference, `who` and `spurt`, signed (#208),
 * so the service sends its words to every Member as a `transcript` (#99,
 * docs/protocol.md "Transcripts"). [post] blocks: call it off the main thread.
 */
object Transcriber {
    /** The words in an answer like {"text": " Hello. "}, trimmed; "" if there are none. */
    fun text(json: String): String {
        val m = Regex("\"text\"\\s*:\\s*\"((?:[^\"\\\\]|\\\\.)*)\"").find(json) ?: return ""
        return m.groupValues[1].replace("\\\"", "\"").replace("\\n", " ").replace("\\\\", "\\").trim()
    }

    /** A non-200 answer, with its [status], its error's [words] and its `Date`. */
    class Refused(
        val status: Int,
        val words: String,
        val date: String?,
        body: String? = null,
        retryAfter: String? = null,
    ) : RuntimeException("HTTP $status $words".trim()) {
        /** 401 Clock: the R1's clock is more than 5 minutes out by the service's (the spec writes `Clock`, the service `clock`). */
        val clock get() = status == 401 && words.lowercase().contains("clock")

        /** A 429 `Transcripts paused` (#371): when they resume, by the service's clock. Null for any other refusal. */
        val resumes: Long? = TranscriptsPaused.refused(status, body)

        /** A 423 `Account closed` (RFC 0008): how long to wait before checking again. Null for any other refusal. */
        val closedMs: Long? = if (status == 423) ChannelPlan.closedWait(retryAfter) else null
    }

    /** POSTs [wav] to [url], signed by reference (#208), and returns the words. Throws [Refused] on a non-200 answer, or on a network error. */
    fun post(url: String, wav: ByteArray): String {
        val c = URL(url).openConnection() as HttpURLConnection
        try {
            c.requestMethod = "POST"
            c.doOutput = true
            c.connectTimeout = 10_000
            c.readTimeout = 30_000
            c.setRequestProperty("Content-Type", "audio/wav")
            c.setFixedLengthStreamingMode(wav.size)
            c.outputStream.use { it.write(wav) }
            if (c.responseCode != 200) {
                val body = runCatching { c.errorStream?.bufferedReader()?.readText()?.trim() }.getOrNull()
                throw Refused(c.responseCode, body?.take(80) ?: "", c.getHeaderField("Date"), body, c.getHeaderField("Retry-After"))
            }
            return text(c.inputStream.bufferedReader().readText())
        } finally {
            c.disconnect()
        }
    }
}
