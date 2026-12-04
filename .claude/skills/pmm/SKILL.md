---
name: pmm
description: Use when reviewing, critiquing or checking the copy on the Pop's Radio website (index.html, tinker.html, build.html), when asked for a product marketing or PMM read of the site, when a pull request changes words on those pages, or when a design decision, price or project status has changed and the site may now be out of date.
---

# PMM review of the Pop's Radio site

A review of the words a visitor reads at `popsradio.chrisbarlow.nz`. The copy is already plain and honest about its limits. The job is to find where it is wrong, out of date, unclear to its reader, or leaves that reader with nothing to do. It is not to make it sound more like marketing.

## Who reads each page

| Page | Reader | What they want to know |
|---|---|---|
| `index.html` | A family member choosing something for an older relative. Not technical. Pop does not read the site | Would Pop use it, is it safe and private, what does it cost, how do I get one |
| `tinker.html` | Someone who would open the case | What plugs in, what it can and can't do, what stays locked |
| `build.html` | Someone checking the detail: costs, the board, the mesh, what is still unproven | Are the numbers real, what is decided, what could change |
| The printed card, inside `index.html` | Pop | How to use the radio, in his words |

`talk.html` is the browser Radio, an app. Review it only when asked.

## What the product is up against

A family today uses a mobile phone (too fiddly for Pop), a pair of UHF walkie-talkies (simpler within a kilometre or two, the site says so), or a landline. A monitored medical alarm is not a rival: the radio sits beside one. Copy that blurs that line is the most serious kind of finding.

## Where the truth is

Check the copy against these, not against memory or against another page.

| Claim about | Source |
|---|---|
| What is decided, prices, kits, cards, the mesh, what is still to prove | `docs/Design Decisions.md` |
| What is built and working today, stage dates | `README.md`, "Where it's at" |
| What the service does today: encryption, Transcripts, Private mode | `docs/protocol.md`, including "Temporary for the hack day" |
| Channel prices | `docs/Walkie-Talkie Service Design.md` |
| Who may build and sell | `COMMERCIAL.md` |

When two sources disagree, `docs/protocol.md` wins for what the service does today and `docs/Design Decisions.md` wins for prices and what is decided. Report the disagreement as a finding of its own, because the losing document needs fixing too. A number with no source in this table, such as a delay or a rival's price, may be in `reports/`. If you can't trace it, list it as "Not checked".

## Steps

1. Run `python3 .claude/skills/pmm/copy.py` from the repo root. It prints every piece of copy as `page:line [tag] text`, including titles, share-card descriptions and each link's target. Pass page names to narrow it. It skips copy held in `<script>`: read the `PLAN` stages in `index.html` and the tap-a-part text in `build.html` in the files.
2. Read the sources above that the copy makes claims about.
3. Work through the seven checks below, in order.
4. Report in the shape under "The report". Edit a page only when asked to: the pages are `lane:web` and changes go through an issue.

## The seven checks

1. **Promises that must hold.** Every mention of safety, privacy or looking out for Pop. The site promises: not an emergency alarm, call 111; no fall detection, listening, camera or location; the red light is on whenever the microphone can hear; Pop decides. Flag any sentence that weakens one, and any that the sources contradict.
2. **Status, in both directions.** Compare each "built", "decided", "tested", "works" and "nothing is built yet" against the README. Copy can claim too much. It can also claim too little after a stage is done.
3. **Numbers.** List every price, size, time and count with its page and line. Flag any that differ between pages, or from the source. Flag a number that misleads without being wrong, such as a kit price shown without what it leaves out.
4. **One reader per page.** For each section, name which reader from the table it is for. Flag detail meant for another page's reader, and words the reader would not know and the page has not explained.
5. **The first screen.** For each page, the title, share-card description, headline and first paragraph must say what it is, who it is for and why it is better than a phone. Read them cold.
6. **The next step.** Follow each button and link a reader would press. Flag dead anchors, and any section that ends with the reader interested and nowhere to go.
7. **Voice.** The site uses short sentences, common words, New Zealand English, named people (Pop, Chris), and it states limits where it makes the claim. Flag a line that drifts from that. A rewrite must be in that voice, and must keep its caveat.

## The report

Open with one paragraph: is the copy fit for its readers today, and what are the one or two things to fix first.

Then the findings, most serious first. Checks 1 to 3 outrank 4 to 7. Each finding has these parts:

- **Where.** `page:line` and the words, quoted.
- **What's wrong.** One or two sentences, with the source it conflicts with as `file:line` when there is one.
- **Rewrite.** The replacement words, ready to paste.
- **Checked.** "Confirmed" when you read the source yourself, "Not checked" with what would settle it otherwise.

End with **Decisions for Chris and Richard**: findings where the words depend on something only a person can settle, such as how to describe a thing that isn't built, or where a sign-up should go.

Say which pages and which checks you covered. If you skipped one, say so.

## Example finding

> **Where.** `index.html` Questions, "Can anyone listen in?": "The service in the middle passes messages on but can't open them."
> **What's wrong.** That is the design. Today the Channel service can hear audio: `docs/protocol.md:606` lists "TLS only; the service can hear audio" as temporary, with sealing in #156.
> **Rewrite.** "Not other people. The design locks each message on the radio, so our service can't open it. That lock isn't built yet: today's test radios use an ordinary encrypted connection."
> **Checked.** Confirmed against `docs/protocol.md`.
