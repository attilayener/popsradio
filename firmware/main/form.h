/* Reads the fields of a form a browser posts (application/x-www-form-urlencoded). Plain C with no
 * ESP-IDF in it, so render/ tests it on a computer. */
#ifndef FORM_H
#define FORM_H

#include <stdbool.h>
#include <stddef.h>

/* Copies the value of `key` in `body` into `out`, with + and %XX decoded. False when the key is
 * missing or its value needs more than size - 1 bytes. */
bool form_value(const char *body, const char *key, char *out, size_t size);

#endif
