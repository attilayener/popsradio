// The browser Radio's connection to one Channel, protocol v0.1 (docs/protocol.md).
// No DOM: it runs in the page and, for tests, in Node against `wrangler dev`.
//
//   const radio = new Radio({ base, token, channel, name, source, sink, onChange });
//   radio.start();  radio.press();  radio.release();  radio.stop();
//
// source: where our audio comes from. source.start(push) is called when the talk
//   button goes down, and push(pcm) is called with each 640-byte (20 ms) Frame of
//   audio, from then until source.stop(). Pre-roll is kept here, in the Turn.
// sink: where heard audio goes. sink.frame({ sender, spurt, seq, audio }) for each
//   heard Frame, and sink.end(who) when a Turn ends. Both optional.
// onChange(view): called whenever what the screen shows may have changed.
// onSent({ who, spurt, frames }): our own Turn has ended (the service's end came
//   back). frames is the audio of every Frame it sent, Pre-roll first, in seq order,
//   for its Transcript. Not called for a Turn lost to a drop: we're no longer a Member.
//   Nor while the Channel is Private: no Turn is sent for a Transcript then.
// onTranscript({ who, spurt, name, text, at, you }): the service's transcript of a Turn,
//   anyone's, our own included. at is when the Turn ended, ms since 1970.
// onTranscripts(list): coming on the Channel, its last 20 Transcripts, oldest first,
//   each { who, spurt, name, text, at }. They replace whatever was shown.
// onPrivate({ on, name }): a Member flipped the Channel's mode: on is true for Private,
//   false for Transcribe, and name is who flipped it. radio.setPrivate(on) flips it.
// Transcripts paused (#370): view().paused is when the Account's Transcripts resume (ms
//   since 1970), or null. Set by `paused` and by radio.pause(resumes) after a 429; cleared
//   at that time, by `paused` off, and on every joined. While set, onSent isn't called.
//   Turns themselves never change.
//
// now(): the time, ms since 1970, by which a pause ends; the page gives a paired Radio the
//   service's clock. Date.now() if not given.
//
// Joined by reference (RFC 0004), as a paired browser is:
// connectUrl(): an async function giving the signed /ref/<ref>/ws URL, called afresh for
//   every join, since each signature has its own ts and nonce. Without it the Radio joins
//   by name, /channel/<channel>/ws.
// onListStale(why): the Radio's Channel list may be out of date, so the page fetches it:
//   "channels" (the service's channels message), "archived" or "deleted" (the service
//   closed the Channel), "removed" (an Admin removed this Radio: the list answers 410), or "refused" (the join closed before joined: a browser can't see
//   why, and 403, 404 and 410 are all answered by the list). Only joined by reference.
// radio.relabel(name): the Channel was renamed; only the label shown changes.
//
// A closed Account (RFC 0008, #449): a close with `closed`, or radio.accountClosed(ms) when the
// page gets a 423, shows CLOSED (view().closed) until a join succeeds. gate: the page's
// AccountClosed (talk-closed.js), shared with its Channel list, so nothing checks sooner than
// Retry-After. Joined by name, the Radio checks by joining, every 60 s, and a press checks at
// most once a minute. Joined by reference, it asks for the list instead (onListStale("closed"),
// or "press"), and joins again when the page calls radio.reopen().

import { channelUrl, backoffMs, readFrame, agreedVersion, SUBPROTOCOL, PING_MS, PONG_TIMEOUT_MS } from "./talk-wire.js";
import { Turn } from "./talk-turn.js";
import { keptList } from "./talk-transcript.js";
import { AccountClosed, CLOSED_WAIT_MS } from "./talk-closed.js";

export const STATES = {
  CONNECTING: "CONNECTING",
  NOT_CONNECTED: "NOT CONNECTED",
  READY: "READY",
  ASKING: "…",
  TALKING: "TALKING",
  WAIT: "WAIT",
  LISTENING: "LISTENING",
  CLOSED: "CLOSED",
};

/** A drop keeps the screen it had for this long while the Radio rejoins (decided on #112). */
export const DROP_GRACE_MS = 2000;

export class Radio {
  constructor({
    base, token, channel, name, source, sink = null, onChange = () => {},
    onSent = null, onTranscript = null, onTranscripts = null, onPrivate = null, WebSocketImpl = globalThis.WebSocket,
    connectUrl = null, onListStale = null, now = () => Date.now(), gate = new AccountClosed(),
  }) {
    Object.assign(this, { base, token, channel, name, source, sink, onChange, onSent, onTranscript, onTranscripts, onPrivate, WebSocketImpl, connectUrl, onListStale, now, gate });
    this.shut = gate.isClosed; // the Account is closed: CLOSED until a join succeeds
    this.private = false; // the Channel's mode, as the service last gave it
    this.paused = null; // when the Account's Transcripts resume, while they're paused
    this.ws = null;
    this.running = false;
    this.attempt = 0;
    this.you = 0;
    this.members = new Map();
    this.names = new Map(); // the last name seen for each sender id, kept after a Member leaves
    this.talker = null;
    this.buttonDown = false;
    this.waiting = false; // denied while the button is still down
    // Each press is its own Turn. A Turn's floor is sent only when nothing is owed:
    // no floor still unanswered (asking), and no own end still to come (holder). The
    // service answers in order, so each granted, denied and end then reaches the
    // Turn it answers, even when the button is pressed again quickly.
    this.turn = new Turn(0); // the latest press
    this.asking = null; // the Turn whose floor is unanswered
    this.holder = null; // the Turn that was granted, until our end comes back
    this.spurt = -1;
    this.framesHeard = 0;
    this.note = "";
    this.status = STATES.CONNECTING;
    this.timers = new Set();
  }

  start() {
    this.running = true;
    if (!this.shut) return this.#connect();
    // Started while closed (left, and joined again): no check before the gate allows.
    this.#refresh();
    if (this.connectUrl) this.onListStale?.("closed"); // the page's list waits for the gate
    else this.#timer("reconnect", this.gate.waitLeft(), () => this.#connect());
  }

  stop() {
    this.running = false;
    this.signing = null;
    this.#stopSource();
    for (const t of this.timers) clearTimeout(t);
    this.timers.clear();
    const ws = this.ws;
    this.ws = null;
    ws?.close(1000, "bye");
  }

  /** The browser says the network went away: don't wait 40 s for a missing pong. */
  networkDown() {
    const ws = this.ws;
    if (!ws) return;
    this.#dropped("network down");
    ws.close(1000);
  }

  /** The browser says the network is back: try now, not at the end of a long backoff. */
  networkUp() {
    if (!this.running || this.ws || this.gate.isClosed) return; // closed: the gate says when to check
    this.attempt = 0;
    this.#clearTimer("reconnect");
    this.#connect();
  }

  /** Talk button down. */
  press() {
    if (this.buttonDown) return;
    this.buttonDown = true;
    if (!this.you && this.shut) {
      // Closed: the press went nowhere. It checks again, at most once a minute, for someone
      // just told it's open (docs/client-behaviour.md "Account closed").
      if (this.gate.pressChecks()) this.#check("press");
      return this.#refresh();
    }
    if (!this.you) {
      this.note = "Press again once connected";
      return this.#show(STATES.NOT_CONNECTED);
    }
    this.waiting = false;
    this.note = "";
    const t = (this.turn = new Turn(this.you));
    t.wasPrivate = this.private; // a Turn that was Private at any point is never sent for a Transcript
    t.spurt = this.spurt;
    t.press(); // floor, sent now or once nothing is owed
    this.spurt = t.spurt;
    t.floorDue = true;
    this.source?.start((pcm) => this.#send(t.frame(pcm)));
    this.#pump();
    this.#refresh();
  }

  /** Talk button up. */
  release() {
    if (!this.buttonDown) return;
    this.buttonDown = false;
    this.waiting = false;
    // An encoding source (codec 1) may still hold the last 20 ms or so: it stops the
    // microphone now and sends those first, then the Turn lets go (end, or wait for
    // the answer to floor). A plain source stops at once.
    const t = this.turn;
    const letGo = () => { if (this.you) this.#send(t.release()); };
    const draining = this.source?.finish?.();
    if (draining) draining.then(letGo);
    else {
      this.#stopSource();
      letGo();
    }
    if (this.talker === this.you && this.you) this.talker = null; // our own end follows from the service
    this.#refresh();
  }

  /** The Channel was renamed: a new label, the same Channel. */
  relabel(channel) {
    this.channel = channel;
    this.#refresh();
  }

  /** The Private control (#136). The mode changes when the service's private comes back. */
  setPrivate(on) {
    this.#send([{ t: "private", on }]);
  }

  /** The Account's Transcripts are paused until `resumes` (ms since 1970): from `paused` or a 429. */
  pause(resumes) {
    // By the service's clock (protocol, "Transcripts Paused") when the page gives one: a paired
    // browser's now() carries the offset it learnt from Date. Joined by name it signs nothing, so it
    // has only its own clock: one that's early clears the line early, and the next Turn's 429 sets it again.
    const left = resumes - this.now();
    if (left <= 0) return this.#resume();
    this.paused = resumes;
    this.#timer("resume", left, () => this.#resume());
    this.#refresh();
  }

  #resume() {
    this.#clearTimer("resume");
    if (this.paused == null) return;
    this.paused = null;
    this.#refresh();
  }

  /**
   * The Account is closed (RFC 0008): a close with `closed` (60 s), or a 423 the page got, with
   * its wait. Off the Channel, quietly, with no reason shown; the Channel name stays.
   */
  accountClosed(retryMs = CLOSED_WAIT_MS) {
    const wait = this.gate.closed(retryMs);
    this.shut = true;
    const ws = this.ws;
    if (ws) {
      this.#teardown();
      ws.close(1000);
    }
    this.signing = null;
    this.#clearTimer("grace");
    this.#clearTimer("reconnect");
    this.note = "";
    this.dropNote = "";
    if (this.running) {
      if (this.connectUrl) this.onListStale?.("closed"); // the page's list waits for the gate
      else this.#timer("reconnect", wait, () => this.#connect());
    }
    this.#refresh();
  }

  /** The page's list came while closed: the Account is open, so join now. CLOSED until it does. */
  reopen() {
    if (!this.running || !this.shut || this.ws || this.signing) return;
    this.attempt = 0;
    this.#clearTimer("reconnect");
    this.#connect();
  }

  /** A check while closed: by reference the page's list, by name a join. */
  #check(why) {
    if (this.connectUrl) return this.onListStale?.(why);
    if (this.ws || this.signing) return;
    this.#clearTimer("reconnect");
    this.#connect();
  }

  view() {
    const members = [...this.members].sort((a, b) => a[0] - b[0]).map(([id, name]) => ({ id, name, you: id === this.you }));
    return {
      state: this.status,
      talker: this.talker,
      talkerName: this.talker != null ? this.#nameOf(this.talker) : null,
      members,
      you: this.you,
      channel: this.channel,
      name: this.name,
      note: this.note,
      framesHeard: this.framesHeard,
      private: this.private,
      paused: this.paused,
      closed: this.shut,
    };
  }

  #connect() {
    if (!this.running) return;
    if (!this.connectUrl) return this.#open(channelUrl(this.base, this.channel, this.token, this.name));
    const attempt = (this.signing = {}); // a stop, or another connect, while signing drops this one
    this.connectUrl().then(
      (url) => { if (this.running && this.signing === attempt) this.#open(url); },
      (e) => { if (this.running && this.signing === attempt) { this.signing = null; this.#dropped(`Couldn't sign the join (${e.message})`); } },
    );
  }

  #open(url) {
    this.signing = null;
    // The subprotocol agrees the version before anything is sent. A browser fails the
    // connection itself if the service answers one we didn't offer, or none.
    const ws = new this.WebSocketImpl(url, [SUBPROTOCOL]);
    ws.binaryType = "arraybuffer";
    this.ws = ws;
    this.version = null;
    ws.onopen = () => {
      if (ws !== this.ws) return;
      this.version = agreedVersion(ws.protocol);
      if (this.version == null) return this.#protocolError(`the service answered ${ws.protocol || "no subprotocol"}, not ${SUBPROTOCOL}`);
      this.#schedulePing();
    };
    ws.onmessage = (e) => {
      if (ws !== this.ws) return;
      if (typeof e.data === "string") this.#handle(e.data);
      else this.#heard(e.data);
    };
    ws.onclose = (e) => {
      if (ws !== this.ws) return;
      const wasJoined = this.you !== 0;
      if (e.reason === "closed") return this.accountClosed(); // RFC 0008: 60 s, since a close carries no Retry-After
      this.#dropped(e.code ? `closed (${e.code})` : "closed");
      if (!this.connectUrl) return;
      if (e.reason === "archived" || e.reason === "deleted" || e.reason === "removed") this.onListStale?.(e.reason);
      else if (!wasJoined) this.onListStale?.("refused");
    };
    // A browser can't see the HTTP status of a refused WebSocket, only that it failed.
    ws.onerror = () => {};
    this.#refresh();
  }

  /** Off the Channel: the connection, the Turn and the Members go. Says whether it was a Member. */
  #teardown() {
    this.ws = null;
    this.#clearTimer("ping");
    this.#clearTimer("pong");
    this.#stopSource();
    this.turn.ended();
    this.turn.floorDue = false;
    this.asking = null;
    this.holder = null;
    const wasMember = this.you !== 0;
    this.you = 0;
    this.members.clear();
    this.talker = null;
    this.waiting = false;
    this.sink?.end?.(null);
    return wasMember;
  }

  #dropped(why) {
    const wasMember = this.#teardown();
    if (this.running && this.shut) {
      // A join that failed while closed: no reason shown. By name the join was the check, so the
      // next, a press's included, is a minute on (longer than the backoff's 30 s); by reference,
      // once the page's list said it's open, it joins with the usual backoff.
      this.note = "";
      const wait = this.connectUrl ? backoffMs(this.attempt++) : this.gate.closed(CLOSED_WAIT_MS);
      this.#timer("reconnect", wait, () => this.#connect());
      return this.#refresh();
    }
    if (!this.running) {
      this.note = why;
      return this.#refresh();
    }
    const delay = backoffMs(this.attempt++);
    const note = `${why}. Trying again in ${Math.round(delay / 1000)} s`;
    // A drop keeps the screen, note included, for 2 s. Only a drop from being a Member
    // starts that: a rejoin that fails doesn't buy the old screen more time.
    if (wasMember) this.#timer("grace", DROP_GRACE_MS, () => { this.note = this.dropNote; this.#refresh(); });
    if (this._t_grace) this.dropNote = note;
    else this.note = note;
    this.#timer("reconnect", delay, () => this.#connect());
    this.#refresh();
  }

  /**
   * The service broke the version agreement: a fault on its side, not something to
   * work round. Close as a protocol error, log it, and reconnect with the usual backoff.
   */
  #protocolError(why) {
    const ws = this.ws;
    console.warn(`talk: protocol error: ${why}`);
    this.#dropped(`Protocol error: ${why}`);
    // 1002 is the spec's code, but a browser may only send 1000 or 3000 to 4999 and
    // throws for 1002; then a plain close, with the reason, is what it can do (raised
    // on #152). A close reason is at most 123 bytes.
    try { ws?.close(1002, why); } catch { try { ws?.close(1000, `protocol error: ${why}`.slice(0, 120)); } catch {} }
  }

  #schedulePing() {
    this.#timer("ping", PING_MS, () => {
      this.#rawSend('{"t":"ping"}'); // exactly this, so the service's automatic reply answers
      this.#timer("pong", PONG_TIMEOUT_MS, () => {
        // No pong: treat the link as down.
        const ws = this.ws;
        this.#dropped("no answer to ping");
        ws?.close();
      });
      this.#schedulePing();
    });
  }

  #handle(text) {
    let m;
    try { m = JSON.parse(text); } catch { return; }
    switch (m.t) {
      case "pong":
        this.#clearTimer("pong");
        break;
      case "joined":
        if (m.v !== this.version) return this.#protocolError(`joined says v ${m.v} on ${SUBPROTOCOL}`);
        this.attempt = 0; // only a good joined resets the backoff, so a faulty service is retried ever more slowly
        this.shut = false; // open again: the line goes, quietly
        this.gate.opened();
        this.#clearTimer("grace");
        this.you = m.you;
        this.turn.sender = m.you;
        this.members = new Map((m.members ?? []).map((x) => [x.id, x.name]));
        for (const [id, n] of this.members) if (n) this.names.set(id, n);
        this.talker = m.talking ?? null;
        this.private = m.private === true;
        this.#clearTimer("resume");
        this.paused = null; // if the Account is still paused, a paused follows the transcripts
        this.note = "";
        if (this.buttonDown) this.note = "Let go and press again to talk";
        break;
      case "member":
        if (m.present) {
          this.members.set(m.id, m.name);
          if (m.name) this.names.set(m.id, m.name);
        } else this.members.delete(m.id);
        break;
      case "granted": {
        const t = this.asking;
        if (!t) break; // nothing asked: ignore
        this.asking = null;
        this.holder = t; // the floor is ours until our end comes back
        const out = t.granted();
        this.prerollSent = out.filter((x) => x instanceof Uint8Array).length; // for checks and logs
        this.#send(out);
        if (t === this.turn && t.state === "talking") this.talker = this.you;
        break;
      }
      case "denied": {
        const t = this.asking;
        if (!t) break;
        this.asking = null;
        t.denied();
        if (t === this.turn && this.buttonDown) {
          this.#stopSource();
          this.waiting = true;
          this.note = `${this.#nameOf(m.who)} is talking`;
        }
        this.#pump();
        break;
      }
      case "talking":
        this.talker = m.who;
        this.framesHeard = 0;
        break;
      case "end":
        if (m.who === this.you) {
          const t = this.holder;
          this.holder = null;
          if (t && t === this.turn && t.state === "talking") {
            // The service ended the Turn we're holding (silence, limit).
            t.ended();
            this.#stopSource();
            if (this.buttonDown) this.note = endNote(null, m.reason, { yours: true });
          } else {
            t?.ended(); // the end of a Turn we'd already let go of
          }
          if (t?.sent.length && !this.private && !t.wasPrivate && this.paused == null) this.onSent?.({ who: this.you, spurt: t.spurt, frames: t.sent });
          this.#pump();
        } else {
          this.note = endNote(this.members.get(m.who), m.reason);
          this.sink?.end?.(m.who);
        }
        if (this.talker === m.who) this.talker = null;
        break;
      case "transcript": {
        if (typeof m.who !== "number" || typeof m.text !== "string") return;
        this.onTranscript?.({ who: m.who, spurt: m.spurt, name: m.name || this.#nameOf(m.who), text: m.text.trim(), at: m.at, you: m.who === this.you });
        return;
      }
      case "private":
        if (typeof m.on !== "boolean") return;
        this.private = m.on;
        if (m.on) for (const t of [this.turn, this.holder]) if (t) t.wasPrivate = true;
        this.onPrivate?.({ on: m.on, name: m.name || "Someone" });
        break;
      case "transcripts":
        this.onTranscripts?.(keptList(m.list));
        return;
      case "channels": // RFC 0004: this Radio's Channel list changed; it carries nothing more
        if (this.connectUrl) this.onListStale?.("channels");
        return;
      case "paused":
        if (m.on === true && Number.isFinite(m.resumes)) return this.pause(m.resumes);
        if (m.on === false) this.#resume();
        return;
      default:
        return; // unknown types are ignored, so later versions can add them
    }
    this.#refresh();
  }

  /** Sends the latest press's floor, once nothing is owed. */
  #pump() {
    const t = this.turn;
    if (!t.floorDue || this.asking || this.holder || !this.you) return;
    t.floorDue = false;
    this.asking = t;
    this.#send([{ t: "floor" }]);
  }

  #heard(buf) {
    const f = readFrame(buf);
    if (!f) return;
    this.framesHeard++;
    this.sink?.frame?.(f);
    if (this.framesHeard % 10 === 1) this.#refresh();
  }

  #refresh() {
    if (!this.you) {
      if (this.shut) return this.#show(STATES.CLOSED); // whatever the button does
      if (this._t_grace) return; // a short drop: the screen stays as it was
      // NOT CONNECTED is for a press with no connection, for as long as the button is down.
      const pressed = this.buttonDown && this.status === STATES.NOT_CONNECTED;
      return this.#show(pressed ? STATES.NOT_CONNECTED : STATES.CONNECTING);
    }
    if (this.waiting && this.buttonDown) return this.#show(STATES.WAIT);
    if (this.buttonDown && this.turn.state === "asking") return this.#show(STATES.ASKING);
    if (this.buttonDown && this.turn.state === "talking") return this.#show(STATES.TALKING);
    if (this.talker != null && this.talker !== this.you) return this.#show(STATES.LISTENING);
    this.#show(STATES.READY);
  }

  /** The last name seen for a sender id, even after they left; "Someone" if none ever was. */
  #nameOf(id) {
    return this.members.get(id) || this.names.get(id) || "Someone";
  }

  #show(state) {
    this.status = state;
    this.onChange(this.view());
  }

  #stopSource() {
    this.source?.stop();
  }

  #send(out) {
    for (const m of out) this.#rawSend(m instanceof Uint8Array ? m : JSON.stringify(m));
  }

  #rawSend(data) {
    if (this.ws?.readyState === 1) this.ws.send(data);
  }

  #timer(key, ms, fn) {
    this.#clearTimer(key);
    const t = setTimeout(() => { this.timers.delete(t); this[`_t_${key}`] = null; fn(); }, ms);
    this[`_t_${key}`] = t;
    this.timers.add(t);
  }

  #clearTimer(key) {
    const t = this[`_t_${key}`];
    if (t) { clearTimeout(t); this.timers.delete(t); this[`_t_${key}`] = null; }
  }
}

// Why the service ended a Turn (the end message's reason), in words for the note.
const WHY = { silence: "1.5 s of quiet", limit: "60 s is the most" };

/**
 * The note when a Turn ends: "R1 B finished" for a let-go, "R1 B's Turn ended: 1.5 s of
 * quiet" when the service ended it, "R1 B dropped off" when the Talker's connection
 * closed. With { yours: true }, our own Turn the service ended while we still held it.
 */
export function endNote(name, reason, { yours = false } = {}) {
  const why = WHY[reason];
  if (yours) return `Your Turn ended${why ? `: ${why}` : ""}. Let go and press again`;
  const who = name ?? "Turn";
  if (name == null && reason === "end") return "Turn finished";
  if (reason === "end") return `${who} finished`;
  if (reason === "left") return `${who} dropped off`;
  return `${who}'s Turn ended${why ? `: ${why}` : ""}`;
}

/**
 * Silent Frames every 20 ms on a timer, catching up if the timer runs late, so the
 * Turn stays alive (the service ends a Turn after 1.5 s without Frames). The
 * skeleton's source until the microphone arrives.
 */
export function silentSource({ now = () => performance.now(), pcmBytes = 640 } = {}) {
  let timer = null;
  let next = 0;
  return {
    start(push) {
      this.stop();
      next = now();
      const tick = () => {
        while (now() >= next) {
          push(new Uint8Array(pcmBytes));
          next += 20;
        }
        timer = setTimeout(tick, Math.max(0, next - now()));
      };
      tick();
    },
    stop() {
      if (timer) clearTimeout(timer);
      timer = null;
    },
  };
}
