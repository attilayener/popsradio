#!/usr/bin/env python3
"""Asks for the Wi-Fi name and password and writes them to sdkconfig (gitignored)."""
import getpass, pathlib, re

path = pathlib.Path(__file__).with_name("sdkconfig")
text = path.read_text()
quote = lambda v: '"' + v.replace("\\", "\\\\").replace('"', '\\"') + '"'
for key, value in (("PR_WIFI_SSID", input("Wi-Fi name (2.4 GHz): ")), ("PR_WIFI_PASSWORD", getpass.getpass("Wi-Fi password (hidden): "))):
    text, n = re.subn(rf"^CONFIG_{key}=.*$", lambda _: f"CONFIG_{key}={quote(value)}", text, flags=re.M)
    assert n == 1, f"CONFIG_{key} not found in sdkconfig: build once first"
path.write_text(text)
print("Saved to", path)
