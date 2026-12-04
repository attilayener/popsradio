#!/usr/bin/env python3
"""Print the copy a visitor reads on each marketing page, one line per element.

    python3 .claude/skills/pmm/copy.py [page.html ...]

Each line is `page:line [tag] text`, so a finding can cite where the words live.
Titles and meta descriptions are included because they are the copy in a search
result or a shared link. Links print their target, so dead anchors can be found.

It does not print copy held in <script>: the stages under "How we get there" in
index.html and the tap-a-part text in build.html. Read those in the file.
"""
import html
import re
import sys

PAGES = sys.argv[1:] or ["index.html", "tinker.html", "build.html"]
BLOCK = "h1|h2|h3|h4|h5|p|li|a|button|figcaption|summary|th|td|dt|dd|title|div|label"


def blank(match):
    # Keep the newlines so line numbers still match the file.
    return "\n" * match.group(0).count("\n")


for page in PAGES:
    src = open(page, encoding="utf-8").read()
    for meta in re.finditer(r'<meta[^>]+(?:name|property)="([^"]*(?:description|title))"[^>]+content="([^"]*)"', src):
        line = src.count("\n", 0, meta.start()) + 1
        print(f"{page}:{line} [meta {meta.group(1)}] {html.unescape(meta.group(2))}")
    src = re.sub(r"(?s)<(script|style)\b.*?</\1>|<!--.*?-->", blank, src)
    marks = list(re.finditer(rf"<({BLOCK})\b[^>]*>", src))
    for i, mark in enumerate(marks):
        end = marks[i + 1].start() if i + 1 < len(marks) else len(src)
        text = html.unescape(re.sub(r"<[^>]+>", " ", src[mark.end():end]))
        text = " ".join(text.split())
        if text:
            line = src.count("\n", 0, mark.start()) + 1
            href = re.search(r'href="([^"]*)"', mark.group(0))
            tag = mark.group(1) + (" -> " + href.group(1) if href else "")
            print(f"{page}:{line} [{tag}] {text}")
