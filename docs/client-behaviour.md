# Client behaviour

What every Radio shows and plays, so that each one looks and sounds like the same kind of radio.

**This is not part of the wire spec.** [Overline](protocol.md) covers only what goes over the wire. Either person may change this page on an issue, without an RFC. The rules here came from the [R1 doc's sounds and screen states](Rabbit%20R1%20Walkie-Talkie%20Research%20and%20Design.md) and were settled on #112, #117, #124 and #138.

## States and sounds

| Moment | Sound | Screen |
|---|---|---|
| Not joined to the Channel: starting up, or a drop that lasts more than 2 s | Silence | Grey, CONNECTING |
| The Account is closed (below) | Silence | Grey, CLOSED |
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
- **Colours:** CONNECTING `#555555`, CLOSED `#555555`, READY `#4A4A4A`, … `#6A6A6A`, TALKING `#C62828`, LISTENING `#2E7D32`, with white text. NOT CONNECTED and WAIT are amber `#C77C02` with dark text `#1C1C1C`, because white on that amber is only about 3:1.
- **The talk button** is orange `#E86A1C`, labelled HOLD TO TALK.
- **A Member's name** is the last name this Radio saw for that sender id, even after they go off the Channel. "Someone" only if it never saw one.

## Playback

Playback starts 80 ms after the first Frame of a Turn arrives, to absorb uneven delivery. This is a starting value for Wi-Fi; the hack day measurements will say whether mobile data needs more.

## Waking for a Turn

Only a Radio that can be woken ([Overline](protocol.md#waking-a-radio)), such as the iPhone app, does these. From [RFC 0005](rfcs/0005-waking-a-radio.md), #296.

- **On the push, it shows the Channel name** from its own Channel list ("kitchen") as who is talking, then the Talker's name as soon as `replay` gives it.
- **It plays the kept Frames at normal speed,** from the start of the Turn, then the live ones straight after, a little behind the other Members.
- **With nothing to hear** (`replay` with `frames: 0`), it leaves again at once, quietly.
- **A press while it is still playing a replay** cuts off what is left of the replay, since the person has chosen to talk, and asks for the Floor as usual.

## Transcripts

- **The newest Transcript is always shown** with the Talker's name, at least until the next one. Older ones may sit below it where there is room.
- **There is no per-Radio show/hide.** The only control is the Channel's Private control (below).
- **Each shows its time:** "7:51" today, "Yesterday 7:51", then "Tue 3 Dec 7:51", in the Radio's own time zone.
- **Coming on the Channel,** the `transcripts` list replaces whatever the Radio was showing.

## Transcripts paused

When the Account's Transcripts are paused ([Overline](protocol.md#transcripts-paused)):

- **A steady line where the newest Transcript sits:** "Transcripts paused until 1:00 pm". The time is `resumes` in the Radio's own time zone, in the format it shows Transcript times in, with "tomorrow" when it falls on the next day there. 00:00 UTC is 1:00 pm in New Zealand in summer and 4:00 pm the day before in California, so the Radio never says "until midnight" or "until tomorrow" on its own. Older Transcripts stay listed below it.
- **No sound, no colour, nothing on the talk button.** Nobody on the Channel did anything, so there is no chime as there is for Private. The screen states and sounds of every Turn are as before.
- **The Talker whose Turn was refused** sees the same line, not an error.
- **When it clears,** at `resumes` or on `paused` with `on: false`, the line goes quietly, and the next Turn's Transcript appears as usual.
- **A dimmed screen is not brightened** for it, and a sleeping R1 is not woken.
- **The Private chip is separate.** A Private Channel shows its chip as before, and the paused line shows as well, since it is about the Account and matters as soon as Private is turned off.

From [RFC 0007](rfcs/0007-transcripts-paused.md), #341.

## Private

- **The Private control** is a small chip that reads "Private: off" (an open padlock, quiet) or "Private: on" (a closed padlock, filled), the same width both ways. One tap flips it, with no confirm.
- **The filled chip is the steady marker** while the Channel is Private; there is no separate label.
- **When the mode changes,** every Radio shows a line like "Bob turned Private on" or "Bob turned transcripts back on" for 5 s, and plays a short two-note chime: falling for Private, rising for Transcribe.
- **A dimmed screen brightens** for the change; a sleeping R1 is not woken for it.

## Account closed

When the Radio's Account is closed ([Overline](protocol.md#closed-accounts)): it is closed with the reason `closed`, or a request gets 423 `Account closed`. From [RFC 0008](rfcs/0008-account-closed.md), #390.

- **One steady line where the newest Transcript sits:** "This Account isn't open just now. Ask its Owner." These are the Portal's words to a Person with no role, so a family hears the same thing on the Radio and in the Portal.
- **The screen is grey** `#555555`, as CONNECTING, but reads CLOSED, so nobody waits for a connection that won't come. The Channel name stays.
- **No sound when it closes,** no alarm, no red or amber. A dimmed screen is not brightened, and a sleeping R1 is not woken.
- **It checks again every `Retry-After`** while in use (60 s after a close, which carries none), and once when it comes back into use, with the request that comes first in its flow: a paired Radio fetches its Channel list, a Radio joined by name joins. It never checks sooner.
- **The talk button** gives the low double buzz it gives with no connection, since the press didn't go anywhere. A press also checks again, at most once a minute, so someone who has just been told it's open again can try at once.
- **It stays off its pairing screen.** It keeps its key, its Channel list and its Channel. Never the pairing screen, never "archived", and never a reason or a date.
- **When it opens again,** the Radio goes back to its Channel quietly, as after any reconnect, and the line goes.
- **After erasure,** the 403 `Not paired` takes the Radio to its pairing screen as for any unknown key. That is right: the Radio is free to be added to another Account.
- **Signing in to a closed Account** (talk.html, the phone apps) shows the same line in place of the sign-in's answer, and binds nothing.

## The Channel list

A paired Radio fetches a new Channel list at the times [Overline lists](protocol.md#the-channel-list), such as after a `channels` message or a refused join. It then compares the list with the Channel it is on, by the Channel's reference:

- **Its Channel is still listed:** it stays on it and leaves the connection alone. A renamed Channel is still listed, because its reference is the same and only its Channel name changed. The Radio shows the new name.
- **Its Channel is gone from the list:** it leaves that Channel and joins the first Channel on the list.
- **The list is empty:** a Radio paired by code shows its pairing screen. A signed-in Radio shows "Signed in as pat@example.com. Ask an Admin to give you Channels" instead, and never a Pairing code.

Decided on #291.

## Signing in

Only a Radio that a person can sign in on (talk.html, the phone apps) does these. The R1 and the puck never sign in, and show only the Pairing code. From [RFC 0006](rfcs/0006-signed-in-radio.md), #317.

- **The pairing screen gains a second way in.** The Pairing code stays first; beneath it, "Or sign in, if an Admin has added you".
- **Choosing an Account** shows the `choose` answer's names as a plain list.
- **While signed in,** the Radio's settings show "Signed in as pat@example.com, in The Barlows" and a **Sign out** button. Sign out asks once ("This Radio will leave all your Channels"), then signs out.
- **The refusals** show their words in the site's voice: `Not in an Account` as "Ask an Admin to add you", with the email; `Already paired` as "This Radio is already set up. Ask an Admin to link it to you"; `Name taken` and `Bad name` by asking for another name.
- **A Radio never suggests a name from the Person's email,** since every Member hears it.
- **After a 410, it never signs in again by itself.** It forgets its key, makes a new one and shows its pairing screen with the sign-in beneath. A person has to choose to sign in again, so a lost phone an Admin removed doesn't come straight back.
