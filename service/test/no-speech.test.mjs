// Tests for #164: a Turn with no real speech in it gets no Transcript. They POST
// each Turn in test/fixtures/turns/ to /transcribe (src/transcribe.ts, run under
// Node), with the model's saved answers (#169) standing in for Workers AI, and a
// stand-in Channel that notes what it is sent.
//
//   node --test test/no-speech.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { DIR } from "./turn-fixtures.mjs";
import { wav } from "./recorder.mjs";

// Lets Node load src/transcribe.ts: ".ts" on its imports.
register(
  "data:text/javascript," +
    encodeURIComponent(`
      export function resolve(spec, ctx, next) {
        return next(/^\\.\\/[\\w-]+$/.test(spec) ? spec + ".ts" : spec, ctx);
      }`),
);
// Workers' constant-time compare, which Node's Web Crypto doesn't have.
crypto.subtle.timingSafeEqual ??= (a, b) => Buffer.from(a).equals(Buffer.from(b));
const { transcribe } = await import("../src/transcribe.ts");

const TOKEN = "test-token";
const names = readdirSync(DIR).filter((f) => f.endsWith(".wav")).map((f) => f.slice(0, -4));
const NOISE = names.filter((n) => n.startsWith("r1b-room-") || n.startsWith("synth-"));
const SPEECH = names.filter((n) => n.startsWith("r1b-speaker-") || n.startsWith("tts-"));

/** The model's saved answer to an ask: `vad` with vad_filter, `plain` without. */
function replay(name) {
  const { answers } = JSON.parse(readFileSync(join(DIR, `${name}.whisper.json`), "utf8"));
  return (input) => {
    assert.ok(!input.language, "no language is asked for");
    return answers[input.vad_filter ? "vad" : "plain"];
  };
}

/** POSTs a WAV to /transcribe for Channel `family`, Member 1, spurt 7. */
async function post(wav, { answer, fake } = {}) {
  const asks = [];
  const sent = [];
  const env = {
    TEST_TOKEN: TOKEN,
    ...(fake !== undefined && { FAKE_TRANSCRIPT: fake }),
    AI: {
      async run(model, input) {
        asks.push({ model, ...input, audio: undefined });
        if (!answer) throw new Error("the model wasn't to be called");
        return answer(input);
      },
    },
    // The Account's register (#203): every name is a Channel, kept in its own object.
    // The test token's Account is the first (#334), from the directory. Never past its quota (#342).
    ACCOUNT: {
      idFromString: (id) => id,
      get: () => ({ resolve: async (name) => ({ object: name, ref: name }), pausedUntil: async () => null, useTranscribed: async () => null }),
    },
    DIRECTORY: { idFromName: (name) => name, get: () => ({ firstAccount: async () => "first" }) },
    CHANNEL: {
      idFromName: (name) => name,
      get: () => ({
        isPrivate: async () => false,
        transcript: async (who, spurt, text) => (sent.push({ who, spurt, text }), "sent"),
      }),
    },
  };
  const url = new URL(`http://127.0.0.1/transcribe?token=${TOKEN}&channel=family&who=1&spurt=7`);
  const res = await transcribe(new Request(url, { method: "POST", body: wav }), env, url);
  return { status: res.status, text: (await res.json()).text, asks, sent };
}

const fixture = (name) => readFileSync(join(DIR, `${name}.wav`));

test("the fixtures are all here: 14 noise Turns and 12 speech Turns", () => {
  assert.equal(NOISE.length, 14);
  assert.equal(SPEECH.length, 12);
});

// The one noise Turn loud and long enough to reach the model (#171): 0.42 s of
// "speech" by level at -27.4 dBFS. The model's filter empties it (#170).
const PAST_THE_GATE = ["synth-breath"];

for (const name of NOISE) {
  const skipped = !PAST_THE_GATE.includes(name);
  test(`noise: ${name} gives no Transcript${skipped ? ", and the model isn't asked" : ""}`, async () => {
    const r = await post(fixture(name), { answer: replay(name) });
    assert.equal(r.status, 200);
    assert.equal(r.text, "", "the POST is answered with empty text");
    assert.deepEqual(r.sent, [], "nothing is sent to the Channel, so nothing is kept");
    assert.equal(r.asks.length, skipped ? 0 : 1);
  });
}

for (const name of SPEECH) {
  test(`speech: ${name} gives a Transcript`, async () => {
    const r = await post(fixture(name), { answer: replay(name) });
    assert.equal(r.status, 200);
    assert.ok(r.asks.length > 0, "the model is asked");
    assert.notEqual(r.text, "", "words come back");
    assert.deepEqual(r.sent, [{ who: 1, spurt: 7, text: r.text }], "and are sent to the Channel");
  });
}

test("the model is asked with its voice-activity filter", async () => {
  const r = await post(fixture("tts-yes"), { answer: replay("tts-yes") });
  assert.deepEqual(r.asks, [{ model: "@cf/openai/whisper-large-v3-turbo", vad_filter: true, audio: undefined }]);
  assert.equal(r.text, "Yes.");
});

test("loud, clear speech that the filter empties is asked again without it", async () => {
  // "Chris?" through R1 B's mic: peak -2.1 dBFS, 0.34 s of speech. The filter drops it.
  const r = await post(fixture("r1b-speaker-name"), { answer: replay("r1b-speaker-name") });
  assert.deepEqual(r.asks.map((a) => !!a.vad_filter), [true, false]);
  assert.equal(r.text, "Chris?");
});

test("a quieter Turn that the filter empties isn't asked again", async () => {
  // The breath: past the gate, but its peak (-27.4 dBFS) is well under -10.
  const r = await post(fixture("synth-breath"), { answer: replay("synth-breath") });
  assert.deepEqual(r.asks.map((a) => !!a.vad_filter), [true]);
});

/** A Turn of a 300 Hz tone, `s` seconds at `dbfs` peak, with half a second of silence either side. */
function toneTurn(s, dbfs) {
  const amp = 32768 * 10 ** (dbfs / 20);
  const tone = Array.from({ length: Math.round(s * 16000) }, (_, i) => Math.round(amp * Math.sin((2 * Math.PI * 300 * i) / 16000)));
  return wav(Int16Array.from([...new Int16Array(8000), ...tone, ...new Int16Array(8000)]));
}

test("the gate: under 0.25 s of speech, or a peak under -30 dBFS, isn't sent to the model", async () => {
  const answer = () => ({ text: "Thank you." });
  assert.equal((await post(toneTurn(0.2, -6), { answer })).asks.length, 0, "0.2 s, loud: too short");
  assert.equal((await post(toneTurn(1, -32), { answer })).asks.length, 0, "1 s at -32 dBFS: too quiet");
  const past = await post(toneTurn(0.3, -20), { answer });
  assert.equal(past.asks.length, 1, "0.3 s at -20 dBFS goes to the model");
  assert.equal(past.text, "Thank you.");
});

test("a WAV that can't be measured (not 16-bit mono) still goes to the model", async () => {
  const stereo = wav(new Int16Array(16000));
  new DataView(stereo.buffer).setUint16(22, 2, true);
  const r = await post(stereo, { answer: () => ({ text: "Hello." }) });
  assert.equal(r.asks.length, 1);
  assert.equal(r.text, "Hello.");
});

test("loud but under 0.3 s of speech: past the gate, but not asked again when the filter empties it", async () => {
  const r = await post(toneTurn(0.28, -6), { answer: (input) => ({ text: input.vad_filter ? "" : "Thank you." }) });
  assert.deepEqual(r.asks.map((a) => !!a.vad_filter), [true]);
  assert.equal(r.text, "");
});

test("a WAV with a rate of 0 is still answered, not measured", async () => {
  const zero = fixture("tts-ok");
  new DataView(zero.buffer, zero.byteOffset).setUint32(24, 0, true);
  const r = await post(zero, { answer: () => ({ text: "" }) });
  assert.equal(r.status, 200);
  assert.equal(r.text, "");
});

test("the model's answer is trimmed, and only white space counts as empty", async () => {
  const words = await post(fixture("tts-ok"), { answer: () => ({ text: "  Okay.  " }) });
  assert.equal(words.text, "Okay.");
  const blank = await post(fixture("synth-breath"), { answer: () => ({ text: "  " }) });
  assert.equal(blank.text, "");
  assert.deepEqual(blank.sent, []);
});

test("words with no audio left after the filter count as none", async () => {
  const r = await post(fixture("tts-ok"), { answer: () => ({ text: "Thank you.", transcription_info: { duration_after_vad: 0 } }) });
  assert.equal(r.text, "");
  assert.deepEqual(r.sent, []);
});

test("FAKE_TRANSCRIPT still stands in for the model under wrangler dev --local", async () => {
  const r = await post(fixture("tts-hello"), { fake: "Dinner's at six" });
  assert.equal(r.text, "Dinner's at six");
  assert.deepEqual(r.asks, []);
  assert.deepEqual(r.sent, [{ who: 1, spurt: 7, text: "Dinner's at six" }]);
});

test("FAKE_TRANSCRIPT is every Turn's words, silence included, as the smoke and web checks need", async () => {
  const r = await post(fixture("synth-silence"), { fake: "Dinner's at six" });
  assert.equal(r.text, "Dinner's at six");
  assert.deepEqual(r.asks, []);
});

test("a model failure is still 502, and nothing is sent", async () => {
  const r = await post(fixture("tts-hello"), { answer: () => Promise.reject(new Error("down")) });
  assert.equal(r.status, 502);
  assert.deepEqual(r.sent, []);
});
