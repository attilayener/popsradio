/* Checks main/form.c, which reads the Wi-Fi name and password a phone posts to the setup page. */
#include <assert.h>
#include <stdio.h>
#include <string.h>

#include "form.h"

int main(void) {
    char out[33];
    assert(form_value("ssid=Pop%27s+house&pass=a%26b%3Dc", "ssid", out, sizeof out) && !strcmp(out, "Pop's house"));
    assert(form_value("ssid=Pop%27s+house&pass=a%26b%3Dc", "pass", out, sizeof out) && !strcmp(out, "a&b=c"));
    assert(form_value("ssid=x&pass=", "pass", out, sizeof out) && !strcmp(out, ""));  /* an open network */
    assert(!form_value("ssid=x", "pass", out, sizeof out));                           /* missing */
    assert(!form_value("passx=1", "pass", out, sizeof out));                           /* another key */
    assert(form_value("a=1&ssid=100%", "ssid", out, sizeof out) && !strcmp(out, "100%")); /* a bare % */
    assert(!form_value("ssid=0123456789012345678901234567890123", "ssid", out, sizeof out)); /* 34 bytes */
    puts("form: ok");
    return 0;
}
