// Checks the tone talker from outside, as a second Member of the Channel would see
// it (#41): `talking`, 150 Frames with seq 0 to 149 arriving in real time, then
// `end` with reason end.
//
//   node test/tone-talker-check.mjs          # against `wrangler dev`, or set BASE and TOKEN

import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { radio, makeChannel, dropChannel, readFrame, BASE } from "./radio.mjs";

const channel = `tone-${Math.random().toString(36).slice(2, 8)}`;
let failed = 0;
const check = (ok, what) => (ok || failed++, console.log(`${ok ? "  ok  " : "  FAIL"} ${what}`));

console.log(`Tone talker check against ${BASE}, Channel ${channel}\n`);
const ref = await makeChannel(channel).catch((e) => (console.log(`  FAIL ${e.message}`), process.exit(1)));
const listener = radio(channel, "Listener");
check(await listener.opened, "the listening Member joins");
await listener.waitFor((m) => m.t === "joined");
const arrivals = [];
listener.onFrame(() => arrivals.push(performance.now()));

const talker = spawn(process.execPath, [fileURLToPath(new URL("./tone-talker.mjs", import.meta.url)), "--channel", channel], {
  stdio: ["ignore", "pipe", "inherit"],
});
talker.stdout.on("data", (d) => process.stdout.write(`  tone talker: ${d}`.replace(/\n(?=.)/g, "\n  tone talker: ")));
const code = await new Promise((ok) => talker.on("exit", ok));

const talking = await listener.waitFor((m) => m.t === "talking", 1000);
const end = await listener.waitFor((m) => m.t === "end", 1000);
const frames = listener.frames.map(readFrame);
const span = (arrivals.at(-1) - arrivals[0]) / 1000;
let busiest = 0;
for (let i = 0, j = 0; i < arrivals.length; i++) {
  while (arrivals[i] - arrivals[j] > 100) j++;
  busiest = Math.max(busiest, i - j + 1);
}

console.log();
check(code === 0, `the tone talker exits 0 (got ${code})`);
check(!!talking && talking.who === frames[0]?.sender, "the listener gets talking, from the tone talker's id");
check(frames.length === 150, `150 Frames arrive (got ${frames.length})`);
check(frames.every((f, i) => f && f.seq === i && f.spurt === 0 && f.codec === 0 && f.samples.length === 320), "seq 0 to 149 in order, spurt 0, codec 0, 320 samples each");
check(listener.frames.every((b) => b.byteLength === 648), "every Frame is 648 bytes");
check(end?.reason === "end" && end.who === talking?.who, `then end, reason end (got ${end?.reason})`);
check(span >= 2.9 && span <= 3.3, `they arrive over ${span.toFixed(2)} s, not all at once`);
check(busiest <= 10, `at most ${busiest} Frames arrive in any 100 ms (real time is 5)`);

await listener.close();
await dropChannel(ref);
console.log(`\n${failed ? "FAILED" : "All passed"}`);
process.exit(failed ? 1 : 0);
