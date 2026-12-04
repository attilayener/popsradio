// Unit tests for the whisper probe's table (#169).
import { test } from "node:test";
import assert from "node:assert/strict";
import { ASKS, row, HEADER } from "./whisper-probe.mjs";

const answer = (text, segments = [], afterVad = 1) => ({ text, transcription_info: { language: "en", duration: 1, duration_after_vad: afterVad }, segments });
const seg = (text, no_speech_prob, avg_logprob, compression_ratio) => ({ text, no_speech_prob, avg_logprob, compression_ratio });

test("it asks as the service does today, with the VAD filter, and with each in English", () => {
  assert.deepEqual(ASKS.plain, {});
  assert.deepEqual(ASKS.vad, { vad_filter: true });
  assert.deepEqual(ASKS.en, { language: "en" });
  assert.deepEqual(ASKS.vad_en, { vad_filter: true, language: "en" });
});

test("a row gives the levels, each answer's text, and the worst segment's scores", () => {
  const r = row("synth-click", { seconds: 0.3, speechSeconds: 0.02, peakDb: -3.04, rmsDb: -40.06 }, {
    plain: answer("Thank you.", [seg(" Thank you.", 0.01, -0.41, 0.55)]),
    vad: answer("", [], 0),
    en: answer("Thank you.", [seg(" Thank", 0.2, -0.3, 0.5), seg(" you.", 0.6, -0.9, 0.4)]),
    vad_en: answer("", [], 0),
  });
  assert.equal(r, "| synth-click | 0.30 | 0.02 | -40.1 / -3.0 | Thank you. | 0.01 / -0.41 / 0.55 | (none) 0.00 s | Thank you. | 0.60 / -0.90 / 0.40 | (none) |");
});

test("silence's -Infinity shows as -inf, and a missing answer as a dash", () => {
  const r = row("synth-silence", { seconds: 0.5, speechSeconds: 0, peakDb: -Infinity, rmsDb: -Infinity }, {});
  assert.equal(r, "| synth-silence | 0.50 | 0.00 | -inf / -inf | - | - | - | - | - | - |");
});

test("the header has a column for every cell of a row", () => {
  const cells = (s) => s.split("\n")[0].split("|").length;
  assert.equal(cells(HEADER), cells(row("x", { seconds: 0, speechSeconds: 0, peakDb: 0, rmsDb: 0 }, {})));
});
