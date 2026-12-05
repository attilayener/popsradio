package nz.chrisbarlow.popsradio

import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import java.util.concurrent.TimeUnit

/**
 * The HTTP under [RadioLink], through OkHttp. Blocking. A POST's body is JSON unless the
 * headers give another `Content-Type`. [followRedirects] false, for the phone's sign-in
 * (#435): a provider's redirect to its login page is an answer to see, not to follow.
 */
class OkHttpLink(followRedirects: Boolean = true) : RadioLink.Http {
    private val http = OkHttpClient.Builder().connectTimeout(10, TimeUnit.SECONDS).readTimeout(15, TimeUnit.SECONDS)
        .followRedirects(followRedirects).followSslRedirects(followRedirects).build()

    override fun request(method: String, url: String, body: ByteArray?, headers: Map<String, String>): RadioLink.HttpAnswer {
        val b = Request.Builder().url(url)
        headers.forEach { (k, v) -> b.header(k, v) }
        val type = headers.entries.firstOrNull { it.key.equals("Content-Type", ignoreCase = true) }?.value?.toMediaType()
        b.method(method, body?.toRequestBody(type ?: if (method == "POST") JSON else null))
        http.newCall(b.build()).execute().use { r ->
            return RadioLink.HttpAnswer(r.code, r.body.string(), r.headers.associate { (k, v) -> k.lowercase() to v })
        }
    }

    private companion object {
        val JSON = "application/json".toMediaType()
    }
}
