# Client behaviour

What every Radio shows and plays, so that each one looks and sounds like the same kind of radio.

**This is not part of the wire spec.** [Overline](protocol.md) covers only what goes over the wire. Either person may change this page on an issue, without an RFC. The rules here came from the [R1 doc's sounds and screen states](Rabbit%20R1%20Walkie-Talkie%20Research%20and%20Design.md) and were settled on #112, #117, #124 and #138.

## States and sounds

| Moment | Sound | Screen |
|---|---|---|
| Not joined to the Channel: starting up, or a drop that lasts more than 2 s | Silence | Grey, CONNECTING |
| Button down with no connection | Low double buzz | Amber, NOT CONNECTED |
| Button down, waiting for `granted` | Silence | Pale grey, … |
| `granted` | Squelch chirp | Red, TALKING |
| `denied` | Busy tone | Amber, WAIT |
| First Frame of someone's Turn | Short kerchunk, then speech | Green, LISTENING and their name |
| `end` of someone else's Turn | Roger beep and squelch tail | Grey, READY |

The Talker does not play the roger beep for their own Turn. When the button comes up before `granted`, skip the chirp.

## The same on every Radio

Decided on #112:

- **A short drop** keeps the current screen for up to 2 s while the Radio rejoins. Only after that does it show CONNECTING.
- **Colours:** CONNECTING `#555555`, READY `#4A4A4A`, … `#6A6A6A`, TALKING `#C62828`, LISTENING `#2E7D32`, with white text. NOT CONNECTED and WAIT are amber `#C77C02` with dark text `#1C1C1C`, because white on that amber is only about 3:1.
- **The talk button** is orange `#E86A1C`, labelled HOLD TO TALK.
- **A Member's name** is the last name this Radio saw for that sender id, even after they go off the Channel. "Someone" only if it never saw one.

## Playback

Playback starts 80 ms after the first Frame of a Turn arrives, to absorb uneven delivery. This is a starting value for Wi-Fi; the hack day measurements will say whether mobile data needs more.

## Transcripts

- **The newest Transcript is always shown** with the Talker's name, at least until the next one. Older ones may sit below it where there is room.
- **There is no per-Radio show/hide.** The only control is the Channel's Private control (below).
- **Each shows its time:** "7:51" today, "Yesterday 7:51", then "Tue 3 Dec 7:51", in the Radio's own time zone.
- **Coming on the Channel,** the `transcripts` list replaces whatever the Radio was showing.

## Private

- **The Private control** is a small chip that reads "Private: off" (an open padlock, quiet) or "Private: on" (a closed padlock, filled), the same width both ways. One tap flips it, with no confirm.
- **The filled chip is the steady marker** while the Channel is Private; there is no separate label.
- **When the mode changes,** every Radio shows a line like "Bob turned Private on" or "Bob turned transcripts back on" for 5 s, and plays a short two-note chime: falling for Private, rising for Transcribe.
- **A dimmed screen brightens** for the change; a sleeping R1 is not woken for it.

## The Channel list

A paired Radio fetches a new Channel list at the times [Overline lists](protocol.md#the-channel-list), such as after a `channels` message or a refused join. It then compares the list with the Channel it is on, by the Channel's reference:

- **Its Channel is still listed:** it stays on it and leaves the connection alone. A renamed Channel is still listed, because its reference is the same and only its Channel name changed. The Radio shows the new name.
- **Its Channel is gone from the list:** it leaves that Channel and joins the first Channel on the list.
- **The list is empty:** it shows its pairing screen.

Decided on #291.
