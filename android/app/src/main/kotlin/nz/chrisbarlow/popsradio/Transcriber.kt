package nz.chrisbarlow.popsradio

import java.net.HttpURLConnection
import java.net.URL

/**
 * Sends this R1's own Turn as a WAV to the Channel service's /transcribe (Workers AI
 * Whisper, #52), naming the Channel, `who` and `spurt`, so the service sends its words to
 * every Member as a `transcript` (#99, docs/protocol.md "Transcripts"). [post] blocks:
 * call it off the main thread.
 */
object Transcriber {
    /** The words in an answer like {"text": " Hello. "}, trimmed; "" if there are none. */
    fun text(json: String): String {
        val m = Regex("\"text\"\\s*:\\s*\"((?:[^\"\\\\]|\\\\.)*)\"").find(json) ?: return ""
        return m.groupValues[1].replace("\\\"", "\"").replace("\\n", " ").replace("\\\\", "\\").trim()
    }

    /** A non-200 answer, with its [status] and its error's words. */
    class Refused(val status: Int, words: String) : RuntimeException("HTTP $status $words".trim())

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
            if (c.responseCode != 200) throw Refused(c.responseCode, runCatching { c.errorStream?.bufferedReader()?.readText()?.trim()?.take(80) }.getOrNull() ?: "")
            return text(c.inputStream.bufferedReader().readText())
        } finally {
            c.disconnect()
        }
    }
}
