// Sends each Turn WAV to the Workers AI model the service uses and saves the
// model's full answer beside it as <name>.whisper.json, then prints a Markdown
// table of each Turn's length, level and what the model said (#169, measuring
// for #164). It asks four ways: as the service does today (audio only), with the
// model's voice-activity filter (`vad_filter`), and each of those in English.
//
//   node test/whisper-probe.mjs [file.wav ...]   # default: test/fixtures/turns/*.wav
//   node test/whisper-probe.mjs --table          # only the table, from the saved answers
//
// Calls the REST API from this laptop, not the deployed service: see workers-ai.mjs
// for the Cloudflare login it needs. Each call is a small, real charge on the account.

import { readFileSync, writeFileSync, readdirSync, existsSync } from "node:fs";
import { join, basename } from "node:path";
import { fileURLToPath } from "node:url";
import { readWav, measure } from "./turn-level.mjs";

export const MODEL = "@cf/openai/whisper-large-v3-turbo";
export const ASKS = {
  plain: {},
  vad: { vad_filter: true },
  en: { language: "en" },
  vad_en: { vad_filter: true, language: "en" },
};

const f = (x, d) => (Number.isFinite(x) ? x.toFixed(d) : x === -Infinity ? "-inf" : "-");
const text = (a) => (a ? a.text?.trim() || "(none)" : "-");

/** The scores of the segment the model thinks least likely to be speech. */
function scores(a) {
  if (!a) return "-";
  const worst = [...(a.segments ?? [])].sort((x, y) => y.no_speech_prob - x.no_speech_prob)[0];
  return worst ? `${f(worst.no_speech_prob, 2)} / ${f(worst.avg_logprob, 2)} / ${f(worst.compression_ratio, 2)}` : "-";
}

export const HEADER = [
  "| Turn | s | speech s | RMS / peak dBFS | as today | no-speech / logprob / compression | VAD (s after VAD) | English | no-speech / logprob / compression | VAD + English |",
  "|---|---|---|---|---|---|---|---|---|---|",
].join("\n");

export function row(name, m, answers) {
  const vad = answers.vad ? `${text(answers.vad)} ${f(answers.vad.transcription_info?.duration_after_vad, 2)} s` : "-";
  return `| ${name} | ${f(m.seconds, 2)} | ${f(m.speechSeconds, 2)} | ${f(m.rmsDb, 1)} / ${f(m.peakDb, 1)} | ${text(answers.plain)} | ${scores(answers.plain)} | ${vad} | ${text(answers.en)} | ${scores(answers.en)} | ${text(answers.vad_en)} |`;
}

const saved = (wavPath) => wavPath.replace(/\.wav$/, ".whisper.json");

async function ask(wavBytes) {
  const { run, toBase64 } = await import("./workers-ai.mjs");
  const audio = toBase64(wavBytes);
  const answers = {};
  for (const [how, extra] of Object.entries(ASKS)) answers[how] = await run(MODEL, { audio, ...extra });
  return answers;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const tableOnly = args.includes("--table");
  const dir = fileURLToPath(new URL("./fixtures/turns/", import.meta.url));
  const files = args.filter((a) => !a.startsWith("--"));
  const wavs = files.length ? files : readdirSync(dir).filter((n) => n.endsWith(".wav")).sort().map((n) => join(dir, n));
  const rows = [];
  for (const path of wavs) {
    const bytes = readFileSync(path);
    const { rate, samples } = readWav(bytes);
    let answers = {};
    if (tableOnly) {
      if (existsSync(saved(path))) answers = JSON.parse(readFileSync(saved(path), "utf8")).answers;
    } else {
      answers = await ask(bytes);
      writeFileSync(saved(path), JSON.stringify({ model: MODEL, asks: ASKS, at: new Date().toISOString(), answers }, null, 2) + "\n");
      console.error(`${basename(path)}: ${text(answers.plain)}`);
    }
    rows.push(row(basename(path, ".wav"), measure(samples, rate), answers));
  }
  console.log([HEADER, ...rows].join("\n"));
}
