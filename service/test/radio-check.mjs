// Laptop Radio check: joins a Channel as a listening Member, watches one Radio under
// test, and checks that its Turns follow Overline (docs/protocol.md). It is the Radio
// half of the conformance checks: test/smoke.mjs checks the Channel service (#215).
//
//   node test/radio-check.mjs --name <the Radio's name> [--channel test] [--turns 3] [--stay 90] [--as "Radio check"]
//
//   BASE   the Channel service, default http://127.0.0.1:8787 (`wrangler dev`).
//          For the live service: BASE=https://pops-api.chrisbarlow.nz
//   TOKEN  the shared test token, default TEST_TOKEN from service/.dev.vars
//
// Start it, then hold the talk button on the Radio under test --turns times. For each
// Turn it prints one `ok` or `FAIL` line per check, and `note` lines for what the spec
// allows but is worth knowing. After the Turns it waits until the Radio has been on the
// Channel for --stay seconds: the service drops a Member that sends nothing for 75 s, so
// staying on shows the Radio pings. --stay 0 skips that.
//
// Exits 0 if every check passed, 1 if any failed or it was stopped early, 2 if it can't join.
//
// What it can't see: the service drops a Frame with the wrong version, the wrong sender
// or over 1,500 bytes before any Member hears it. A Radio that sends those shows up here
// as missing Frames, or a Turn that ends on `silence`. The Radio's subprotocol offer and
// its pings go to the service only; the service logs `no subprotocol <name>` for a Radio
// that offers none.

import { fileURLToPath } from "node:url";
import { radio, readHeader, sleep, BASE, CODEC_PCM, FRAME_MS } from "./radio.mjs";

const CODEC_OPUS = 1;
const PCM_FRAME_BYTES = 648;
const MAX_OPUS_PAYLOAD = 1275;
const HEADER_BYTES = 8;

/**
 * Checks one Turn: the Frames a listening Member heard from Radio `id` between
 * `talking` and `end`, and the `end` reason. `prevSpurt` is the Radio's last Turn's
 * spurt on this connection, or null for its first. Returns the checks (each
 * { ok, what }), notes, the Turn's spurt and codecs.
 */
export function checkTurn({ id, frames, reason }, prevSpurt) {
  const checks = [];
  const notes = [];
  const check = (ok, what) => checks.push({ ok, what });

  check(frames.length > 0, `the Turn has Frames (${frames.length})`);
  const heard = frames.map((b) => ({ h: readHeader(b), bytes: b.byteLength }));
  const read = heard.filter((f) => f.h);
  check(read.length === frames.length, "every Frame has version 1 and is 8 to 1,500 bytes");

  const codecs = [...new Set(read.map((f) => f.h.codec))];
  check(codecs.every((c) => c === CODEC_PCM || c === CODEC_OPUS), `every Frame is codec 0 or 1 (got ${codecs.join(", ") || "none"})`);

  const senders = [...new Set(read.map((f) => f.h.sender))];
  check(senders.every((s) => s === id), `every Frame's sender is the Radio's id, ${id} (got ${senders.join(", ") || "none"})`);

  const pcm = read.filter((f) => f.h.codec === CODEC_PCM);
  const opus = read.filter((f) => f.h.codec === CODEC_OPUS);
  const badPcm = pcm.filter((f) => f.bytes !== PCM_FRAME_BYTES).length;
  const badOpus = opus.filter((f) => f.bytes - HEADER_BYTES < 1 || f.bytes - HEADER_BYTES > MAX_OPUS_PAYLOAD).length;
  check(badPcm + badOpus === 0, `codec 0 Frames are 648 bytes and codec 1 packets 1 to 1,275 bytes (${badPcm + badOpus} not)`);
  const opusSizes = [...new Set(opus.map((f) => f.bytes))];
  if (opusSizes.length > 1) notes.push(`codec 1 Frames come in ${opusSizes.length} sizes (${opusSizes.sort((a, b) => a - b).join(", ")} bytes): the spec says constant bitrate SHOULD be used`);

  const spurts = [...new Set(read.map((f) => f.h.spurt))];
  const spurt = read[0]?.h.spurt ?? null;
  check(spurts.length <= 1, `spurt is the same for the whole Turn (got ${spurts.join(", ")})`);
  if (spurt !== null) {
    if (prevSpurt === null) notes.push(`spurt ${spurt}: the first Turn seen from this connection, so nothing to compare it with`);
    else {
      const step = (spurt - prevSpurt) & 0xffff;
      check(step >= 1 && step < 0x8000, `spurt moved on from the last Turn (${prevSpurt} to ${spurt})`);
      if (step > 1 && step < 0x8000) notes.push(`spurt moved on by ${step}: the Radio pressed ${step - 1} time(s) without a Turn, as when the Floor is denied, which the spec allows`);
    }
  }

  const seqs = read.map((f) => f.h.seq);
  if (seqs.length) {
    check(seqs[0] === 0, `seq starts at 0 (got ${seqs[0]})`);
    check(seqs.every((s, i) => i === 0 || s > seqs[i - 1]), "seq never repeats or goes backwards");
    const missing = Math.max(...seqs) + 1 - new Set(seqs).size;
    if (missing > 0) notes.push(`${missing} Frame(s) missing from seq 0 to ${Math.max(...seqs)}: lost on the way, or dropped by the service`);
  }

  const why = { silence: ": the Radio stopped sending Frames while the button was held, or never sent end", limit: ": the Turn reached 60 s", left: ": the Radio's connection closed mid-Turn" };
  check(reason === "end", `the Turn ends with end, reason end (got ${reason}${why[reason] ?? ""})`);

  return { checks, notes, spurt: spurt ?? prevSpurt, codecs, frames: frames.length };
}

/**
 * Sorts what a listening Member hears into the Turns of the Radio named `target`,
 * and checks each with checkTurn(). Feed it every control message (with the time it
 * arrived) and every Frame. It follows the Radio to a new sender id if it reconnects.
 */
export class RadioCheck {
  constructor(target, { onTurn = () => {}, stayMs = 90_000 } = {}) {
    this.target = target;
    this.onTurn = onTurn;
    this.stayMs = stayMs;
    this.id = null;
    this.firstSeen = null;
    this.leftAt = null;
    this.prevSpurt = null;
    this.turn = null; // the Frames of the Turn under way, or null
  }

  control(m, now = Date.now()) {
    if (m.t === "joined") {
      const found = (m.members ?? []).filter((x) => x.name === this.target).at(-1);
      if (found) this.#see(found.id, now);
    } else if (m.t === "member" && m.present && m.name === this.target && m.id !== this.id) {
      this.#see(m.id, now);
    } else if (m.t === "member" && !m.present && m.id === this.id) {
      this.leftAt ??= now;
      this.id = null;
      this.turn = null;
    } else if (m.t === "talking" && m.who === this.id) {
      this.turn = [];
    } else if (m.t === "end" && m.who === this.id && this.turn) {
      const result = checkTurn({ id: this.id, frames: this.turn, reason: m.reason }, this.prevSpurt);
      this.turn = null;
      this.prevSpurt = result.spurt;
      this.onTurn(result);
    }
  }

  frame(bytes) {
    this.turn?.push(bytes);
  }

  /** The stay check once it's decided, as { ok, what }, or null while it isn't. */
  presence(now = Date.now()) {
    if (this.firstSeen === null) return null;
    const s = (ms) => `${Math.round(ms / 1000)} s`;
    if (this.leftAt !== null && this.leftAt - this.firstSeen < this.stayMs) {
      return { ok: false, what: `the Radio stays on the Channel for ${s(this.stayMs)} (it left after ${s(this.leftAt - this.firstSeen)}; near 75 s means it doesn't ping)` };
    }
    if (now - this.firstSeen >= this.stayMs) return { ok: true, what: `the Radio stays on the Channel for ${s(this.stayMs)}, so it pings` };
    return null;
  }

  #see(id, now) {
    this.id = id;
    this.prevSpurt = null; // a new connection may start its spurts anywhere
    this.turn = null;
    this.firstSeen ??= now;
  }
}

export function parseArgs(argv) {
  const opts = { channel: "test", name: "", as: "Radio check", turns: 3, stay: 90 };
  for (let i = 0; i < argv.length; i += 2) {
    const key = argv[i]?.replace(/^--/, "");
    const value = argv[i + 1];
    if (!(key in opts) || value === undefined) throw new Error(`unknown or incomplete option ${argv[i]}`);
    if (typeof opts[key] === "number") {
      const n = Number(value);
      const least = key === "turns" ? 1 : 0;
      if (!Number.isInteger(n) || n < least) throw new Error(`--${key} needs a whole number from ${least}, not ${value}`);
      opts[key] = n;
    } else opts[key] = value;
  }
  if (!opts.name) throw new Error("--name, the Radio under test, is needed");
  return opts;
}

/** Watches the Radio for `turns` Turns and `stay` seconds, and returns an exit code. */
export async function run({ channel, name, as, turns, stay }, log = console.log) {
  const r = radio(channel, as, { keep: false, protocols: ["overline.v1"] });
  let passed = 0;
  let failed = 0;
  let seen = 0;
  let stayed = stay === 0 ? { ok: true } : null;
  let done;
  const finished = new Promise((ok) => (done = ok));
  const tally = ({ ok, what }) => {
    ok ? passed++ : failed++;
    log(`  ${ok ? "ok  " : "FAIL"} ${what}`);
  };
  const maybeDone = () => seen >= turns && stayed && done(0);

  const c = new RadioCheck(name, {
    stayMs: stay * 1000,
    onTurn: (t) => {
      log(`Turn ${++seen} of ${turns}: spurt ${t.spurt}, ${t.frames} Frames (${((t.frames * FRAME_MS) / 1000).toFixed(2)} s), codec ${t.codecs.join(", ") || "none"}`);
      t.checks.forEach(tally);
      for (const n of t.notes) log(`  note ${n}`);
      if (seen === turns && !stayed) log(`Waiting until ${name} has been on the Channel for ${stay} s...`);
      maybeDone();
    },
  });

  r.onControl((m) => {
    const wasWatching = c.id;
    c.control(m);
    if (m.t === "joined") log(`Listening on #${channel} at ${BASE} as ${as}. ${c.id ? `${name} is here (id ${c.id})` : `Waiting for ${name} to join`}. Hold its talk button ${turns} time(s).`);
    else if (m.t === "member" && m.name === name) log(m.present ? `${name} joined (id ${m.id})` : `${name} left`);
    if (wasWatching === null && c.id !== null && m.t !== "joined") log(`Watching ${name} (id ${c.id})`);
  });
  r.onFrame((bytes) => c.frame(bytes));

  if (!(await r.opened)) {
    log(`Couldn't join #${channel} at ${BASE}: check BASE and TOKEN`);
    return 2;
  }
  const tick = setInterval(() => {
    if (stayed) return;
    stayed = c.presence();
    if (stayed) {
      tally(stayed);
      maybeDone();
    }
  }, 500);
  r.closed.then(() => done(1));
  process.once("SIGINT", () => done(1));

  const code = await finished;
  clearInterval(tick);
  await Promise.race([r.close(), sleep(2000)]);
  const complete = seen >= turns && stayed;
  log(`${passed} passed, ${failed} failed${complete ? "" : `, stopped after ${seen} of ${turns} Turn(s)`}`);
  return code === 0 && failed === 0 && complete ? 0 : code === 2 ? 2 : 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (e) {
    console.error(`${e.message}\nUsage: node test/radio-check.mjs --name <Radio> [--channel test] [--turns 3] [--stay 90] [--as "Radio check"]`);
    process.exit(2);
  }
  process.exit(await run(opts));
}
