#include "form.h"

#include <string.h>

static int hex(char c) {
    if (c >= '0' && c <= '9') return c - '0';
    if (c >= 'a' && c <= 'f') return c - 'a' + 10;
    if (c >= 'A' && c <= 'F') return c - 'A' + 10;
    return -1;
}

bool form_value(const char *body, const char *key, char *out, size_t size) {
    size_t key_len = strlen(key);
    for (const char *p = body; *p;) {
        const char *end = strchr(p, '&');
        if (!end) end = p + strlen(p);
        if ((size_t)(end - p) > key_len && !strncmp(p, key, key_len) && p[key_len] == '=') {
            size_t n = 0;
            for (const char *c = p + key_len + 1; c < end; c++) {
                char ch = *c;
                if (ch == '+') {
                    ch = ' ';
                } else if (ch == '%' && end - c > 2 && hex(c[1]) >= 0 && hex(c[2]) >= 0) {
                    ch = (char)(hex(c[1]) * 16 + hex(c[2]));
                    c += 2;
                }
                if (n + 1 >= size) return false;
                out[n++] = ch;
            }
            out[n] = '\0';
            return true;
        }
        p = *end ? end + 1 : end;
    }
    return false;
}
