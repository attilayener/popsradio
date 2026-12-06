#include "sign.h"

#include <stdio.h>
#include <string.h>

/* ---- base64url */

size_t pr_base64url(char *out, size_t cap, const uint8_t *in, size_t len) {
    static const char ALPHABET[] = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    size_t need = len / 3 * 4 + (len % 3 ? len % 3 + 1 : 0);
    if (need + 1 > cap) return 0;
    size_t n = 0;
    for (size_t i = 0; i < len; i += 3) {
        uint32_t v = (uint32_t)in[i] << 16;
        if (i + 1 < len) v |= (uint32_t)in[i + 1] << 8;
        if (i + 2 < len) v |= in[i + 2];
        out[n++] = ALPHABET[v >> 18 & 63];
        out[n++] = ALPHABET[v >> 12 & 63];
        if (i + 1 < len) out[n++] = ALPHABET[v >> 6 & 63];
        if (i + 2 < len) out[n++] = ALPHABET[v & 63];
    }
    out[n] = '\0';
    return n;
}

/* ---- SHA-256 (FIPS 180-4) */

static const uint32_t K[64] = {
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01,
    0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc,
    0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147,
    0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116, 0x1e376c08,
    0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
    0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2};

#define ROR(x, n) ((x) >> (n) | (x) << (32 - (n)))

static void sha256_block(uint32_t h[8], const uint8_t *p) {
    uint32_t w[64];
    for (int i = 0; i < 16; i++) w[i] = (uint32_t)p[4 * i] << 24 | (uint32_t)p[4 * i + 1] << 16 | (uint32_t)p[4 * i + 2] << 8 | p[4 * i + 3];
    for (int i = 16; i < 64; i++) {
        uint32_t s0 = ROR(w[i - 15], 7) ^ ROR(w[i - 15], 18) ^ w[i - 15] >> 3;
        uint32_t s1 = ROR(w[i - 2], 17) ^ ROR(w[i - 2], 19) ^ w[i - 2] >> 10;
        w[i] = w[i - 16] + s0 + w[i - 7] + s1;
    }
    uint32_t a = h[0], b = h[1], c = h[2], d = h[3], e = h[4], f = h[5], g = h[6], hh = h[7];
    for (int i = 0; i < 64; i++) {
        uint32_t t1 = hh + (ROR(e, 6) ^ ROR(e, 11) ^ ROR(e, 25)) + ((e & f) ^ (~e & g)) + K[i] + w[i];
        uint32_t t2 = (ROR(a, 2) ^ ROR(a, 13) ^ ROR(a, 22)) + ((a & b) ^ (a & c) ^ (b & c));
        hh = g, g = f, f = e, e = d + t1, d = c, c = b, b = a, a = t1 + t2;
    }
    h[0] += a, h[1] += b, h[2] += c, h[3] += d, h[4] += e, h[5] += f, h[6] += g, h[7] += hh;
}

void pr_sha256_init(pr_sha256_ctx *c) {
    static const uint32_t H0[8] = {0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19};
    memcpy(c->h, H0, sizeof H0);
    c->bytes = 0;
}

void pr_sha256_add(pr_sha256_ctx *c, const uint8_t *data, size_t len) {
    while (len) {
        size_t at = c->bytes % 64, take = 64 - at < len ? 64 - at : len;
        memcpy(c->block + at, data, take);
        c->bytes += take;
        data += take;
        len -= take;
        if (at + take == 64) sha256_block(c->h, c->block);
    }
}

void pr_sha256_end(pr_sha256_ctx *c, uint8_t out[32]) {
    uint64_t bits = c->bytes * 8;
    uint8_t pad[72] = {0x80};
    size_t padding = (c->bytes % 64 < 56 ? 56 : 120) - c->bytes % 64;
    for (int i = 0; i < 8; i++) pad[padding + i] = (uint8_t)(bits >> (56 - 8 * i));
    pr_sha256_add(c, pad, padding + 8);
    for (int i = 0; i < 32; i++) out[i] = (uint8_t)(c->h[i / 4] >> (24 - 8 * (i % 4)));
}

void pr_sha256(const uint8_t *data, size_t len, uint8_t out[32]) {
    pr_sha256_ctx c;
    pr_sha256_init(&c);
    pr_sha256_add(&c, data, len);
    pr_sha256_end(&c, out);
}

/* ---- signing */

size_t pr_signed_text(char *out, size_t cap, const char *method, const char *path, size_t path_len, const char *query,
                      size_t query_len, const char body_hash[PR_HASH_CHARS + 1]) {
    int n = snprintf(out, cap, "overline-v1\n%s\n%.*s\n%.*s\n%s", method, (int)path_len, path, (int)query_len, query, body_hash);
    return n < 0 || (size_t)n >= cap ? 0 : (size_t)n;
}

int pr_sign_url(const pr_signer *k, const char *method, char *url, size_t cap, int64_t ts_ms,
                const uint8_t nonce[PR_NONCE_BYTES], const uint8_t body_hash[32]) {
    /* The path starts at the first slash after scheme://host. */
    const char *scheme_end = strstr(url, "://");
    if (!scheme_end) return -1;
    const char *path = strchr(scheme_end + 3, '/');
    if (!path) return -1;
    size_t len = strlen(url);

    char key[PR_KEY_CHARS + 1], nonce_text[PR_NONCE_CHARS + 1], hash_text[PR_HASH_CHARS + 1];
    pr_base64url(key, sizeof key, k->key, PR_KEY_BYTES);
    pr_base64url(nonce_text, sizeof nonce_text, nonce, PR_NONCE_BYTES);
    uint8_t empty[32];
    if (!body_hash) {
        pr_sha256(NULL, 0, empty);
        body_hash = empty;
    }
    pr_base64url(hash_text, sizeof hash_text, body_hash, 32);

    int added = snprintf(url + len, cap - len, "%skey=%s&ts=%lld&nonce=%s", strchr(path, '?') ? "&" : "?", key, (long long)ts_ms,
                         nonce_text);
    if (added < 0 || len + (size_t)added + 5 + PR_SIG_CHARS + 1 > cap) {
        url[len] = '\0';
        return -1;
    }
    len += (size_t)added;

    const char *q = strchr(path, '?');
    char text[PR_SIGNED_TEXT_MAX];
    size_t text_len = pr_signed_text(text, sizeof text, method, path, (size_t)(q - path), q + 1, strlen(q + 1), hash_text);
    if (!text_len) {
        url[len - (size_t)added] = '\0';
        return -1;
    }
    uint8_t sig[PR_SIG_BYTES];
    k->sign(k->ctx, (const uint8_t *)text, text_len, sig);
    memcpy(url + len, "&sig=", 5);
    len += 5;
    len += pr_base64url(url + len, cap - len, sig, PR_SIG_BYTES);
    return (int)len;
}

/* ---- the clock */

static int64_t days_from_civil(int64_t y, int m, int d) {
    /* Howard Hinnant's algorithm: days since 1970-01-01 in the proleptic Gregorian calendar. */
    y -= m <= 2;
    int64_t era = (y >= 0 ? y : y - 399) / 400;
    int64_t yoe = y - era * 400;
    int64_t doy = (153 * (m + (m > 2 ? -3 : 9)) + 2) / 5 + d - 1;
    int64_t doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    return era * 146097 + doe - 719468;
}

int pr_http_date(const char *text, int64_t *ms) {
    static const char MONTHS[] = "JanFebMarAprMayJunJulAugSepOctNovDec";
    char wday[4], mon[4], zone[4];
    int d, y, hh, mm, ss;
    if (!text || sscanf(text, "%3[A-Za-z], %d %3[A-Za-z] %d %d:%d:%d %3s", wday, &d, mon, &y, &hh, &mm, &ss, zone) != 8) return -1;
    if (strlen(wday) != 3 || strcmp(zone, "GMT") != 0) return -1;
    const char *found = strstr(MONTHS, mon);
    if (strlen(mon) != 3 || !found || (found - MONTHS) % 3) return -1;
    int m = (int)(found - MONTHS) / 3 + 1;
    if (d < 1 || d > 31 || y < 1970 || hh > 23 || mm > 59 || ss > 60 || hh < 0 || mm < 0 || ss < 0) return -1;
    *ms = ((days_from_civil(y, m, d) * 24 + hh) * 60 + mm) * 60000 + (int64_t)ss * 1000;
    return 0;
}

int pr_clock_set(pr_clock *c, const char *date, int64_t local_ms) {
    int64_t service_ms;
    if (pr_http_date(date, &service_ms) != 0) return -1;
    /* Date is to the second and was stamped up to a second before we read it: aim for the middle. */
    c->offset_ms = service_ms + 500 - local_ms;
    c->set = true;
    return 0;
}

int64_t pr_clock_now(const pr_clock *c, int64_t local_ms) {
    return local_ms + c->offset_ms;
}
