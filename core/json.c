#include "json.h"

#include <string.h>

#define MAX_DEPTH 16

static const char *ws(const char *p, const char *end) {
    while (p < end && (*p == ' ' || *p == '\t' || *p == '\n' || *p == '\r')) p++;
    return p;
}

static int hex4(const char *p, const char *end) {
    if (end - p < 4) return -1;
    int v = 0;
    for (int i = 0; i < 4; i++) {
        char c = p[i];
        int d = c >= '0' && c <= '9' ? c - '0' : c >= 'a' && c <= 'f' ? c - 'a' + 10 : c >= 'A' && c <= 'F' ? c - 'A' + 10 : -1;
        if (d < 0) return -1;
        v = v * 16 + d;
    }
    return v;
}

/* Reads the string starting at p (its opening quote), unescaping into out if out is not NULL.
 * Returns the end of the string (past its closing quote), or NULL if malformed or too long. */
static const char *string(const char *p, const char *end, char *out, size_t cap, size_t *len) {
    if (p >= end || *p != '"') return NULL;
    size_t n = 0;
    for (p++; p < end; p++) {
        unsigned char c = (unsigned char)*p;
        if (c == '"') {
            if (out) out[n] = '\0';
            if (len) *len = n;
            return p + 1;
        }
        if (c < 0x20) return NULL;
        uint32_t cp;
        if (c != '\\') {
            if (out && n + 1 >= cap) return NULL;
            if (out) out[n] = (char)c;
            n++;
            continue;
        }
        if (++p >= end) return NULL;
        switch (*p) {
        case '"': cp = '"'; break;
        case '\\': cp = '\\'; break;
        case '/': cp = '/'; break;
        case 'b': cp = '\b'; break;
        case 'f': cp = '\f'; break;
        case 'n': cp = '\n'; break;
        case 'r': cp = '\r'; break;
        case 't': cp = '\t'; break;
        case 'u': {
            int hi = hex4(p + 1, end);
            if (hi < 0) return NULL;
            p += 4;
            cp = (uint32_t)hi;
            if (cp >= 0xD800 && cp <= 0xDBFF) {
                if (end - p < 7 || p[1] != '\\' || p[2] != 'u') return NULL;
                int lo = hex4(p + 3, end);
                if (lo < 0xDC00 || lo > 0xDFFF) return NULL;
                cp = 0x10000 + ((cp - 0xD800) << 10) + ((uint32_t)lo - 0xDC00);
                p += 6;
            } else if (cp >= 0xDC00 && cp <= 0xDFFF) {
                return NULL;
            }
            break;
        }
        default:
            return NULL;
        }
        if (cp == 0) return NULL; /* a NUL would cut the string short */
        uint8_t utf8[4];
        size_t k;
        if (cp < 0x80) utf8[0] = (uint8_t)cp, k = 1;
        else if (cp < 0x800) utf8[0] = (uint8_t)(0xC0 | cp >> 6), utf8[1] = (uint8_t)(0x80 | (cp & 0x3F)), k = 2;
        else if (cp < 0x10000) utf8[0] = (uint8_t)(0xE0 | cp >> 12), utf8[1] = (uint8_t)(0x80 | (cp >> 6 & 0x3F)), utf8[2] = (uint8_t)(0x80 | (cp & 0x3F)), k = 3;
        else utf8[0] = (uint8_t)(0xF0 | cp >> 18), utf8[1] = (uint8_t)(0x80 | (cp >> 12 & 0x3F)), utf8[2] = (uint8_t)(0x80 | (cp >> 6 & 0x3F)), utf8[3] = (uint8_t)(0x80 | (cp & 0x3F)), k = 4;
        if (out && n + k >= cap) return NULL;
        if (out) memcpy(out + n, utf8, k);
        n += k;
    }
    return NULL;
}

static const char *number(const char *p, const char *end) {
    if (p < end && *p == '-') p++;
    if (p >= end || *p < '0' || *p > '9') return NULL;
    if (*p == '0') p++;
    else while (p < end && *p >= '0' && *p <= '9') p++;
    if (p < end && *p == '.') {
        if (++p >= end || *p < '0' || *p > '9') return NULL;
        while (p < end && *p >= '0' && *p <= '9') p++;
    }
    if (p < end && (*p == 'e' || *p == 'E')) {
        p++;
        if (p < end && (*p == '+' || *p == '-')) p++;
        if (p >= end || *p < '0' || *p > '9') return NULL;
        while (p < end && *p >= '0' && *p <= '9') p++;
    }
    return p;
}

static const char *literal(const char *p, const char *end, const char *word) {
    size_t n = strlen(word);
    return (size_t)(end - p) >= n && memcmp(p, word, n) == 0 ? p + n : NULL;
}

/* Returns the end of the value starting at p, or NULL if malformed. */
static const char *value(const char *p, const char *end, int depth) {
    if (p >= end || depth > MAX_DEPTH) return NULL;
    switch (*p) {
    case '"': return string(p, end, NULL, 0, NULL);
    case 't': return literal(p, end, "true");
    case 'f': return literal(p, end, "false");
    case 'n': return literal(p, end, "null");
    case '{':
    case '[': {
        bool obj = *p == '{';
        char close = obj ? '}' : ']';
        p = ws(p + 1, end);
        if (p < end && *p == close) return p + 1;
        for (;;) {
            if (obj) {
                p = string(p, end, NULL, 0, NULL);
                if (!p) return NULL;
                p = ws(p, end);
                if (p >= end || *p != ':') return NULL;
                p = ws(p + 1, end);
            }
            p = value(p, end, depth + 1);
            if (!p) return NULL;
            p = ws(p, end);
            if (p < end && *p == ',') {
                p = ws(p + 1, end);
                continue;
            }
            return p < end && *p == close ? p + 1 : NULL;
        }
    }
    default: return number(p, end);
    }
}

bool pr_json_parse(const char *text, size_t len, pr_json *out) {
    const char *end = text + len, *p = ws(text, end);
    const char *after = value(p, end, 0);
    if (!after || ws(after, end) != end) return false;
    out->p = p;
    out->n = (size_t)(after - p);
    return true;
}

/* Walks the members of an object or the elements of an array, which must already be well formed
 * (every pr_json came from pr_json_parse). For each, sets *key (objects only) and *item, and stops
 * when visit returns true. */
static bool walk(pr_json v, char open, bool (*visit)(const char *key, size_t key_len, pr_json item, void *ctx), void *ctx) {
    const char *p = v.p, *end = v.p + v.n;
    if (p >= end || *p != open) return false;
    p = ws(p + 1, end);
    while (p < end && *p != '}' && *p != ']') {
        const char *key = NULL;
        size_t key_len = 0;
        if (open == '{') {
            key = p;
            p = string(p, end, NULL, 0, NULL);
            key_len = (size_t)(p - key);
            p = ws(ws(p, end) + 1, end); /* past the colon */
        }
        const char *after = value(p, end, 0);
        if (!after) return false;
        if (visit(key, key_len, (pr_json){p, (size_t)(after - p)}, ctx)) return true;
        p = ws(after, end);
        if (p < end && *p == ',') p = ws(p + 1, end);
    }
    return false;
}

typedef struct {
    const char *key;
    size_t index;
    pr_json found;
} search;

static bool key_matches(const char *key, size_t key_len, pr_json item, void *ctx) {
    search *s = ctx;
    char name[64];
    if (!string(key, key + key_len, name, sizeof name, NULL) || strcmp(name, s->key) != 0) return false;
    s->found = item;
    return true;
}

static bool index_matches(const char *key, size_t key_len, pr_json item, void *ctx) {
    (void)key, (void)key_len;
    search *s = ctx;
    if (s->index-- > 0) return false;
    s->found = item;
    return true;
}

bool pr_json_member(pr_json obj, const char *key, pr_json *out) {
    search s = {.key = key};
    if (!walk(obj, '{', key_matches, &s)) return false;
    *out = s.found;
    return true;
}

bool pr_json_index(pr_json arr, size_t i, pr_json *out) {
    search s = {.index = i};
    if (!walk(arr, '[', index_matches, &s)) return false;
    *out = s.found;
    return true;
}

bool pr_json_string(pr_json v, char *out, size_t cap) {
    return cap > 0 && string(v.p, v.p + v.n, out, cap, NULL) == v.p + v.n;
}

bool pr_json_int(pr_json v, int64_t *out) {
    const char *p = v.p, *end = v.p + v.n;
    bool negative = p < end && *p == '-';
    if (negative) p++;
    if (p >= end) return false;
    uint64_t n = 0;
    for (; p < end; p++) {
        if (*p < '0' || *p > '9') return false;
        if (n > (UINT64_MAX - 9) / 10) return false;
        n = n * 10 + (uint64_t)(*p - '0');
    }
    if (n > (uint64_t)INT64_MAX) return false;
    *out = negative ? -(int64_t)n : (int64_t)n;
    return true;
}
