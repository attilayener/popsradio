// talk.html: the browser Radio's page. It only wires the screen, the talk button
// and the settings to the Radio (talk-radio.js), which follows protocol v0.1.
//
// For testing:
//   ?base=http://127.0.0.1:8787  a local `wrangler dev` instead of the live Channel service.
//                                The token goes wherever base points, so only our service
//                                or this laptop is accepted (safeBase); anything else is ignored
//   ?channel=test                the Channel to fill in
//   ?debug                       window.talkDebug: the AudioContext, player, mic and Radio
//   ?rawmic                      the microphone without the browser's voice processing

import { Radio } from "./talk-radio.js";
import { createPlayer } from "./talk-player.js";
import { openMic } from "./talk-mic.js";
import { sendTurn } from "./talk-transcript.js";
import { safeBase } from "./talk-wire.js";

const params = new URLSearchParams(location.search);
const base = safeBase(params.get("base"));

const $ = (id) => document.getElementById(id);
const store = {
  get: (k) => { try { return localStorage.getItem(`talk-${k}`) ?? ""; } catch { return ""; } },
  set: (k, v) => { try { localStorage.setItem(`talk-${k}`, v); } catch {} },
};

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

// Transcripts (#105): our own Turns always go for transcription, whatever the switch
// says, so everyone sees the words. The switch only shows or hides them here.
async function sendOwnTurn(turn) {
  try {
    await sendTurn(base, store.get("token"), store.get("channel"), turn);
  } catch (e) {
    console.warn("talk: no Transcript:", e.message);
    showTranscript(store.get("name"), `(No Transcript: ${e.message})`);
  }
}

/** Shows one Transcript with its Talker's name, until the next. */
function showTranscript(name, text) {
  $("transcript-who").textContent = name;
  $("transcript-text").textContent = text || "(nothing heard)";
}

/** Called inside the Join tap, so the browser lets audio start. */
function startAudio() {
  if (!audio) {
    const ctx = new AudioContext({ latencyHint: "interactive" });
    const player = createPlayer(ctx, {
      onStats: (s) => {
        if (stats && s.stalls > stats.stalls) console.info(`talk: playback underrun (${s.stalls} so far)`);
        stats = s;
      },
    });
    audio = { ctx, player };
    if (params.has("debug")) window.talkDebug = { ...audio, stats: () => stats, radio: () => radio, mic: () => mic };
  }
  audio.ctx.resume();
}

/** Opens the microphone once, asking the browser's permission on the Join tap. */
async function startMic() {
  if (mic) return;
  try {
    mic = await openMic(audio.ctx, { raw: params.has("rawmic") });
    micProblem = "";
  } catch (e) {
    mic = null;
    micProblem = `No microphone (${e.name || e.message}), so you can only listen`;
    console.warn("talk:", micProblem);
  }
}

function showSetup() {
  radio?.stop();
  radio = null;
  $("radio").hidden = true;
  $("setup").hidden = false;
  $("name").value = store.get("name");
  $("channel").value = params.get("channel") || store.get("channel") || "family";
  // TEMPORARY(hack day): the shared test token lives in localStorage, never in the repo.
  $("token").value = store.get("token");
}

function join() {
  $("setup").hidden = true;
  $("radio").hidden = false;
  const name = store.get("name"), channel = store.get("channel"), token = store.get("token");
  $("where").textContent = `#${channel} as ${name}`;
  $("transcript-who").textContent = "";
  $("transcript-text").textContent = ""; // earlier Transcripts aren't sent to a new Member either
  radio = new Radio({
    base, token, channel, name, source: mic, sink, onChange: render,
    onSent: sendOwnTurn,
    onTranscript: (t) => showTranscript(t.name, t.text),
  });
  radio.start();
}

function render(v) {
  $("face").dataset.state = v.state;
  $("word").textContent = v.state;
  $("who").textContent = v.state === "LISTENING" ? v.talkerName : "";
  let detail = v.note || micProblem;
  if (v.state === "LISTENING" && v.framesHeard) detail = `${v.framesHeard} frames`;
  $("detail").textContent = detail;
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
// Typing in a text field; the Transcripts checkbox is not typing, so space still talks.
const typing = () => { const el = document.activeElement; return el?.tagName === "TEXTAREA" || (el?.tagName === "INPUT" && el.type !== "checkbox"); };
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
  store.set("name", $("name").value.trim());
  store.set("channel", $("channel").value.trim());
  store.set("token", $("token").value.trim());
  startAudio();
  await startMic();
  join();
});
// If the browser suspended audio anyway (some phones do), the next tap resumes it.
addEventListener("pointerdown", () => { if (audio?.ctx.state === "suspended") audio.ctx.resume(); });
$("show-transcripts").addEventListener("change", (e) => {
  $("transcript").hidden = !e.target.checked;
});
$("change").addEventListener("click", (e) => { e.preventDefault(); showSetup(); });

showSetup();
