// talk.html: the browser Radio's page. It only wires the screen, the talk button
// and the settings to the Radio (talk-radio.js), which follows protocol v0.1.
//
// ?base=http://127.0.0.1:8787 points it at a local `wrangler dev` instead of the
// live Channel service. The token goes wherever base points, so only our service
// or this laptop is accepted (safeBase); anything else is ignored.

import { Radio, silentSource } from "./talk-radio.js";
import { createPlayer } from "./talk-player.js";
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
    if (params.has("debug")) window.talkDebug = { ...audio, stats: () => stats, radio: () => radio };
  }
  audio.ctx.resume();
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
  radio = new Radio({ base, token, channel, name, source: silentSource(), sink: audio?.player, onChange: render });
  radio.start();
}

function render(v) {
  $("face").dataset.state = v.state;
  $("word").textContent = v.state;
  $("who").textContent = v.state === "LISTENING" ? v.talkerName : "";
  let detail = v.note;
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
function down() { $("talk").classList.add("down"); radio?.press(); }
function up() { $("talk").classList.remove("down"); radio?.release(); }

const talk = $("talk");
talk.addEventListener("pointerdown", (e) => { talk.setPointerCapture(e.pointerId); down(); e.preventDefault(); });
talk.addEventListener("pointerup", up);
talk.addEventListener("pointercancel", up);
talk.addEventListener("lostpointercapture", up);
talk.addEventListener("contextmenu", (e) => e.preventDefault());
const typing = () => ["INPUT", "TEXTAREA"].includes(document.activeElement?.tagName);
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

$("setup").addEventListener("submit", (e) => {
  e.preventDefault();
  store.set("name", $("name").value.trim());
  store.set("channel", $("channel").value.trim());
  store.set("token", $("token").value.trim());
  startAudio();
  join();
});
// If the browser suspended audio anyway (some phones do), the next tap resumes it.
addEventListener("pointerdown", () => { if (audio?.ctx.state === "suspended") audio.ctx.resume(); });
$("change").addEventListener("click", (e) => { e.preventDefault(); showSetup(); });

showSetup();
