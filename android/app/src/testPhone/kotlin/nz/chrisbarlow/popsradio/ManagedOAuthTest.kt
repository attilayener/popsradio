package nz.chrisbarlow.popsradio

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import java.io.IOException
import java.net.URLDecoder

/**
 * Cloudflare Access's Managed OAuth, as #319 found it (#435): discovery from the sign-in URL's
 * 401, dynamic registration as a public client, the authorization-code flow with PKCE S256,
 * the redirect back to the app, and the code swapped for a token. Against a stand-in Access.
 */
class ManagedOAuthTest {
    private val signInUrl = "https://site/radio/sign-in"
    private val resourceDoc = "https://site/.well-known/cloudflare-access-protected-resource/radio/sign-in"
    private val issuer = "https://team.cloudflareaccess.com"

    /** Access, played: answers by URL, and keeps what was asked. */
    private class Access(val routes: Map<String, RadioLink.HttpAnswer>) : RadioLink.Http {
        val asked = mutableListOf<Triple<String, String, Map<String, String>>>()
        val bodies = mutableListOf<String?>()
        override fun request(method: String, url: String, body: ByteArray?, headers: Map<String, String>): RadioLink.HttpAnswer {
            asked += Triple(method, url, headers)
            bodies += body?.toString(Charsets.UTF_8)
            return routes[url.substringBefore('?')] ?: throw IOException("no route to $url")
        }
    }

    private fun answer(status: Int, body: String = "", vararg headers: Pair<String, String>) =
        RadioLink.HttpAnswer(status, body, headers.associate { it.first.lowercase() to it.second })

    private val metadata = """{"issuer":"$issuer",
        "authorization_endpoint":"$issuer/cdn-cgi/access/oauth/authorization",
        "token_endpoint":"$issuer/cdn-cgi/access/oauth/token",
        "registration_endpoint":"$issuer/cdn-cgi/access/oauth/registration",
        "revocation_endpoint":"$issuer/cdn-cgi/access/oauth/revoke",
        "code_challenge_methods_supported":["S256"],
        "token_endpoint_auth_methods_supported":["none","client_secret_basic"]}"""

    private fun access(vararg more: Pair<String, RadioLink.HttpAnswer>) = Access(mapOf(
        signInUrl to answer(401, "", "WWW-Authenticate" to """Bearer realm="OAuth", error="invalid_token", error_description="Missing token", resource_metadata="$resourceDoc""""),
        resourceDoc to answer(200, """{"resource":"$signInUrl","authorization_servers":["$issuer"]}"""),
        "$issuer/.well-known/oauth-authorization-server" to answer(200, metadata),
    ) + more)

    private fun query(url: String) = url.substringAfter('?').split('&').associate {
        val (k, v) = it.split('=', limit = 2)
        k to URLDecoder.decode(v, "UTF-8")
    }

    @Test fun discoveryFollowsThe401sResourceMetadataToTheAuthorizationServer() {
        val a = access()
        val s = ManagedOAuth(a).discover(signInUrl)
        assertEquals(ManagedOAuth.Server(
            resource = signInUrl,
            authorize = "$issuer/cdn-cgi/access/oauth/authorization",
            token = "$issuer/cdn-cgi/access/oauth/token",
            register = "$issuer/cdn-cgi/access/oauth/registration",
            revoke = "$issuer/cdn-cgi/access/oauth/revoke",
        ), s)
        assertEquals(listOf("GET $signInUrl", "GET $resourceDoc", "GET $issuer/.well-known/oauth-authorization-server"), a.asked.map { "${it.first} ${it.second}" })
        assertEquals("application/json", a.asked[0].third["Accept"])
    }

    @Test fun theWwwAuthenticateParameterIsFoundAmongTheOthers() {
        assertEquals("https://x/y", ManagedOAuth.resourceMetadata("""Bearer realm="OAuth", resource_metadata="https://x/y", error="invalid_token""""))
        assertNull(ManagedOAuth.resourceMetadata("""Bearer realm="OAuth""""))
        assertNull(ManagedOAuth.resourceMetadata(null))
    }

    @Test fun withoutAChallengeDiscoveryIsAProblem() {
        val a = Access(mapOf(signInUrl to answer(302, "", "Location" to "/cdn-cgi/access/login")))
        try {
            ManagedOAuth(a).discover(signInUrl); fail("discovered nothing")
        } catch (e: IOException) {
            assertTrue(e.message, e.message!!.contains("sign-in"))
        }
    }

    @Test fun aServerWithoutS256IsRefused() {
        val a = access("$issuer/.well-known/oauth-authorization-server" to answer(200, metadata.replace("\"S256\"", "\"plain\"")))
        try {
            ManagedOAuth(a).discover(signInUrl); fail("took a server without S256")
        } catch (e: IOException) {
            assertTrue(e.message, e.message!!.contains("S256"))
        }
    }

    @Test fun registrationIsAPublicClientForTheAppsRedirectWithNoRefreshToken() {
        val a = access("$issuer/cdn-cgi/access/oauth/registration" to answer(201, """{"client_id":"c-123","token_endpoint_auth_method":"none"}"""))
        val o = ManagedOAuth(a)
        assertEquals("c-123", o.register(o.discover(signInUrl)))
        val (method, _, headers) = a.asked.last()
        assertEquals("POST", method)
        assertEquals("application/json", headers["Content-Type"])
        val body = JSONObject(a.bodies.last()!!)
        assertEquals("nz.chrisbarlow.popsradio:/oauth/callback", body.getJSONArray("redirect_uris").getString(0))
        assertEquals(1, body.getJSONArray("redirect_uris").length())
        assertEquals("none", body.getString("token_endpoint_auth_method"))
        assertEquals("[\"authorization_code\"]", body.getJSONArray("grant_types").toString()) // never a refresh token
        assertEquals("Pop's Radio for Android", body.getString("client_name"))
    }

    @Test fun theAuthorizeUrlAsksForACodeWithAnS256Challenge() {
        val o = ManagedOAuth(access())
        val s = o.discover(signInUrl)
        val url = o.authorizeUrl(s, "c-123", challenge = "E9Mel", state = "st4te")
        assertTrue(url, url.startsWith("$issuer/cdn-cgi/access/oauth/authorization?"))
        assertEquals(mapOf(
            "response_type" to "code",
            "client_id" to "c-123",
            "redirect_uri" to "nz.chrisbarlow.popsradio:/oauth/callback",
            "resource" to signInUrl,
            "state" to "st4te",
            "code_challenge" to "E9Mel",
            "code_challenge_method" to "S256",
        ), query(url))
    }

    @Test fun theCodeIsSwappedForATokenWithTheVerifier() {
        val a = access("$issuer/cdn-cgi/access/oauth/token" to answer(200, """{"access_token":"oauth:abc","token_type":"Bearer","expires_in":3600}"""))
        val o = ManagedOAuth(a)
        assertEquals("oauth:abc", o.exchange(o.discover(signInUrl), "c-123", code = "k0de", verifier = "v3r"))
        val (method, url, headers) = a.asked.last()
        assertEquals("POST $issuer/cdn-cgi/access/oauth/token", "$method $url")
        assertEquals("application/x-www-form-urlencoded", headers["Content-Type"])
        assertEquals(mapOf(
            "grant_type" to "authorization_code",
            "code" to "k0de",
            "redirect_uri" to "nz.chrisbarlow.popsradio:/oauth/callback",
            "client_id" to "c-123",
            "code_verifier" to "v3r",
            "resource" to signInUrl,
        ), query("?" + a.bodies.last()))
    }

    @Test fun aRefusedSwapIsAProblemThatNamesTheError() {
        val a = access("$issuer/cdn-cgi/access/oauth/token" to answer(400, """{"error":"invalid_grant"}"""))
        val o = ManagedOAuth(a)
        try {
            o.exchange(o.discover(signInUrl), "c", "k", "v"); fail("no token")
        } catch (e: IOException) {
            assertTrue(e.message, e.message!!.contains("invalid_grant"))
        }
    }

    @Test fun theTokenIsRevokedOnceUsed() {
        val a = access("$issuer/cdn-cgi/access/oauth/revoke" to answer(200))
        val o = ManagedOAuth(a)
        o.revoke(o.discover(signInUrl), "c-123", "oauth:abc")
        assertEquals("POST $issuer/cdn-cgi/access/oauth/revoke", "${a.asked.last().first} ${a.asked.last().second}")
        assertEquals(mapOf("token" to "oauth:abc", "client_id" to "c-123"), query("?" + a.bodies.last()))
    }

    // The redirect back to the app.

    @Test fun theCallbackGivesTheCodeWhenItsStateMatches() =
        assertEquals(ManagedOAuth.Callback.Code("k0de"), ManagedOAuth.callback("nz.chrisbarlow.popsradio:/oauth/callback?code=k0de&state=st4te", "st4te"))

    @Test fun aCallbackWithAnotherStateIsRefused() =
        assertEquals(ManagedOAuth.Callback.Refused("state"), ManagedOAuth.callback("nz.chrisbarlow.popsradio:/oauth/callback?code=k0de&state=other", "st4te"))

    @Test fun aCallbackWithNoSignInWaitingIsRefused() =
        assertEquals(ManagedOAuth.Callback.Refused("state"), ManagedOAuth.callback("nz.chrisbarlow.popsradio:/oauth/callback?code=k0de&state=st4te", null))

    @Test fun accessesErrorComesBack() =
        assertEquals(ManagedOAuth.Callback.Refused("access_denied"), ManagedOAuth.callback("nz.chrisbarlow.popsradio:/oauth/callback?error=access_denied&state=st4te", "st4te"))

    @Test fun anotherPathIsntTheCallback() =
        assertNull(ManagedOAuth.callback("nz.chrisbarlow.popsradio:/other?code=k&state=s", "s"))

    @Test fun theCodeIsUrlDecoded() =
        assertEquals(ManagedOAuth.Callback.Code("a/b+c"), ManagedOAuth.callback("nz.chrisbarlow.popsradio:/oauth/callback?state=s&code=a%2Fb%2Bc", "s"))

    // PKCE.

    @Test fun theVerifierIs43UnreservedCharactersAndNewEachTime() {
        val v = Pkce.verifier()
        assertTrue(v, Regex("[A-Za-z0-9_-]{43}").matches(v))
        assertFalse(v == Pkce.verifier())
    }

    @Test fun theChallengeIsTheVerifiersSha256InBase64Url() =
        // Worked out with Node: crypto.createHash("sha256").update(v).digest("base64url").
        assertEquals("5QTxGISGziCj2VUdmzOy1KddGpUIuMU6LQYuSJ3pTRM", Pkce.challenge("dBjftJeZ4CVP-mJ92K9iyB4HSXKfjlyDw-B3ys_8kuhW"))

    // The sign-in held across the trip to the browser.

    @Test fun aPendingSignInIsKeptAsJsonAndTakenBack() {
        val s = ManagedOAuth.Server(signInUrl, "a", "t", "r", "v")
        val p = ManagedOAuth.Pending(s, "c-123", verifier = "v3r", state = "st4te", name = "Pat's \"phone\"", at = 1_000)
        assertEquals(p, ManagedOAuth.Pending.fromJson(p.toJson()))
        assertNull(ManagedOAuth.Pending.fromJson("not json"))
        assertNull(ManagedOAuth.Pending.fromJson(null))
    }

    @Test fun aPendingSignInLastsFifteenMinutes() {
        val p = ManagedOAuth.Pending(ManagedOAuth.Server(signInUrl, "a", "t", null, null), "c", "v", "s", null, at = 0)
        assertTrue(p.fresh(now = 15 * 60_000L))
        assertFalse(p.fresh(now = 15 * 60_000L + 1))
    }
}
