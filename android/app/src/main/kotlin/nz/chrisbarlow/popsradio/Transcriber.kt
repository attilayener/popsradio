package nz.chrisbarlow.popsradio

import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder

/**
 * Sends a heard Turn's WAV to the Channel service's /transcribe (Workers AI Whisper, #52)
 * and gives back its words (#99). [post] blocks: call it off the main thread.
 */
object Transcriber {
    /** The /transcribe address next to the Channel's: wss becomes https, ws becomes http. */
    fun url(serviceUrl: String, token: String): String =
        serviceUrl.trimEnd('/').replaceFirst(Regex("^ws"), "http") +
            // TEMPORARY(hack day): the shared test token, as on the Channel route.
            "/transcribe?token=" + URLEncoder.encode(token, "UTF-8")

    /** The words in an answer like {"text": " Hello. "}, trimmed; "" if there are none. */
    fun text(json: String): String {
        val m = Regex("\"text\"\\s*:\\s*\"((?:[^\"\\\\]|\\\\.)*)\"").find(json) ?: return ""
        return m.groupValues[1].replace("\\\"", "\"").replace("\\n", " ").replace("\\\\", "\\").trim()
    }

    /** POSTs [wav] and returns the words. Throws on a network error or a non-200 answer. */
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
            if (c.responseCode != 200) throw RuntimeException("HTTP ${c.responseCode}")
            return text(c.inputStream.bufferedReader().readText())
        } finally {
            c.disconnect()
        }
    }
}
