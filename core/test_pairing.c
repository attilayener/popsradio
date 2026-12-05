/* Host tests for a Radio's signed requests, the service's answers and the pairing state machine
 * (RFC 0003, RFC 0004): make -C core test */
#include <assert.h>
#include <stdio.h>
#include <string.h>

#include "json.h"
#include "pairing.h"
#include "sign.h"

/* Ed25519 for the test only, from TweetNaCl 20140427 (public domain, tweetnacl.cr.yp.to). The puck
 * signs with libsodium; core/ takes the signature from whoever calls it. vendor/ is not built into
 * anything else. One change from upstream: two left shifts of negative numbers, which the
 * sanitizer calls undefined, are written as the multiplications they mean (lines 281 and 685). */
#pragma GCC diagnostic push
#pragma GCC diagnostic ignored "-Wsign-compare"
#pragma GCC diagnostic ignored "-Wunused-parameter"
#pragma GCC diagnostic ignored "-Wpedantic"
#if defined(__GNUC__) && !defined(__clang__) && __GNUC__ >= 15
#pragma GCC diagnostic ignored "-Wunterminated-string-initialization"
#endif
#include "vendor/tweetnacl.c"
#pragma GCC diagnostic pop

/* TweetNaCl makes a key from 32 random bytes; here they are the test's seed. */
static const unsigned char *s_seed;
void randombytes(unsigned char *out, unsigned long long n) {
    assert(n == 32 && s_seed);
    memcpy(out, s_seed, 32);
}

static void tweetnacl_sign(void *ctx, const uint8_t *msg, size_t len, uint8_t sig[PR_SIG_BYTES]) {
    static unsigned char sm[PR_SIGNED_TEXT_MAX + 64];
    unsigned long long sm_len;
    assert(len <= PR_SIGNED_TEXT_MAX);
    crypto_sign(sm, &sm_len, msg, len, ctx);
    memcpy(sig, sm, PR_SIG_BYTES);
}

static void hex(const char *text, uint8_t *out, size_t n) {
    for (size_t i = 0; i < n; i++) sscanf(text + 2 * i, "%2hhx", &out[i]);
}

/* ---- RFC 0003's test vector: RFC 8032's test 1 key signing a GET /radio/channels */

#define VECTOR_KEY "11qYAYKxCrfVS_7TyWQHOg7hcvPapiMlrwIaaPcHURo"
#define VECTOR_NONCE "AAECAwQFBgcICQoLDA0ODw"
#define VECTOR_SIG "w-YQNopQEVxXJKB3DLP3U9W2cR7Ll32t8K_AAQn3HxX4G9cTpc20Tc4KEoBzcZhDcFivNT5S72M35ywTzh8OAA"
#define EMPTY_HASH "47DEQpj8HBSa-_TImW-5JCeuQeRkm5NMpJWZG3hSuFU"

static unsigned char s_sk[64];

static pr_signer vector_signer(void) {
    uint8_t seed[32];
    hex("9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60", seed, 32);
    pr_signer k = {.sign = tweetnacl_sign, .ctx = s_sk};
    s_seed = seed;
    crypto_sign_keypair(k.key, s_sk);
    s_seed = NULL;
    return k;
}

static void test_base64url(void) {
    char out[16];
    const uint8_t foobar[] = "foobar";
    /* RFC 4648 section 10, without the padding. */
    const char *want[] = {"", "Zg", "Zm8", "Zm9v", "Zm9vYg", "Zm9vYmE", "Zm9vYmFy"};
    for (size_t n = 0; n <= 6; n++) {
        assert(pr_base64url(out, sizeof out, foobar, n) == strlen(want[n]));
        assert(strcmp(out, want[n]) == 0);
    }
    const uint8_t high[] = {0xfb, 0xff, 0xbf};
    pr_base64url(out, sizeof out, high, 3);
    assert(strcmp(out, "-_-_") == 0); /* the URL-safe letters, not + and / */
    assert(pr_base64url(out, 4, foobar, 3) == 0);
    assert(pr_base64url(out, 5, foobar, 3) == 4);
}

static void test_sha256(void) {
    uint8_t h[32], want[32];
    char text[PR_HASH_CHARS + 1];
    pr_sha256(NULL, 0, h);
    pr_base64url(text, sizeof text, h, 32);
    assert(strcmp(text, EMPTY_HASH) == 0);

    pr_sha256((const uint8_t *)"abc", 3, h);
    hex("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad", want, 32);
    assert(memcmp(h, want, 32) == 0);

    /* Two blocks, and the same fed in uneven pieces. */
    const char *two = "abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq";
    hex("248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1", want, 32);
    pr_sha256((const uint8_t *)two, strlen(two), h);
    assert(memcmp(h, want, 32) == 0);
    pr_sha256_ctx c;
    pr_sha256_init(&c);
    for (size_t i = 0; i < strlen(two); i += 7) pr_sha256_add(&c, (const uint8_t *)two + i, strlen(two) - i < 7 ? strlen(two) - i : 7);
    pr_sha256_end(&c, h);
    assert(memcmp(h, want, 32) == 0);

    /* A million a's: many blocks, the length in bits past 2^23. */
    static uint8_t a[1000000];
    memset(a, 'a', sizeof a);
    pr_sha256(a, sizeof a, h);
    hex("cdc76e5c9914fb9281a1c7e284d73e67f1809a48a497200e046d39ccc7112cd0", want, 32);
    assert(memcmp(h, want, 32) == 0);
}

static void test_signing_vector(void) {
    pr_signer k = vector_signer();
    char key[PR_KEY_CHARS + 1];
    pr_base64url(key, sizeof key, k.key, PR_KEY_BYTES);
    assert(strcmp(key, VECTOR_KEY) == 0);

    char text[PR_SIGNED_TEXT_MAX];
    const char *query = "key=" VECTOR_KEY "&ts=1764792000000&nonce=" VECTOR_NONCE;
    size_t n = pr_signed_text(text, sizeof text, "GET", "/radio/channels", 15, query, strlen(query), EMPTY_HASH);
    const char *want_text = "overline-v1\nGET\n/radio/channels\n"
                            "key=" VECTOR_KEY "&ts=1764792000000&nonce=" VECTOR_NONCE "\n" EMPTY_HASH;
    assert(n == strlen(want_text) && strcmp(text, want_text) == 0);

    uint8_t nonce[16];
    for (int i = 0; i < 16; i++) nonce[i] = (uint8_t)i;
    char url[512] = "https://pops-api.chrisbarlow.nz/radio/channels";
    int len = pr_sign_url(&k, "GET", url, sizeof url, 1764792000000LL, nonce, NULL);
    const char *want = "https://pops-api.chrisbarlow.nz/radio/channels?key=" VECTOR_KEY "&ts=1764792000000&nonce=" VECTOR_NONCE
                       "&sig=" VECTOR_SIG;
    assert(len == (int)strlen(want));
    assert(strcmp(url, want) == 0);
}

static void test_signing_more(void) {
    pr_signer k = vector_signer();
    uint8_t nonce[16] = {0};

    /* A query already there stays first and is signed: the token on the join by reference. */
    char url[512] = "wss://h/ref/3f9c/ws?token=abc%2Fd";
    assert(pr_sign_url(&k, "GET", url, sizeof url, 5, nonce, NULL) > 0);
    const char *sig = strstr(url, "&sig=");
    assert(sig && strncmp(url, "wss://h/ref/3f9c/ws?token=abc%2Fd&key=" VECTOR_KEY "&ts=5&nonce=AAAAAAAAAAAAAAAAAAAAAA&sig=", 98) == 0);
    assert(strlen(sig + 5) == PR_SIG_CHARS && !strchr(sig + 1, '&'));
    char text[PR_SIGNED_TEXT_MAX];
    const char *q = strchr(url, '?') + 1;
    size_t n = pr_signed_text(text, sizeof text, "GET", "/ref/3f9c/ws", 12, q, (size_t)(sig - q), EMPTY_HASH);
    uint8_t want[64];
    tweetnacl_sign(s_sk, (const uint8_t *)text, n, want);
    char want_text[PR_SIG_CHARS + 1];
    pr_base64url(want_text, sizeof want_text, want, 64);
    assert(strcmp(sig + 5, want_text) == 0);

    /* A body's hash is signed: a POST with {"alg"...} differs from one with no body. */
    char a[512] = "https://h/radio/pair", b[512] = "https://h/radio/pair";
    const char *body = "{\"alg\":\"Ed25519\",\"model\":\"puck\"}";
    uint8_t hash[32];
    pr_sha256((const uint8_t *)body, strlen(body), hash);
    assert(pr_sign_url(&k, "POST", a, sizeof a, 5, nonce, hash) > 0);
    assert(pr_sign_url(&k, "POST", b, sizeof b, 5, nonce, NULL) > 0);
    assert(strcmp(a, b) != 0 && strncmp(a, b, (size_t)(strstr(a, "&sig=") - a)) == 0);

    /* No room, or no path: -1, and the URL as it was. */
    char small[120] = "https://h/radio/channels";
    assert(pr_sign_url(&k, "GET", small, sizeof small, 5, nonce, NULL) == -1);
    assert(strcmp(small, "https://h/radio/channels") == 0);
    char bare[256] = "https://h";
    assert(pr_sign_url(&k, "GET", bare, sizeof bare, 5, nonce, NULL) == -1);
}

static pr_answer_kind answer_of(int status, const char *body) {
    return pr_answer(status, body, strlen(body));
}

/* The final wire, as the service (#281) answers it: what each status and body means to the Radio. */
static void test_answers(void) {
    const char *list = "{\"radio\":\"Puck\",\"list\":[]}";
    assert(pr_answer(200, list, strlen(list)) == PR_ANS_OK);
    assert(answer_of(304, "") == PR_ANS_SAME);
    /* 401 clock: in the service's words today, and in the protocol's sentence case. */
    assert(answer_of(401, "{\"error\":\"clock\"}") == PR_ANS_CLOCK);
    assert(answer_of(401, "{\"error\":\"Clock\"}") == PR_ANS_CLOCK);
    assert(answer_of(401, "Clock\n") == PR_ANS_CLOCK); /* a plain-text line, as on the join */
    assert(answer_of(401, "{\"error\":\"bad signature\"}") == PR_ANS_FAILED);
    assert(answer_of(401, "{\"error\":\"replayed\"}") == PR_ANS_FAILED);
    assert(answer_of(401, "{\"error\":\"clockwork\"}") == PR_ANS_FAILED);
    assert(answer_of(401, "") == PR_ANS_FAILED);
    assert(answer_of(401, "{\"error\":\"clock, and a great many more words after it\"}") == PR_ANS_FAILED); /* too long */
    /* 400: unsigned or malformed. Nothing the Radio's state can fix by itself. */
    assert(answer_of(400, "{\"error\":\"key, ts, nonce and sig are needed, well formed\"}") == PR_ANS_FAILED);
    /* By status alone: the words may be either case, or missing. */
    assert(answer_of(403, "{\"error\":\"not paired\"}") == PR_ANS_NOT_PAIRED);
    assert(answer_of(403, "Not paired") == PR_ANS_NOT_PAIRED);
    assert(answer_of(410, "{\"error\":\"removed\"}") == PR_ANS_REMOVED);
    assert(pr_answer(410, NULL, 0) == PR_ANS_REMOVED);
    assert(answer_of(404, "{\"error\":\"The Channel is archived\"}") == PR_ANS_GONE);
    assert(answer_of(429, "{\"error\":\"too many\"}") == PR_ANS_TOO_MANY);
    /* 423: the Account is closed (docs/protocol.md, "Closed Accounts"), JSON or a plain-text line. */
    assert(answer_of(423, "{\"error\":\"Account closed\"}") == PR_ANS_CLOSED);
    assert(answer_of(423, "Account closed\n") == PR_ANS_CLOSED);
    assert(answer_of(409, "{\"error\":\"The Channel is Private\"}") == PR_ANS_FAILED);
    assert(answer_of(502, "") == PR_ANS_FAILED);
    assert(pr_answer(-1, NULL, 0) == PR_ANS_FAILED); /* no answer */
}

/* Retry-After (RFC 9110 section 10.2.3): seconds, or an HTTP date. */
static void test_retry_after(void) {
    unsigned ms;
    assert(pr_retry_after("1", 0, &ms) == 0 && ms == 1000);
    assert(pr_retry_after(" 30 ", 0, &ms) == 0 && ms == 30000);
    assert(pr_retry_after("0", 0, &ms) == 0 && ms == 0);
    /* An HTTP date: how long from the service's now. */
    assert(pr_retry_after("Sun, 06 Nov 1994 08:49:40 GMT", 784111777000LL, &ms) == 0 && ms == 3000);
    assert(pr_retry_after("Sun, 06 Nov 1994 08:49:30 GMT", 784111777000LL, &ms) == 0 && ms == 0); /* passed */
    /* A day at most: a wild answer doesn't silence the Radio for good. */
    assert(pr_retry_after("99999999999", 0, &ms) == 0 && ms == 24u * 60 * 60 * 1000);
    const char *bad[] = {"", "-1", "1.5", "soon", "1 2", NULL};
    for (size_t i = 0; i < sizeof bad / sizeof bad[0]; i++) assert(pr_retry_after(bad[i], 0, &ms) == -1);
}

/* /transcribe by reference: the token, ref, who and spurt first, then the signature over the WAV. */
static void test_signing_transcribe(void) {
    pr_signer k = vector_signer();
    uint8_t nonce[16] = {0};
    const uint8_t wav[] = "RIFF....WAVEfmt ";
    uint8_t hash[32];
    pr_sha256(wav, sizeof wav - 1, hash);
    char body_hash[PR_HASH_CHARS + 1];
    pr_base64url(body_hash, sizeof body_hash, hash, 32);

    char url[768] = "https://h/transcribe?token=t&ref=3f9c0a1e&who=3&spurt=7";
    assert(pr_sign_url(&k, "POST", url, sizeof url, 1764792000000LL, nonce, hash) > 0);
    const char *head = "https://h/transcribe?token=t&ref=3f9c0a1e&who=3&spurt=7&key=" VECTOR_KEY
                       "&ts=1764792000000&nonce=AAAAAAAAAAAAAAAAAAAAAA&sig=";
    assert(strncmp(url, head, strlen(head)) == 0);

    /* The service's signed text: POST, the path, the query up to &sig=, and the WAV's hash. */
    char text[PR_SIGNED_TEXT_MAX];
    const char *q = strchr(url, '?') + 1, *sig = strstr(url, "&sig=");
    size_t n = pr_signed_text(text, sizeof text, "POST", "/transcribe", 11, q, (size_t)(sig - q), body_hash);
    assert(strstr(text, "\nPOST\n/transcribe\ntoken=t&ref=3f9c0a1e&who=3&spurt=7&key=") != NULL);
    assert(strcmp(text + n - PR_HASH_CHARS, body_hash) == 0 && strcmp(body_hash, EMPTY_HASH) != 0);
    uint8_t want[64];
    tweetnacl_sign(s_sk, (const uint8_t *)text, n, want);
    char want_text[PR_SIG_CHARS + 1];
    pr_base64url(want_text, sizeof want_text, want, 64);
    assert(strcmp(sig + 5, want_text) == 0);
}

static void test_clock(void) {
    int64_t ms;
    assert(pr_http_date("Sun, 06 Nov 1994 08:49:37 GMT", &ms) == 0 && ms == 784111777000LL);
    assert(pr_http_date("Wed, 03 Dec 2025 20:00:00 GMT", &ms) == 0 && ms == 1764792000000LL); /* the vector's ts */
    assert(pr_http_date("Thu, 29 Feb 2024 23:59:59 GMT", &ms) == 0 && ms == 1709251199000LL);
    assert(pr_http_date("Sunday, 06-Nov-94 08:49:37 GMT", &ms) == -1); /* the obsolete forms aren't sent */
    assert(pr_http_date("Sun, 06 Nov 1994 08:49:37 PST", &ms) == -1);
    assert(pr_http_date("Sun, 06 Xyz 1994 08:49:37 GMT", &ms) == -1);
    assert(pr_http_date("", &ms) == -1 && pr_http_date(NULL, &ms) == -1);

    pr_clock c = {0};
    assert(pr_clock_set(&c, "nonsense", 1000) == -1 && !c.set);
    assert(pr_clock_set(&c, "Wed, 03 Dec 2025 20:00:00 GMT", 12345) == 0 && c.set);
    /* Aimed at the middle of the second the Date names. */
    assert(pr_clock_now(&c, 12345) == 1764792000500LL);
    assert(pr_clock_now(&c, 12345 + 60000) == 1764792060500LL);
}

static pr_json parsed(const char *text) {
    pr_json v;
    assert(pr_json_parse(text, strlen(text), &v));
    return v;
}

static void test_json(void) {
    pr_json root = parsed(" {\"a\" : [1, {\"b\":\"x\\\"y\"}, true, null, -2.5e3], \"c\":\"\\u00e9\\ud83d\\ude00\\n\", \"a\":0} "), v, w;
    char s[32];
    int64_t n;
    assert(pr_json_member(root, "a", &v) && v.p[0] == '[');  /* the first "a" */
    assert(pr_json_index(v, 0, &w) && pr_json_int(w, &n) && n == 1);
    assert(pr_json_index(v, 1, &w) && pr_json_member(w, "b", &w) && pr_json_string(w, s, sizeof s) && strcmp(s, "x\"y") == 0);
    assert(pr_json_index(v, 4, &w) && !pr_json_int(w, &n));
    assert(!pr_json_index(v, 5, &w));
    assert(pr_json_member(root, "c", &v) && pr_json_string(v, s, sizeof s) && strcmp(s, "\xC3\xA9\xF0\x9F\x98\x80\n") == 0);
    assert(!pr_json_string(v, s, 7)); /* doesn't fit */
    assert(!pr_json_member(root, "d", &v));
    assert(!pr_json_member(parsed("[1]"), "a", &v));

    const char *bad[] = {"", "{", "{\"a\":}", "{\"a\" 1}", "[1,]", "{\"a\":1,}", "\"\\x\"", "\"\x01\"", "01", "1.", "tru",
                         "{} {}", "\"\\ud83d\"", "\"\\u0000\"", "[[[[[[[[[[[[[[[[[[[[1]]]]]]]]]]]]]]]]]]]"};
    for (size_t i = 0; i < sizeof bad / sizeof bad[0]; i++) assert(!pr_json_parse(bad[i], strlen(bad[i]), &v));
    assert(pr_json_int(parsed("-9223372036854775807"), &n) && n == -9223372036854775807LL);
    assert(!pr_json_int(parsed("9223372036854775808"), &n));
}

/* ---- the service's answers */

static void test_codes(void) {
    assert(pr_code_valid("K7P2XM") && pr_code_valid("23456Z"));
    const char *bad[] = {"K7P2X", "K7P2XMM", "K7P2X0", "K7P2XO", "K7P2X1", "K7P2XI", "K7P2XL", "K7P2XU", "k7p2xm", "K7P 2X"};
    for (size_t i = 0; i < sizeof bad / sizeof bad[0]; i++) assert(!pr_code_valid(bad[i]));
    char shown[8];
    pr_code_show("K7P2XM", shown);
    assert(strcmp(shown, "K7P 2XM") == 0);

    assert(pr_ref_valid("3f9c0a1e5b7d4c2a9e8f1b6d0c4a7e21") && pr_ref_valid("A-_z"));
    assert(!pr_ref_valid("") && !pr_ref_valid("a/b") && !pr_ref_valid("a b") && !pr_ref_valid("caf\xC3\xA9"));
    char long_ref[66];
    memset(long_ref, 'a', 65);
    long_ref[65] = '\0';
    assert(!pr_ref_valid(long_ref));
    long_ref[64] = '\0';
    assert(pr_ref_valid(long_ref));
}

static void test_pair_answers(void) {
    pr_pair_answer a;
    const char *waiting = "{\"state\":\"waiting\",\"code\":\"K7P2XM\",\"expires\":1764792600000,"
                          "\"qr\":\"https://popsradio.chrisbarlow.nz/portal/add?code=K7P2XM\"}";
    assert(pr_parse_pair(waiting, strlen(waiting), &a) == 0);
    assert(a.state == PR_PAIR_WAITING && strcmp(a.code, "K7P2XM") == 0 && a.expires == 1764792600000LL);
    assert(strcmp(a.qr, "https://popsradio.chrisbarlow.nz/portal/add?code=K7P2XM") == 0);

    const char *paired = "{\"state\":\"paired\",\"name\":\"Kitchen R1\"}";
    assert(pr_parse_pair(paired, strlen(paired), &a) == 0 && a.state == PR_PAIR_PAIRED && strcmp(a.name, "Kitchen R1") == 0);

    const char *bad[] = {
        "{\"state\":\"waiting\",\"code\":\"K7P2X0\",\"expires\":1,\"qr\":\"x\"}", /* not the alphabet */
        "{\"state\":\"waiting\",\"code\":\"K7P2XM\",\"qr\":\"x\"}",               /* no expires */
        "{\"state\":\"waiting\",\"code\":\"K7P2XM\",\"expires\":1}",              /* no qr */
        "{\"state\":\"gone\"}", "{\"error\":\"removed\"}", "not json",
    };
    for (size_t i = 0; i < sizeof bad / sizeof bad[0]; i++) assert(pr_parse_pair(bad[i], strlen(bad[i]), &a) == -1);

    char error[32];
    assert(pr_parse_error("{\"error\":\"not paired\"}", 22, error, sizeof error) == 0 && strcmp(error, "not paired") == 0);
    assert(pr_parse_error("No such Channel\n", 16, error, sizeof error) == -1);
}

static void test_channel_list(void) {
    pr_channel_list l = {.etag = "\"7\""};
    const char *json = "{\"radio\":\"Kitchen R1\",\"list\":[{\"ref\":\"3f9c0a1e5b7d4c2a9e8f1b6d0c4a7e21\",\"name\":\"kitchen\"},"
                       "{\"ref\":\"bad/ref\",\"name\":\"x\"},{\"ref\":\"a01b\"},"
                       "{\"name\":\"family\",\"ref\":\"a01b6c2d8e9f40718293a4b5c6d7e8f9\",\"later\":[1]}],\"more\":true}";
    assert(pr_parse_channels(json, strlen(json), &l) == 0);
    assert(strcmp(l.radio, "Kitchen R1") == 0 && l.count == 2);
    assert(strcmp(l.list[0].ref, "3f9c0a1e5b7d4c2a9e8f1b6d0c4a7e21") == 0 && strcmp(l.list[0].name, "kitchen") == 0);
    assert(strcmp(l.list[1].ref, "a01b6c2d8e9f40718293a4b5c6d7e8f9") == 0 && strcmp(l.list[1].name, "family") == 0);
    assert(strcmp(l.etag, "\"7\"") == 0); /* the Radio's, from the header */

    assert(pr_parse_channels("{\"radio\":\"R\",\"list\":[]}", 23, &l) == 0 && l.count == 0);
    assert(pr_parse_channels("{\"radio\":\"R\"}", 13, &l) == -1);
    assert(pr_parse_channels("{\"list\":[]}", 11, &l) == -1);
    assert(pr_parse_channels("{\"radio\":\"R\",\"list\":{}}", 23, &l) == -1);

    /* A list longer than the Radio holds keeps its first PR_MAX_CHANNELS. */
    char big[4096] = "{\"radio\":\"R\",\"list\":[";
    for (int i = 0; i < PR_MAX_CHANNELS + 4; i++) {
        snprintf(big + strlen(big), sizeof big - strlen(big), "%s{\"ref\":\"r%d\",\"name\":\"c%d\"}", i ? "," : "", i, i);
    }
    strcat(big, "]}");
    assert(pr_parse_channels(big, strlen(big), &l) == 0 && l.count == PR_MAX_CHANNELS);
    assert(strcmp(l.list[PR_MAX_CHANNELS - 1].ref, "r15") == 0);
}

/* ---- the state machine */

static pr_channel_list list_of(const char *radio, int count, const char *const *refs, const char *const *names) {
    pr_channel_list l = {0};
    strcpy(l.radio, radio);
    for (int i = 0; i < count; i++) {
        strcpy(l.list[i].ref, refs[i]);
        strcpy(l.list[i].name, names[i]);
    }
    l.count = (size_t)count;
    return l;
}

static void test_link_pairing(void) {
    pr_link l;
    pr_link_init(&l);
    /* A new key: the list says not paired, so the pairing screen, and it polls. */
    assert(pr_link_step(&l, PR_LEV_START, NULL) == PR_LACT_FETCH_LIST && l.wait_ms == 0);
    assert(pr_link_step(&l, PR_LEV_NOT_PAIRED, NULL) == (PR_LACT_SHOW_PAIRING | PR_LACT_PAIR) && l.wait_ms == 0);
    assert(l.state == PR_LINK_PAIRING);
    for (int i = 0; i < 3; i++) {
        assert(pr_link_step(&l, PR_LEV_PAIR_WAITING, NULL) == (PR_LACT_SHOW_PAIRING | PR_LACT_PAIR) && l.wait_ms == PR_POLL_MS);
    }
    /* No answer: the poll goes on, slower. */
    assert(pr_link_step(&l, PR_LEV_FAILED, NULL) == PR_LACT_PAIR && l.wait_ms == PR_POLL_MS);
    assert(pr_link_step(&l, PR_LEV_FAILED, NULL) == PR_LACT_PAIR && l.wait_ms == 2 * PR_POLL_MS);
    /* Nudges that only mean something on a Channel do nothing here. */
    assert(pr_link_step(&l, PR_LEV_CHANNELS, NULL) == 0 && pr_link_step(&l, PR_LEV_HOURLY, NULL) == 0);
    assert(pr_link_step(&l, PR_LEV_JOIN_GONE, NULL) == 0 && pr_link_step(&l, PR_LEV_LIST_SAME, NULL) == 0);

    /* Added: fetch the list, go to the first Channel. */
    assert(pr_link_step(&l, PR_LEV_PAIR_PAIRED, NULL) == PR_LACT_FETCH_LIST && l.wait_ms == 0);
    assert(l.retry_ms == PR_RETRY_MIN_MS);
    const char *refs[] = {"k1", "f2"}, *names[] = {"kitchen", "family"};
    pr_channel_list two = list_of("Puck", 2, refs, names);
    assert(pr_link_step(&l, PR_LEV_LIST, &two) == PR_LACT_JOIN && l.on == 0 && l.state == PR_LINK_ON);
    assert(pr_link_step(&l, PR_LEV_JOINED, NULL) == 0);
}

static void on_first(pr_link *l, pr_channel_list *two) {
    const char *refs[] = {"k1", "f2"}, *names[] = {"kitchen", "family"};
    *two = list_of("Puck", 2, refs, names);
    pr_link_init(l);
    pr_link_step(l, PR_LEV_START, NULL);
    assert(pr_link_step(l, PR_LEV_LIST, two) == PR_LACT_JOIN && l->on == 0);
}

static void test_link_list_changes(void) {
    pr_link l;
    pr_channel_list two, next;
    on_first(&l, &two);

    /* `channels`, a close for archived or deleted, and the hourly check each fetch the list. */
    assert(pr_link_step(&l, PR_LEV_CHANNELS, NULL) == PR_LACT_FETCH_LIST && l.wait_ms == 0);
    assert(pr_link_step(&l, PR_LEV_CLOSED_GONE, NULL) == PR_LACT_FETCH_LIST);
    assert(pr_link_step(&l, PR_LEV_HOURLY, NULL) == PR_LACT_FETCH_LIST);
    assert(pr_link_step(&l, PR_LEV_LIST_SAME, NULL) == 0 && l.on == 0);

    /* A new order: the Radio stays where it is. */
    const char *swapped_refs[] = {"f2", "k1"}, *swapped_names[] = {"family", "kitchen"};
    next = list_of("Puck", 2, swapped_refs, swapped_names);
    assert(pr_link_step(&l, PR_LEV_LIST, &next) == 0 && l.on == 1);

    /* Its Channel renamed, or the Radio: the label changes, and it stays on. */
    strcpy(next.list[1].name, "kitchen-upstairs");
    assert(pr_link_step(&l, PR_LEV_LIST, &next) == PR_LACT_RELABEL && l.on == 1);
    strcpy(next.radio, "Hall puck");
    assert(pr_link_step(&l, PR_LEV_LIST, &next) == PR_LACT_RELABEL && strcmp(l.list.radio, "Hall puck") == 0);

    /* Its Channel gone from the list: it joins the first. */
    const char *one_ref[] = {"n3"}, *one_name[] = {"new"};
    next = list_of("Hall puck", 1, one_ref, one_name);
    assert(pr_link_step(&l, PR_LEV_LIST, &next) == PR_LACT_JOIN && l.on == 0 && strcmp(l.list.list[0].ref, "n3") == 0);

    /* An empty list: back to the pairing screen, which gives it a code to be given Channels. */
    next.count = 0;
    assert(pr_link_step(&l, PR_LEV_LIST, &next) == (PR_LACT_LEAVE | PR_LACT_SHOW_PAIRING | PR_LACT_PAIR));
    assert(l.state == PR_LINK_PAIRING && l.on == -1);
}

static void test_link_refused(void) {
    pr_link l;
    pr_channel_list two;

    /* 404 on the join: fetch the whole list again, after a wait that grows if it keeps happening. */
    on_first(&l, &two);
    strcpy(l.list.etag, "\"8\"");
    assert(pr_link_step(&l, PR_LEV_JOIN_GONE, NULL) == PR_LACT_FETCH_LIST && l.wait_ms == PR_RETRY_MIN_MS);
    assert(l.list.etag[0] == '\0' && l.on == -1 && l.state == PR_LINK_LISTING);
    assert(pr_link_step(&l, PR_LEV_LIST, &two) == PR_LACT_JOIN && l.on == 0);
    assert(pr_link_step(&l, PR_LEV_JOIN_GONE, NULL) == PR_LACT_FETCH_LIST && l.wait_ms == 2 * PR_RETRY_MIN_MS);
    assert(pr_link_step(&l, PR_LEV_LIST, &two) == PR_LACT_JOIN);
    assert(pr_link_step(&l, PR_LEV_JOINED, NULL) == 0 && l.retry_ms == PR_RETRY_MIN_MS);

    /* 403 not paired: leave, and the pairing screen. */
    assert(pr_link_step(&l, PR_LEV_NOT_PAIRED, NULL) == (PR_LACT_LEAVE | PR_LACT_SHOW_PAIRING | PR_LACT_PAIR));
    assert(l.state == PR_LINK_PAIRING && l.list.count == 0);

    /* 410 removed, from anywhere: a new key first, then the pairing screen. */
    on_first(&l, &two);
    assert(pr_link_step(&l, PR_LEV_REMOVED, NULL) == (PR_LACT_NEW_KEY | PR_LACT_LEAVE | PR_LACT_SHOW_PAIRING | PR_LACT_PAIR));
    assert(pr_link_step(&l, PR_LEV_REMOVED, NULL) == (PR_LACT_NEW_KEY | PR_LACT_SHOW_PAIRING | PR_LACT_PAIR));
    assert(l.state == PR_LINK_PAIRING);

    /* The fetch at start fails: try again, 5 s doubling to a minute. */
    pr_link_init(&l);
    pr_link_step(&l, PR_LEV_START, NULL);
    unsigned waits[] = {5000, 10000, 20000, 40000, 60000, 60000};
    for (int i = 0; i < 6; i++) assert(pr_link_step(&l, PR_LEV_FAILED, NULL) == PR_LACT_FETCH_LIST && l.wait_ms == waits[i]);

    /* 401 on the join: perhaps the clock, which the refused upgrade can't show. Fetch the list,
     * whose Date sets the clock, keeping the ETag, and join the same Channel again, signed afresh.
     * A 401 that keeps coming backs off. */
    on_first(&l, &two);
    strcpy(l.list.etag, "\"8\"");
    pr_link_step(&l, PR_LEV_LIST_SAME, NULL);
    l.on = 1;
    assert(pr_link_step(&l, PR_LEV_JOIN_REFUSED, NULL) == PR_LACT_FETCH_LIST && l.wait_ms == PR_RETRY_MIN_MS);
    assert(l.on == 1 && strcmp(l.list.etag, "\"8\"") == 0);
    assert(pr_link_step(&l, PR_LEV_LIST_SAME, NULL) == PR_LACT_JOIN && l.on == 1 && l.state == PR_LINK_ON);
    assert(pr_link_step(&l, PR_LEV_JOIN_REFUSED, NULL) == PR_LACT_FETCH_LIST && l.wait_ms == 2 * PR_RETRY_MIN_MS);
    assert(pr_link_step(&l, PR_LEV_LIST, &two) == PR_LACT_JOIN && l.on == 1);
    assert(pr_link_step(&l, PR_LEV_LIST, &two) == 0); /* once joined, a list that holds needs nothing */

    /* A 304 while not on a Channel uses the list it has. */
    on_first(&l, &two);
    pr_link_step(&l, PR_LEV_JOIN_GONE, NULL);
    assert(pr_link_step(&l, PR_LEV_LIST_SAME, NULL) == PR_LACT_JOIN && l.on == 0);
}

/* 429 with Retry-After: ask again once it has passed, without growing the backoff. */
static void test_link_too_many(void) {
    pr_link l;
    pr_channel_list two;
    on_first(&l, &two);
    strcpy(l.list.etag, "\"6SOJgX2Hyq9dYnwgYfLGp5\"");
    assert(pr_link_step(&l, PR_LEV_CHANNELS, NULL) == PR_LACT_FETCH_LIST && l.wait_ms == 0);
    assert(pr_link_too_many(&l, 1000) == PR_LACT_FETCH_LIST && l.wait_ms == 1000);
    assert(l.retry_ms == PR_RETRY_MIN_MS && l.on == 0 && l.state == PR_LINK_ON);
    assert(strcmp(l.list.etag, "\"6SOJgX2Hyq9dYnwgYfLGp5\"") == 0); /* still sent, so the next answer can be 304 */
    assert(pr_link_step(&l, PR_LEV_LIST_SAME, NULL) == 0 && l.on == 0);
    /* No Retry-After, or 0: the least wait, not at once. */
    assert(pr_link_too_many(&l, 0) == PR_LACT_FETCH_LIST && l.wait_ms == 1000);
    /* While pairing, never faster than the poll. */
    pr_link_step(&l, PR_LEV_NOT_PAIRED, NULL);
    assert(pr_link_too_many(&l, 1000) == PR_LACT_PAIR && l.wait_ms == PR_POLL_MS);
    assert(pr_link_too_many(&l, 30000) == PR_LACT_PAIR && l.wait_ms == 30000);
}

/* /transcribe by reference answered 404: the list is out of date, but the join is the WebSocket's
 * business. Fetch the list, sending the ETag, and stay on. */
static void test_link_transcribe_gone(void) {
    pr_link l;
    pr_channel_list two;
    on_first(&l, &two);
    strcpy(l.list.etag, "\"8\"");
    assert(pr_link_step(&l, PR_LEV_REF_GONE, NULL) == PR_LACT_FETCH_LIST && l.wait_ms == 0);
    assert(l.on == 0 && l.state == PR_LINK_ON && strcmp(l.list.etag, "\"8\"") == 0);
    /* The new list leaves that Channel out: go to the first. */
    const char *refs[] = {"f2"}, *names[] = {"family"};
    pr_channel_list one = list_of("Puck", 1, refs, names);
    assert(pr_link_step(&l, PR_LEV_LIST, &one) == PR_LACT_JOIN && l.on == 0);
    /* While pairing it means nothing. */
    pr_link_step(&l, PR_LEV_NOT_PAIRED, NULL);
    assert(pr_link_step(&l, PR_LEV_REF_GONE, NULL) == 0);
}

/* The ETag: kept across a 304, dropped with the list when the Radio goes back to pairing. */
static void test_link_etag(void) {
    pr_link l;
    pr_channel_list two;
    on_first(&l, &two);
    assert(l.list.etag[0] == '\0'); /* list_of gives none */
    strcpy(two.etag, "\"a\"");
    assert(pr_link_step(&l, PR_LEV_LIST, &two) == 0 && strcmp(l.list.etag, "\"a\"") == 0);
    assert(pr_link_step(&l, PR_LEV_HOURLY, NULL) == PR_LACT_FETCH_LIST);
    assert(pr_link_step(&l, PR_LEV_LIST_SAME, NULL) == 0 && strcmp(l.list.etag, "\"a\"") == 0);
    pr_link_step(&l, PR_LEV_NOT_PAIRED, NULL);
    assert(l.list.etag[0] == '\0');
    pr_link_step(&l, PR_LEV_PAIR_PAIRED, NULL);
    assert(l.list.etag[0] == '\0'); /* a new pairing fetches the whole list */
}

/* The Account closed (docs/protocol.md, "Closed Accounts"): keep the key, the list and the Channel,
 * never the pairing screen; ask again with the list, no sooner than Retry-After; and a list that
 * answers takes the Radio back to its Channel. */
static void test_link_closed(void) {
    pr_link l;
    pr_channel_list two;

    /* On a Channel, closed by the service: fetch the list after the wait, and nothing else. */
    on_first(&l, &two);
    strcpy(l.list.etag, "\"8\"");
    l.on = 1;
    assert(pr_link_closed(&l, 60000) == PR_LACT_FETCH_LIST && l.wait_ms == 60000);
    assert(l.state == PR_LINK_CLOSED && l.on == 1 && l.list.count == 2 && strcmp(l.list.etag, "\"8\"") == 0);
    /* Nothing the session hears asks again sooner. */
    assert(pr_link_step(&l, PR_LEV_CHANNELS, NULL) == 0);
    assert(pr_link_step(&l, PR_LEV_HOURLY, NULL) == 0);
    assert(pr_link_step(&l, PR_LEV_REF_GONE, NULL) == 0);
    assert(pr_link_step(&l, PR_LEV_CLOSED_GONE, NULL) == 0);
    assert(pr_link_step(&l, PR_LEV_JOIN_GONE, NULL) == 0);
    /* Still closed: the next wait. */
    assert(pr_link_closed(&l, 120000) == PR_LACT_FETCH_LIST && l.wait_ms == 120000 && l.state == PR_LINK_CLOSED);
    /* Open again, list unchanged (304): back on the Channel it was on, joined afresh. */
    assert(pr_link_step(&l, PR_LEV_LIST_SAME, NULL) == PR_LACT_JOIN && l.on == 1 && l.state == PR_LINK_ON);

    /* Open again with a new list (200) that still has its Channel, renamed: joined and relabelled. */
    l.on = 1;
    pr_link_closed(&l, 60000);
    const char *refs[] = {"k1", "f2"}, *names[] = {"kitchen", "fam"};
    pr_channel_list renamed = list_of("Puck", 2, refs, names);
    unsigned acts = pr_link_step(&l, PR_LEV_LIST, &renamed);
    assert((acts & PR_LACT_JOIN) && l.on == 1 && l.state == PR_LINK_ON);

    /* Closed at start, before any list: the first list joins the first Channel. */
    pr_link_init(&l);
    pr_link_step(&l, PR_LEV_START, NULL);
    assert(pr_link_closed(&l, 60000) == PR_LACT_FETCH_LIST && l.state == PR_LINK_CLOSED && l.on == -1);
    assert(pr_link_step(&l, PR_LEV_LIST, &two) == PR_LACT_JOIN && l.on == 0);

    /* A press while closed asks again now; while open it means nothing. */
    assert(pr_link_step(&l, PR_LEV_CHECK_CLOSED, NULL) == 0);
    pr_link_closed(&l, 60000);
    assert(pr_link_step(&l, PR_LEV_CHECK_CLOSED, NULL) == PR_LACT_FETCH_LIST && l.wait_ms == 0);
    /* No answer, or 429: ask again later, still closed. */
    assert(pr_link_step(&l, PR_LEV_FAILED, NULL) == PR_LACT_FETCH_LIST && l.state == PR_LINK_CLOSED);
    assert(pr_link_too_many(&l, 5000) == PR_LACT_FETCH_LIST && l.wait_ms == 5000 && l.state == PR_LINK_CLOSED);

    /* The Account erased, its keys with it: 403, and the pairing screen. */
    assert(pr_link_step(&l, PR_LEV_NOT_PAIRED, NULL) == (PR_LACT_LEAVE | PR_LACT_SHOW_PAIRING | PR_LACT_PAIR));
    assert(l.state == PR_LINK_PAIRING);
    /* /radio/pair answers as before while closed, so a closed while pairing only puts the poll off. */
    assert(pr_link_closed(&l, 60000) == PR_LACT_PAIR && l.wait_ms == 60000 && l.state == PR_LINK_PAIRING);
}

int main(void) {
    test_base64url();
    test_sha256();
    test_signing_vector();
    test_signing_more();
    test_signing_transcribe();
    test_clock();
    test_json();
    test_codes();
    test_pair_answers();
    test_answers();
    test_retry_after();
    test_channel_list();
    test_link_pairing();
    test_link_list_changes();
    test_link_refused();
    test_link_too_many();
    test_link_transcribe_gone();
    test_link_etag();
    test_link_closed();
    puts("pairing: all passed");
    return 0;
}
