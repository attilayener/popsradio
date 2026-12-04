// Checks the recorder from outside (#42): it listens on a Channel while a few
// lines of test code talk two Turns, a clean 3 s tone and one with Frames
// missing, then the WAV files it wrote are read back and checked.
//
//   node test/recorder-check.mjs [--keep <dir>]    # against `wrangler dev`, or set BASE and TOKEN
//
// With --keep the WAVs and the recorder's log are left in a fresh run-* folder
// inside <dir>, so runs never mix. Without it, they go in a temporary folder that
// is removed at the end.

import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, writeFileSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { radio, makeChannel, dropChannel, pcmFrame, frame, sleep, BASE, FRAME_SAMPLES, SAMPLE_RATE } from "./radio.mjs";

const keepAt = process.argv.indexOf("--keep");
const keepIn = keepAt > 0 ? process.argv[keepAt + 1] : null;
if (keepIn) mkdirSync(keepIn, { recursive: true });
const out = mkdtempSync(join(keepIn ?? tmpdir(), keepIn ? "run-" : "recorder-check-"));
const channel = `rec-${Math.random().toString(36).slice(2, 8)}`;
let failed = 0;
const check = (ok, what) => (ok || failed++, console.log(`${ok ? "  ok  " : "  FAIL"} ${what}`));

const LEVEL = 10000;
const tone = (seq, freq = 440) =>
  Int16Array.from({ length: FRAME_SAMPLES }, (_, i) => Math.round(LEVEL * Math.sin((2 * Math.PI * freq * (seq * FRAME_SAMPLES + i)) / SAMPLE_RATE)));

console.log(`Recorder check against ${BASE}, Channel ${channel}, WAVs in ${out}\n`);
const ref = await makeChannel(channel).catch((e) => (console.log(`  FAIL ${e.message}`), process.exit(1)));
const recorder = spawn(process.execPath, [fileURLToPath(new URL("./recorder.mjs", import.meta.url)), "--channel", channel, "--out", out, "--turns", "2"], {
  stdio: ["ignore", "pipe", "inherit"],
});
let log = "";
recorder.stdout.on("data", (d) => {
  log += d;
  process.stdout.write(`  recorder: ${d}`.replace(/\n(?=.)/g, "\n  recorder: "));
});
const exited = new Promise((ok) => recorder.on("exit", ok));

const talker = radio(channel, "Test Talker");
check(await talker.opened, "the test Talker joins");
const { you } = await talker.waitFor((m) => m.t === "joined");
for (let i = 0; i < 100 && !talker.got.some((m) => m.t === "member" && m.name === "Recorder"); i++) await sleep(50);

/** One real-time Turn of `frames` Frames, leaving out the seqs in `drop` and sending the seqs in `opus` as codec 1. */
async function turn(spurt, frames, drop = new Set(), opus = new Set()) {
  talker.got.length = 0;
  talker.send({ t: "floor" });
  await talker.waitFor((m) => m.t === "granted");
  const start = performance.now();
  for (let seq = 0; seq < frames; seq++) {
    const wait = start + seq * 20 - performance.now();
    if (wait > 0) await sleep(wait);
    if (opus.has(seq)) talker.ws.send(frame(you, spurt, seq, 60, 1));
    else if (!drop.has(seq)) talker.ws.send(pcmFrame(you, spurt, seq, tone(seq)));
  }
  talker.send({ t: "end" });
  await talker.waitFor((m) => m.t === "end");
}

await turn(0, 150);
await turn(1, 100, new Set([40, 41, 42]), new Set([60]));
const code = await Promise.race([exited, sleep(5000).then(() => "timeout")]);
await talker.close();
writeFileSync(join(out, "recorder.log"), log);

const readWav = (name) => {
  const b = readFileSync(join(out, name));
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const samples = new Int16Array((b.byteLength - 44) / 2).map((_, i) => v.getInt16(44 + i * 2, true));
  return { rate: v.getUint32(24, true), channels: v.getUint16(22, true), bits: v.getUint16(34, true), samples };
};
const same = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);

console.log();
check(code === 0, `the recorder exits 0 after 2 Turns (got ${code})`);
check(same(readdirSync(out).filter((f) => f.endsWith(".wav")).sort(), ["Test-Talker-spurt0.wav", "Test-Talker-spurt1.wav"]), "it writes Test-Talker-spurt0.wav and Test-Talker-spurt1.wav");

const clean = readWav("Test-Talker-spurt0.wav");
check(clean.rate === 16000 && clean.channels === 1 && clean.bits === 16, "the WAV is 16 kHz, mono, 16-bit");
check(clean.samples.length === 150 * 320, `the clean Turn is 3.00 s long (${(clean.samples.length / 16000).toFixed(2)} s)`);
const sent = new Int16Array(150 * 320);
for (let seq = 0; seq < 150; seq++) sent.set(tone(seq), seq * 320);
check(same(clean.samples, sent), "its samples are exactly the tone that was sent");

const gappy = readWav("Test-Talker-spurt1.wav");
check(gappy.samples.length === 100 * 320, `the Turn with seq 40 to 42 missing is still 2.00 s long (${(gappy.samples.length / 16000).toFixed(2)} s)`);
check(gappy.samples.subarray(40 * 320, 43 * 320).every((s) => s === 0), "the missing Frames are silence");
check(same(gappy.samples.subarray(43 * 320, 44 * 320), tone(43)) && same(gappy.samples.subarray(39 * 320, 40 * 320), tone(39)), "and the Frames either side are in their places");
check(gappy.samples.subarray(60 * 320, 61 * 320).every((s) => s === 0), "the codec 1 Frame at seq 60 is silence, not noise");
check(/Skipped a codec 1 Frame \(sender \d+, spurt 1, seq 60\)/.test(log), "and the recorder logs that it skipped it");
check(
  /spurt 1: 96 Frames, 2 gap\(s\), 4 Frame\(s\) missing, 2\.00 s/.test(log) && /gap: seq 40 to 42, 60 ms of silence/.test(log) && /gap: seq 60, 20 ms of silence/.test(log),
  "the gaps are logged",
);

await dropChannel(ref);
if (keepIn) console.log(`\nWAVs and recorder.log kept in ${out}`);
else rmSync(out, { recursive: true, force: true });
console.log(`\n${failed ? "FAILED" : "All passed"}`);
process.exit(failed ? 1 : 0);
