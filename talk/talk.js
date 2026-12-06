// talk.html: the browser Radio's page. It only wires the screen, the talk button
// and the settings to the Radio (talk-radio.js), which follows protocol v0.1.
//
// A browser is a Radio (#284): it makes its own key pair and pairs by Pairing code
// (RFC 0003), then joins its Channels by reference (RFC 0004), all in talk-pairing.js.
// With no Channels it shows its pairing screen. talk.html?channel=<name> still joins by
// name for a browser that isn't paired, during the move; a paired browser takes the name
// to choose that Channel from its list.
//
// Or a Person signs in on it (#324, RFC 0006), from beneath the Pairing code: through the
// site's sign-in (Access, a one-time PIN) and back, then POST /radio/sign-in same-origin.
// Its Channels are then the Person's (talk-sign-in.js says which screen shows what), and
// Sign out gives up the key and makes a new one.
//
// A closed Account (#449, RFC 0008): a close with `closed`, or a 423 from the Channel list,
// /transcribe or /transcripts, shows CLOSED with the closed line, and never the pairing
// screen. Every check goes through one gate (talk-closed.js), so none comes sooner than
// Retry-After, or 60 s after a close.
//
// For testing:
//   ?base=http://127.0.0.1:8787  a local `wrangler dev` instead of the live Channel service.
//                                The token goes wherever base points, so only our service
//                                or this laptop is accepted (safeBase); anything else is ignored
//   ?channel=test                the Channel to fill in, or for a paired browser, to choose
//   ?debug                       window.talkDebug: the AudioContext, player, mic and Radio;
//                                and the count of Frames heard on the face
//   ?rawmic                      the microphone without the browser's voice processing
//   ?codec=1 / ?codec=0          which codec this browser sends: 1 is Opus, 0 is raw PCM (the
//                                default). Remembered in localStorage (talk-codec), and read at
//                                each press, so a change holds from the next Turn. Both codecs
//                                are always played, whatever this browser sends.

import { Radio, STATES } from "./talk-radio.js";
import { createPlayer } from "./talk-player.js";
import { openMic } from "./talk-mic.js";
import { sendTurn, olderTranscripts, postTurn, fetchOlder, turnWav, TranscriptsPaused } from "./talk-transcript.js";
import { mergeLines, timeOf, who } from "./talk-log.js";
import { AccountClosed, AccountIsClosed, closedWait, steadyLine, CLOSED_WAIT_MS } from "./talk-closed.js";
import { safeBase, CODEC_PCM } from "./talk-wire.js";
import { privateChip } from "./talk-private.js";
import { chooseSendCodec, codecSource, CODEC_OPUS } from "./talk-codec.js";
import { opusCodecs } from "./talk-opus.js";
import { RadioService, Pairing, whereNext, showCode } from "./talk-pairing.js";
import { idbStore } from "./talk-key.js";
import { qrSvg } from "./talk-qr.js";
import { signInStep, screenFor, signedInLine, emptyLine, holdSignIn, takeSignIn, accountButton } from "./talk-sign-in.js";

// Back from the site's sign-in (#324): Access sends the browser to /talk.html with no query,
// so the sign-in held for the trip puts back the page's own (?base=, ?debug and the rest).
const session = (() => { try { return sessionStorage; } catch { return null; } })();
const held = takeSignIn(session);
if (held && !location.search && held.search) history.replaceState(null, "", location.pathname + held.search);

const params = new URLSearchParams(location.search);
// A Channel's link (?channel=, as the Portal gives) only says which Channel (#503): a browser
// that isn't paired or signed in gets the pairing screen and its sign-in, and comes back to
// that Channel. Joining by name, with the test token, takes ?by-name as well.
const byName = params.has("by-name");
const debug = params.has("debug");
const base = safeBase(params.get("base"));

const $ = (id) => document.getElementById(id);
const store = {
  get: (k) => { try { return localStorage.getItem(`talk-${k}`) ?? ""; } catch { return ""; } },
  set: (k, v) => { try { localStorage.setItem(`talk-${k}`, v); } catch {} },
};

// Codec 1 (#56): ?codec= switches what this browser sends, and is remembered.
const chosen = chooseSendCodec(params.get("codec"), store.get("codec"));
if (chosen.save) store.set("codec", chosen.save);
/** The codec to send, read at each press: localStorage talk-codec, "1" for Opus. */
const sendCodec = () => chooseSendCodec(null, store.get("codec")).codec;
// What this browser's WebCodecs can do with Opus; null makers where it can't.
const none = { makeDecoder: null, makeEncoder: null };
// isConfigSupported answers in milliseconds; 1 s is the most the page waits for it.
let giveUp;
const opus = await Promise.race([opusCodecs().catch(() => none), new Promise((r) => { giveUp = setTimeout(() => r(none), 1000); })]);
clearTimeout(giveUp);
/** The codec this browser sends on its next Turn: Opus only if switched on and it can encode. */
const sending = () => (sendCodec() === CODEC_OPUS && opus.makeEncoder ? CODEC_OPUS : CODEC_PCM);

let radio = null;
let audio = null; // { ctx, player }, made on the Join tap: browsers need a tap before audio
let stats = null;
let mic = null; // the microphone, opened on the Join tap; null means listen only
let micProblem = "";

/** The Radio's sink: heard audio goes to the player. */
const sink = {
  frame: (f) => audio?.player.frame(f),
  end: (who) => audio?.player.end(who),
};

// Transcripts (#105): our own Turns go for transcription, so everyone sees the words.
// Not while the Channel is Private (#125): the Radio doesn't hand us those Turns.
// History (#121): coming on the Channel replaces the list with its last 20, and
// scrolling to the end of the list loads the 20 before the oldest shown.
let log = []; // newest first: { name, you, text, at }
let more = false; // the service may keep Transcripts older than the oldest shown
let loading = false;
let joins = 0; // goes up when the list is replaced, so an answer for the old list is dropped
let paused = null; // when the Account's Transcripts resume, while they're paused (#370)
let closedShown = false; // CLOSED is on the screen (#449)

async function sendOwnTurn(turn) {
  try {
    if (paired) {
      const wav = turnWav(turn.frames);
      await postTurn(await service.transcribeUrl(store.get("token"), { ref: paired.ref, ...turn }, wav), wav);
    } else await sendTurn(base, store.get("token"), store.get("channel"), turn);
  } catch (e) {
    if (e instanceof TranscriptsPaused) return radio?.pause(e.resumes); // the paused line says it, not an error
    if (e instanceof AccountIsClosed) return lateClosed(e, "a Transcript refused"); // the line, not an error
    console.warn("talk: no Transcript:", e.message);
    addTranscript({ name: myName(), you: true, text: `(No Transcript: ${e.message})` });
    if (paired && [403, 404, 410].includes(e.status)) refreshList("transcribe"); // RFC 0004: the list is out of date
  }
}

/** The name this Radio is on the Channel as: the Admin's for a paired browser. */
const myName = () => (paired ? paired.radio : store.get("name"));

function addTranscript({ name, you, text, at = Date.now() }) {
  log = mergeLines(log, [{ name, you, text, at }]);
  drawLog();
}

// A kept Transcript's sender id may be someone else's by now, so "you" goes by its name.
const kept = (list) => list.map((e) => ({ ...e, you: e.name === myName() }));

function replaceTranscripts(list) {
  joins++;
  log = mergeLines([], kept(list));
  more = log.length > 0;
  drawLog();
}

async function loadOlder() {
  if (!more || loading || closedShown) return; // closed: none fetched, and older ones stay listed
  const join = joins;
  loading = true;
  drawLog();
  try {
    const list = paired
      ? await fetchOlder(await service.transcriptsUrl(store.get("token"), paired.ref, log.at(-1).at))
      : await olderTranscripts(base, store.get("token"), store.get("channel"), log.at(-1).at);
    if (join === joins) {
      more = list.length > 0; // an empty list: there are no more
      log = mergeLines(log, kept(list));
    }
  } catch (e) {
    if (e instanceof AccountIsClosed) {
      loading = false;
      return lateClosed(e, "older Transcripts refused");
    }
    console.warn("talk: no older Transcripts:", e.message);
    if (paired && [403, 404, 410].includes(e.status)) refreshList("transcripts");
    await new Promise((r) => setTimeout(r, 5000)); // then watch again, which tries again if the end still shows
  }
  loading = false;
  drawLog();
}

// The last item of the list. When it comes into view, the next older page loads.
const older = document.createElement("li");
older.id = "older";
const atEnd = new IntersectionObserver((seen) => { if (seen.at(-1).isIntersecting) loadOlder(); });

function drawLog() {
  const now = Date.now();
  older.textContent = loading ? "Loading older Transcripts…" : "";
  // Where the newest Transcript sits; older ones stay listed under it.
  const steady = [];
  const line = steadyLine({ closed: closedShown, paused }, now);
  if (line) {
    const li = document.createElement("li");
    li.className = "steady";
    li.textContent = line;
    steady.push(li);
  }
  $("transcripts").replaceChildren(...steady, ...log.map((l) => {
    const li = document.createElement("li");
    const head = document.createElement("div");
    head.className = "head";
    const name = document.createElement("span");
    name.className = "who";
    name.textContent = who(l);
    const at = document.createElement("span");
    at.className = "at";
    at.textContent = timeOf(l.at, now);
    head.append(name, at);
    const said = document.createElement("div");
    said.className = "said";
    said.textContent = l.text || "(nothing heard)";
    li.append(head, said);
    if (l.you) li.classList.add("you");
    return li;
  }), ...(more ? [older] : []));
  // Watching afresh reports at once, so a list too short to scroll still loads the rest.
  atEnd.disconnect();
  if (more) atEnd.observe(older);
}
setInterval(() => { if ((log.length || paused != null) && !$("radio").hidden) drawLog(); }, 60_000); // "7:51" turns into "Yesterday 7:51"

// Private (#125): the Channel's mode is on the Private control (#136), filled when Private.
// A flip, anyone's, shows who did it for 5 s and plays two notes.
let flipTimer = 0;

function showMode() {
  $("mode").hidden = !$("flip").textContent;
}

function flipped({ on, name }) {
  $("flip").textContent = on ? `${name} turned Private on` : `${name} turned transcripts back on`;
  showMode();
  clearTimeout(flipTimer);
  flipTimer = setTimeout(() => { $("flip").textContent = ""; showMode(); }, 5000);
  chime(on);
}

/** Two short notes: falling for Private, rising for Transcribe. */
function chime(on) {
  const ctx = audio?.ctx;
  if (ctx?.state !== "running") return; // a suspended context would play it late, on the next tap
  (on ? [660, 440] : [440, 660]).forEach((hz, i) => {
    const at = ctx.currentTime + i * 0.18;
    const note = new OscillatorNode(ctx, { frequency: hz });
    const level = new GainNode(ctx, { gain: 0 });
    level.gain.setValueAtTime(0, at);
    level.gain.linearRampToValueAtTime(0.2, at + 0.02);
    level.gain.exponentialRampToValueAtTime(0.001, at + 0.16);
    note.connect(level).connect(ctx.destination);
    note.start(at);
    note.stop(at + 0.17);
  });
}

/** Called inside the Join tap, so the browser lets audio start. */
function startAudio() {
  if (!audio) {
    const ctx = new AudioContext({ latencyHint: "interactive" });
    const player = createPlayer(ctx, {
      makeDecoder: opus.makeDecoder,
      onUnsupported: () => {
        $("codec-note").textContent = "This browser can't play Opus, so Radios sending it are silent here";
        $("codec-note").hidden = false;
        console.warn("talk: a codec 1 (Opus) Frame came, and this browser can't decode Opus");
      },
      onStats: (s) => {
        if (stats && s.stalls > stats.stalls) console.info(`talk: playback underrun (${s.stalls} so far)`);
        stats = s;
      },
    });
    audio = { ctx, player };
    if (debug) window.talkDebug = { ...audio, stats: () => stats, radio: () => radio, mic: () => mic };
  }
  audio.ctx.resume();
}

/** Opens the microphone once, asking the browser's permission on the Join tap. */
async function startMic() {
  if (mic) return;
  try {
    mic = codecSource(await openMic(audio.ctx, { raw: params.has("rawmic") }), { codec: sendCodec, makeEncoder: opus.makeEncoder });
    micProblem = "";
  } catch (e) {
    mic = null;
    micProblem = `No microphone (${e.name || e.message}), so you can only listen`;
    console.warn("talk:", micProblem);
  }
}

// The screens: one of #starting, #pairing, #empty, #setup and #radio shows at a time.
function showOnly(id) {
  for (const s of ["starting", "pairing", "empty", "setup", "radio"]) $(s).hidden = s !== id;
}

/** A link to this page joining by name on `channel` (?channel= and ?by-name), or with neither, keeping ?base= and the rest. */
function pageLink(channel) {
  const p = new URLSearchParams(location.search);
  if (channel) {
    p.set("channel", channel);
    p.set("by-name", "");
  } else {
    p.delete("channel");
    p.delete("by-name");
  }
  const q = p.toString();
  return `${location.pathname}${q ? `?${q}` : ""}`;
}

// A paired browser (#284): its key, the Pairing code while it waits, its Channel list.
// The sign-in URL is the site's own, so the browser's Access cookie goes with it (RFC 0006).
const SIGN_IN_PATH = "/radio/sign-in";
const service = new RadioService({ base, signInUrl: new URL(SIGN_IN_PATH, location.href).href, store: idbStore() });
/** { radio, list, ref } once paired: its name, its Channels in the Portal's order, the one chosen. */
let paired = null;
let pairing = null;

/** { person, account: { id, name } } while a Person is signed in on this browser (#324), else null. */
let signedIn = (() => {
  try {
    const v = JSON.parse(store.get("signed-in") || "null");
    return typeof v?.person === "string" && typeof v.account?.name === "string" ? v : null;
  } catch {
    return null;
  }
})();
function keepSignedIn(v) {
  signedIn = v ? { person: v.person, account: { id: v.account.id, name: v.account.name } } : null;
  store.set("signed-in", signedIn ? JSON.stringify(signedIn) : "");
}

/** The pairing screen: the Pairing code and its QR code, until an Admin adds this browser. */
function showPairing() {
  leaveChannel();
  paired = null;
  store.set("ref", ""); // on no Channel now: paired again, it starts on its new list's first
  showOnly("pairing");
  $("by-name").href = pageLink(params.get("channel") || store.get("channel") || "family");
  // From a Channel's link (#503): the person likely has an Account, so signing in comes first.
  const fromLink = !!params.get("channel");
  $("pairing").classList.toggle("from-link", fromLink);
  $("for-channel").hidden = !fromLink;
  $("for-channel").textContent = `To talk on #${params.get("channel")}`;
  $("sign-in-or").textContent = fromLink ? "Sign in, if an Admin has added you" : "Or sign in, if an Admin has added you";
  $("code").textContent = "…";
  $("qr").replaceChildren();
  $("pair-note").textContent = "";
  $("sign-in-note").textContent = "";
  $("choose").hidden = true;
  $("sign-in").disabled = false;
  if (!$("sign-in-name").value) $("sign-in-name").value = store.get("name");
  let shown = "";
  pairing?.stop();
  pairing = new Pairing({
    service,
    onCode: ({ code, expires, qr }) => {
      $("pair-note").textContent = `This code lasts until ${new Date(expires).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}.`;
      if (code === shown) return;
      shown = code;
      $("code").textContent = showCode(code);
      $("qr").innerHTML = qrSvg(qr); // made here: the code goes to no other service
    },
    onPaired: (got) => {
      pairing = null;
      showPairedSetup(got);
    },
    onClosed: (got) => {
      pairing = null;
      closedBy(got, "pairing");
    },
    onProblem: (why) => { $("pair-note").textContent = `Can't get a Pairing code: ${why}. Trying again…`; },
  });
  pairing.start();
}

// RFC 0003: stop polling while the screen is off, and poll once as it comes back.
document.addEventListener("visibilitychange", () => {
  if ($("pairing").hidden) return;
  if (document.hidden) pairing?.stop();
  else pairing?.start();
});

/**
 * Signs in (#324): a person's tap, or once on the way back from the site's sign-in, never
 * by itself otherwise. Not signed in there, the page goes there (top level, so Access can
 * ask for the PIN) holding the sign-in, and Access sends it back to talk.html.
 */
async function signIn({ account, back = false } = {}) {
  pairing?.stop(); // no Pairing code asked for meanwhile: signing in ends it
  const name = $("sign-in-name").value;
  $("sign-in").disabled = true;
  $("choose").hidden = true;
  $("sign-in-note").textContent = "Signing in…";
  const step = await signInStep(service, { account, name, back });
  if (step.go === "provider") {
    holdSignIn(session, { search: location.search, name });
    location.assign(new URL(SIGN_IN_PATH, location.href).href);
    return;
  }
  if (step.show === "signed-in") {
    keepSignedIn(step);
    console.info(`talk: signed in as the Radio ${step.radio}`);
    endProviderSession();
    return toList();
  }
  if ($("pairing").hidden) showPairing();
  else pairing?.start();
  $("sign-in").disabled = false; // a refusal or a problem: the person tries again
  if (step.show === "choose") {
    $("sign-in-note").textContent = "";
    $("accounts").replaceChildren(...step.accounts.map((a) => {
      const li = document.createElement("li");
      const b = document.createElement("button");
      b.type = "button";
      b.textContent = accountButton(a);
      b.addEventListener("click", () => signIn({ account: a.id }));
      li.append(b);
      return li;
    }));
    $("choose").hidden = false;
    $("accounts").querySelector("button")?.focus();
  } else {
    $("sign-in-note").textContent = step.words;
    if (step.error === "Name taken" || step.error === "Bad name") $("sign-in-name").focus();
  }
}

/**
 * Signed in, the browser ends its session with the provider (RFC 0006), so the next person
 * on a shared browser doesn't sign in as this one. From now on its key is enough.
 */
function endProviderSession() {
  fetch(new URL("/cdn-cgi/access/logout", location.href), { redirect: "manual", credentials: "same-origin" }).catch(() => {});
}

/** Signs out (#324): the Radio leaves every Channel and gives up its key; a new key's pairing screen follows. */
async function signOut() {
  if (!confirm("Sign out? This Radio will leave all your Channels")) return;
  for (const b of document.querySelectorAll(".sign-out")) b.disabled = true;
  const out = await service.signOut().catch((e) => ({ state: "error", why: e.message || String(e) }));
  for (const b of document.querySelectorAll(".sign-out")) b.disabled = false;
  if (out.state !== "signed-out") return alert(`Can't sign out: ${out.why}`);
  console.info("talk: signed out: a new key");
  keepSignedIn(null);
  showPairing();
}

/** Fetches the Channel list and shows what it means: Channels, none yet, or the pairing screen. */
async function toList() {
  showOnly("starting");
  const list = () => service.channels().catch((e) => ({ state: "error", why: e.message || String(e) }));
  let got = await list();
  if (got.state === "busy") { // reloaded within the second
    await new Promise((r) => setTimeout(r, got.retryAfter * 1000));
    got = await list();
  }
  if (got.state === "error") console.warn("talk: no Channel list:", got.why);
  if (got.state === "closed") return closedBy(got, "the Channel list");
  return show(got) || (signedIn ? showEmpty(got.why) : byName ? showSetup() : showPairing());
}

/** Shows the screen a list answer means (talk-sign-in.js), or false if it means none. */
function show(got) {
  const s = screenFor(got, signedIn);
  if (!s) return false;
  if (s.forget) {
    if (signedIn) console.info(`talk: ${got.state === "removed" ? "removed" : "not signed in any more"}: a new key, and the pairing screen`);
    keepSignedIn(null);
  }
  if (s.screen === "setup") showPairedSetup(got);
  else if (s.screen === "empty") showEmpty();
  else if (byName && !paired) showSetup();
  else showPairing();
  return true;
}

/** How often the signed-in screen with no Channels looks for them (RFC 0006). */
const EMPTY_POLL_MS = 15_000;
const LOOKS_AGAIN = `This page looks again every ${EMPTY_POLL_MS / 1000} seconds.`;
let emptyTimer = 0;

/** Signed in with no Channels: who, "Ask an Admin to give you Channels", and a look every 15 s. */
function showEmpty(problem = "") {
  leaveChannel();
  paired = null;
  store.set("ref", "");
  showOnly("empty");
  // A list that didn't come says who is signed in, but not that there are no Channels.
  $("empty-line").textContent = problem ? `Signed in as ${signedIn.person}` : emptyLine(signedIn);
  $("empty-note").textContent = problem ? `Can't get the Channel list: ${problem}. Trying again…` : LOOKS_AGAIN;
  clearTimeout(emptyTimer);
  emptyTimer = setTimeout(lookForChannels, EMPTY_POLL_MS);
}

let looking = false; // a look is out: coming back to the page meanwhile doesn't start a second loop
async function lookForChannels() {
  clearTimeout(emptyTimer);
  if (looking || $("empty").hidden || document.hidden) return; // in use only; it looks once on coming back
  looking = true;
  const got = await service.channels().catch((e) => ({ state: "error", why: e.message || String(e) }));
  looking = false;
  clearTimeout(emptyTimer);
  if ($("empty").hidden) return;
  if (got.state === "closed") return closedBy(got, "the Channel list");
  const s = screenFor(got, signedIn);
  if (s && s.screen !== "empty") return show(got);
  if (s) $("empty-line").textContent = emptyLine(signedIn);
  $("empty-note").textContent = got.state === "error" ? `Can't get the Channel list: ${got.why}. Trying again…` : LOOKS_AGAIN;
  emptyTimer = setTimeout(lookForChannels, got.state === "busy" ? got.retryAfter * 1000 : EMPTY_POLL_MS);
}
document.addEventListener("visibilitychange", () => { if (!document.hidden && !$("empty").hidden) lookForChannels(); });

/** A paired browser's setup: choose one of its Channels (the first, or the last chosen) and join. */
function showPairedSetup({ radio: name, list }) {
  leaveChannel();
  const ref = whereNext(list, paired?.ref ?? store.get("ref"), params.get("channel"));
  paired = { radio: name, list, ref };
  showOnly("setup");
  $("intro").textContent = `This browser is the Radio ${name}. Choose a Channel, then hold the button (or the space bar) to talk.`;
  $("pair-instead").hidden = true;
  $("name-label").hidden = true;
  $("name").required = false;
  $("channel-label").hidden = true;
  $("channel").required = false;
  $("pick-label").hidden = false;
  $("pick").replaceChildren(...list.map((c) => new Option(c.name, c.ref, false, c.ref === ref)));
  // No test token here (#503): by reference the service takes the Radio's signature on its own.
  showToken(false);
  $("signed-in").hidden = !signedIn;
  $("signed-in-line").textContent = signedIn ? signedInLine(signedIn) : "";
}

/** The setup for a browser that isn't paired: join by name, as before (RFC 0004, the move). */
function showSetup() {
  leaveChannel();
  paired = null;
  showOnly("setup");
  $("pair-instead").hidden = false;
  $("pair-link").href = pageLink(null);
  $("name-label").hidden = false;
  $("name").required = true;
  $("channel-label").hidden = false;
  $("channel").required = true;
  $("pick-label").hidden = true;
  $("name").value = store.get("name");
  $("channel").value = params.get("channel") || store.get("channel") || "family";
  showToken(true);
  $("signed-in").hidden = true;
}

/**
 * TEMPORARY(hack day): the shared test token, kept in localStorage, never in the repo. Only
 * joining by name asks for it; a paired or signed-in Radio signs with its own key (#503).
 */
function showToken(asked) {
  $("token").value = store.get("token");
  $("token").required = asked;
  $("token-label").hidden = !asked;
  $("token-note").hidden = !asked;
}

/**
 * Whether the Account is closed and the wait isn't over: then `fn` runs when it is, as the
 * one check waiting (#449). Every Channel list fetch while closed comes through here.
 */
const gate = new AccountClosed();
let closedTimer = 0;
function gated(fn) {
  const wait = gate.waitLeft();
  if (!wait) return false;
  checkAgainIn(fn, wait);
  return true;
}

/**
 * The Account is closed (#449, RFC 0008): `retryMs` until the next check. On a Channel, the
 * Radio shows CLOSED and its list (or, joined by name, its join) waits for the gate. Off one
 * (a reload, say), the closed screen shows with the Channel last joined, and the list is
 * fetched every Retry-After. Never the pairing screen: the key, list and Channel are kept.
 */
function accountClosed(retryMs, why) {
  console.info(`talk: the Account is closed (${why}): checking again in ${Math.round(Math.max(retryMs, gate.waitLeft()) / 1000)} s`);
  if (radio) return radio.accountClosed(retryMs);
  gate.closed(retryMs);
  showClosed();
  gated(checkClosed);
}

/** A Channel list answered 423: the Account is closed for its Retry-After. */
const closedBy = (got, why) => accountClosed(closedWait(got.retryAfter), why);

/**
 * A 423 from /transcribe or /transcripts (AccountIsClosed). On the Channel, CLOSED; off it
 * (the answer came after leaving), the gate waits, but the screen shown stays.
 */
function lateClosed(e, why) {
  if (radio) return accountClosed(closedWait(e.retryAfter), why);
  gate.closed(closedWait(e.retryAfter));
}

/** The one check waiting, `ms` from now: the list again, or the closed screen's check. */
function checkAgainIn(fn, ms) {
  clearTimeout(closedTimer);
  closedTimer = setTimeout(fn, ms);
}

/** A list came while closed: the Account is open again. */
function reopened() {
  console.info("talk: the Account is open again");
  gate.opened();
}

// Coming back into use while CLOSED checks once, never sooner than the gate allows.
document.addEventListener("visibilitychange", () => {
  if (document.hidden || !closedShown) return;
  if (!radio) checkClosed();
  else if (paired) refreshList("back in use");
});

/** CLOSED with no Radio: the Channel last joined, the line, and nothing else to do but wait. */
function showClosed() {
  leaveChannel();
  clearTimeout(emptyTimer);
  showOnly("radio");
  $("change").hidden = true; // no Channel to change from
  const byRef = !!store.get("ref");
  render({
    state: STATES.CLOSED, closed: true, talker: null, talkerName: null, members: [], you: 0,
    channel: byRef ? store.get("channel-name") : store.get("channel"),
    name: byRef ? store.get("radio-name") : store.get("name"),
    note: "", framesHeard: 0, private: false, paused: null,
  });
}

/** The closed screen's check, with no Radio: the Channel list, once the gate allows. */
async function checkClosed() {
  if (gated(checkClosed) || $("radio").hidden || radio) return;
  const got = await service.channels().catch((e) => ({ state: "error", why: e.message || String(e) }));
  if ($("radio").hidden || radio) return; // left meanwhile
  if (got.state === "closed") return closedBy(got, "the Channel list");
  if (got.state === "busy" || got.state === "error") {
    // No answer while closed: still CLOSED as far as it knows, and a minute on, not sooner.
    if (got.state === "error") console.warn("talk: no Channel list while closed:", got.why);
    return checkAgainIn(checkClosed, got.state === "busy" ? got.retryAfter * 1000 : CLOSED_WAIT_MS);
  }
  reopened();
  show(got);
}

function leaveChannel() {
  pairing?.stop();
  radio?.stop();
  radio = null;
}

/** Joins: by reference for a paired browser, by name otherwise. */
function join() {
  showOnly("radio");
  $("change").hidden = false;
  const token = store.get("token");
  replaceTranscripts([]); // until this Channel's own list comes
  const c = sending();
  console.info(`talk: sending codec ${c} (${c === CODEC_OPUS ? "Opus" : "raw PCM"}); playing codec 0${opus.makeDecoder ? " and codec 1" : " only: this browser can't decode Opus"}`);
  $("flip").textContent = "";
  const common = { base, token, gate, source: mic, sink, onChange: render, onSent: sendOwnTurn, onTranscript: addTranscript, onTranscripts: replaceTranscripts, onPrivate: flipped };
  if (paired) {
    const ref = paired.ref;
    store.set("ref", ref);
    const channel = paired.list.find((x) => x.ref === ref)?.name ?? "";
    store.set("channel-name", channel); // for the closed screen after a reload (#449)
    store.set("radio-name", paired.radio);
    radio = new Radio({
      ...common,
      channel,
      name: paired.radio,
      connectUrl: () => service.joinUrl(ref, token),
      onListStale: refreshList,
      now: () => Date.now() + service.offset, // the service's clock, for when Transcripts resume
    });
  } else {
    radio = new Radio({ ...common, channel: store.get("channel"), name: store.get("name") });
  }
  radio.start();
}

/**
 * Fetches the Channel list again (RFC 0004): after a channels message, a refused join, an
 * archived or deleted Channel, a refused Transcript, and once an hour. Stays on the Channel
 * if it's still there, moves to the first if not, and goes to the pairing screen with none.
 */
let listing = null;
let askAgain = false; // a change came while a list was on its way, which may predate it
function refreshList(why) {
  if (gated(() => refreshList(why))) return Promise.resolve(); // closed: once Retry-After is up
  if (listing) {
    askAgain = true;
    return listing;
  }
  listing = (async () => {
    // A rejection (the key store failing, say) mustn't leave `listing` set for good.
    const got = await service.channels().catch((e) => ({ state: "error", why: e.message || String(e) }));
    listing = null;
    act(got, why);
    // Asked again while this was on its way: once this list is acted on, so two never race.
    // (Refused with 429, the timer act() set asks again already.)
    const again = askAgain && paired && got.state !== "busy";
    askAgain = false;
    if (again) refreshList(why);
  })();
  return listing;
}

/** Acts on a fetched list: stays, moves, relabels, or goes to the pairing screen. */
function act(got, why) {
  if (!paired) return; // left meanwhile
  if (got.state === "closed") return closedBy(got, `the Channel list (${why})`);
  // No answer while closed: still CLOSED as far as it knows, and a minute on, not sooner. A
  // closed Radio joined by reference doesn't try to join, so this is its next check.
  if (got.state === "error" && gate.isClosed) return checkAgainIn(() => refreshList(why), CLOSED_WAIT_MS);
  const wasClosed = gate.isClosed && got.state !== "busy";
  if (wasClosed) reopened();
  if (got.state === "pairing" || got.state === "removed") {
    console.info(`talk: ${got.state === "removed" ? "removed: a new key" : "no Channels"}, so ${signedIn && got.empty ? "asking for Channels" : "the pairing screen"}`);
    return show(got);
  }
  // Two changes within a second (a reorder, then an archive): the second list is refused
  // with 429, so ask again when the service says, or the change would be missed.
  if (got.state === "busy") return void setTimeout(() => paired && refreshList(why), got.retryAfter * 1000);
  if (got.state !== "list") return console.warn(`talk: no Channel list (${why}): ${got.why}`); // the Radio keeps trying to join
  const next = whereNext(got.list, paired.ref);
  const renamed = got.radio !== paired.radio;
  Object.assign(paired, { list: got.list, radio: got.radio });
  if (!radio) return;
  if (next !== paired.ref || renamed) {
    paired.ref = next;
    radio.stop();
    join(); // the audio and microphone started on the first Join tap, so no tap is needed
  } else {
    radio.relabel(got.list.find((x) => x.ref === next).name);
    if (wasClosed) radio.reopen(); // back to its Channel, quietly
  }
}
setInterval(() => { if (paired && radio) refreshList("hourly"); }, 60 * 60 * 1000);

/**
 * Where a browser starts: back from the site's sign-in, signing in; else its Channel list if
 * it's paired or signed in, else the pairing screen or, with ?channel=, by name.
 */
async function begin() {
  if (held) {
    showOnly("starting");
    $("sign-in-name").value = held.name;
    return signIn({ back: true });
  }
  return toList();
}

function render(v) {
  if (v.closed !== closedShown) {
    closedShown = v.closed;
    drawLog();
  }
  $("face").dataset.state = v.state;
  $("word").textContent = v.state;
  $("who").textContent = v.state === "LISTENING" ? v.talkerName : "";
  let detail = v.closed ? "" : v.note || micProblem; // closed: never a reason
  if (debug && v.state === "LISTENING" && v.framesHeard) detail = `${v.framesHeard} frames`;
  $("detail").textContent = detail;
  $("where").textContent = (v.channel ? `#${v.channel}` : "") + (v.name ? ` as ${v.name}` : "") + (v.members.length ? ` · ${v.members.length} on` : "") + (sending() === CODEC_OPUS ? " · Opus" : "");
  const chip = privateChip(v.private);
  $("private").dataset.icon = chip.icon;
  $("private").title = chip.label; // a hint; the name is the words shown, as the R1 reads them
  $("private-text").textContent = chip.text;
  $("private").disabled = !v.you; // off the Channel, a flip would go nowhere
  $("radio").classList.toggle("private", v.private);
  if (v.paused !== paused) {
    paused = v.paused;
    drawLog();
  }
  showMode();
  const ul = $("members");
  ul.replaceChildren(...v.members.map((m) => {
    const li = document.createElement("li");
    li.textContent = m.you ? `${m.name} (you)` : m.name;
    if (m.you) li.classList.add("you");
    if (m.id === v.talker && !m.you) li.classList.add("talking");
    return li;
  }));
}

// Hold to talk: mouse, touch or pen on the button, or the space bar.
function down() {
  $("talk").classList.add("down");
  if (!radio && closedShown) { // the closed screen with no Radio: a press checks, at most once a minute
    if (gate.pressChecks()) checkClosed();
    return;
  }
  if (!mic) { $("detail").textContent = micProblem || "No microphone"; return; }
  radio?.press();
}
function up() { $("talk").classList.remove("down"); radio?.release(); }

const talk = $("talk");
talk.addEventListener("pointerdown", (e) => { talk.setPointerCapture(e.pointerId); down(); e.preventDefault(); });
talk.addEventListener("pointerup", up);
talk.addEventListener("pointercancel", up);
talk.addEventListener("lostpointercapture", up);
talk.addEventListener("contextmenu", (e) => e.preventDefault());
// Typing in a text field; a focused button (the Private control) is not typing, so space still talks.
const typing = () => { const el = document.activeElement; return el?.tagName === "TEXTAREA" || el?.tagName === "INPUT"; };
addEventListener("keydown", (e) => {
  if (e.code !== "Space" || typing() || $("radio").hidden) return;
  e.preventDefault();
  if (!e.repeat) down();
});
addEventListener("keyup", (e) => {
  if (e.code !== "Space" || typing() || $("radio").hidden) return;
  e.preventDefault();
  up();
});
addEventListener("blur", up); // never stay on air because the window lost the key-up

// Network drops: react at once rather than waiting for a missing pong.
addEventListener("offline", () => radio?.networkDown());
addEventListener("online", () => radio?.networkUp());

$("setup").addEventListener("submit", async (e) => {
  e.preventDefault();
  if (paired) paired.ref = $("pick").value;
  else {
    store.set("name", $("name").value.trim());
    store.set("channel", $("channel").value.trim());
  }
  store.set("token", $("token").value.trim());
  startAudio();
  await startMic();
  join();
});
// If the browser suspended audio anyway (some phones do), the next tap resumes it.
addEventListener("pointerdown", () => { if (audio?.ctx.state === "suspended") audio.ctx.resume(); });
// One tap flips it, with no confirm. The chip then shows what the service says, which comes straight back.
$("private").addEventListener("click", () => radio?.setPrivate(!radio.private));
$("sign-in").addEventListener("click", () => signIn());
for (const b of document.querySelectorAll(".sign-out")) b.addEventListener("click", signOut);
// Ask first, so a mis-tap (mid-Turn, say) doesn't drop you off the Channel.
$("change").addEventListener("click", () => {
  if (!confirm(`Leave #${radio?.channel ?? store.get("channel")}?`)) return;
  if (paired) showPairedSetup(paired);
  else showSetup();
});

begin();
