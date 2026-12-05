/* Just enough JSON (RFC 8259) to read the service's answers to a Radio: find a member, index an
 * array, read a string or an integer. Reads in place, allocates nothing, and is strict: anything
 * malformed reads as missing. */
#ifndef PR_JSON_H
#define PR_JSON_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

/* One JSON value, as its text. */
typedef struct {
    const char *p;
    size_t n;
} pr_json;

/* The whole of text as one value, with white space around it allowed. False if it isn't one. */
bool pr_json_parse(const char *text, size_t len, pr_json *out);

/* The value of key in an object. The first one wins if the key is there twice. */
bool pr_json_member(pr_json obj, const char *key, pr_json *out);

/* The i-th element of an array, counting from 0. */
bool pr_json_index(pr_json arr, size_t i, pr_json *out);

/* A string, unescaped into UTF-8. False if v isn't a string, holds a NUL, or doesn't fit in cap
 * with its terminator. */
bool pr_json_string(pr_json v, char *out, size_t cap);

/* A whole number that fits in 64 bits, with no fraction or exponent. */
bool pr_json_int(pr_json v, int64_t *out);

#endif
