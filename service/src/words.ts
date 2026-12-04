// A Turn's words from Workers AI Whisper, or "" when the Turn has no real speech
// in it (#164). Given audio with no speech, Whisper makes up a stock phrase from
// its training ("Thank you.", "You", "We'll be right back."), so:
//
// - #170: the model is asked with its voice-activity filter (`vad_filter`). On the
//   Turns measured in #169 it empties all 14 noise Turns, and keeps 11 of the 12
//   speech Turns. The model's own no-speech score isn't used: Workers AI gives 0
//   for every segment, speech or noise.
// - The filter also dropped one loud, clear word ("Chris?" through an R1's mic). So
//   when it empties a Turn that is loud (peak at least -10 dBFS) with at least
//   0.3 s of speech by level, the model is asked again without it. No noise Turn
//   measured in #169 is that loud for that long: a click or a tap is loud but short,
//   and loud room noise peaked at -15 dBFS. The risk accepted: noise louder than
//   that, for longer, gets the plain answer, stock phrase and all (#172's case).

import { measure, readWav, type Level } from "./turn-level";

export const MODEL = "@cf/openai/whisper-large-v3-turbo";
/** Asking again without the filter: the least peak (dBFS) and speech by level (s). */
export const ASK_AGAIN_PEAK_DB = -10;
export const ASK_AGAIN_SPEECH_S = 0.3;

/** What /transcribe asks the model, and the part of its answer it reads. */
export interface WhisperAsk {
  audio: string;
  vad_filter?: boolean;
}
export interface WhisperAnswer {
  text?: string;
  transcription_info?: { duration_after_vad?: number };
}
export type Whisper = (ask: WhisperAsk) => Promise<WhisperAnswer>;

/** The Turn's words, trimmed, or "" if it has no real speech in it. */
export async function turnWords(wav: Uint8Array, whisper: Whisper): Promise<string> {
  const audio = toBase64(wav);
  const filtered = textOf(await whisper({ audio, vad_filter: true }));
  if (filtered) return filtered;
  const level = levelOf(wav);
  if (level && level.peakDb >= ASK_AGAIN_PEAK_DB && level.speechSeconds >= ASK_AGAIN_SPEECH_S) {
    return textOf(await whisper({ audio }));
  }
  return "";
}

/** The answer's words, or "" when the filter left no audio at all. */
const textOf = (answer: WhisperAnswer) => (answer.transcription_info?.duration_after_vad === 0 ? "" : (answer.text ?? "").trim());

/** The Turn's level, or null for a WAV that isn't 16-bit mono PCM, which the model may still read. */
function levelOf(wav: Uint8Array): Level | null {
  try {
    const { samples, rate } = readWav(wav);
    return measure(samples, rate);
  } catch {
    return null;
  }
}

function toBase64(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
