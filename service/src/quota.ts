// The daily quota of transcribed minutes (#342, spec #327 "Quotas", RFC 0007). Each
// Account has one: 15 minutes a day unless a Steward sets another, counted per UTC day
// (00:00 to 00:00 UTC). The Account's register keeps the quota and today's use
// (src/account.ts); this file has the day's arithmetic and what the Portal and Radios are
// told. The routes are in the Steward's table (src/beta.ts) and the Portal's (src/admin.ts).
//
// What counts: the seconds of audio in every Turn /transcribe answers 200 for (with a
// Channel or without), by the WAV's length, against the Account the request resolves to,
// on the UTC day the POST arrived. The Turn that crosses the line is transcribed in full
// and counted; from then the Account is paused until the next 00:00 UTC, and /transcribe
// answers 429 `Transcripts paused` (src/transcribe.ts). Talking never stops: the Floor,
// Frames and Turns don't know about any of this.
//
// Paused means today's use has reached the quota (so a quota of 0 pauses at once). Every
// connection on every Channel in use of the Account is told {"t":"paused","on":true,
// "resumes"} when that starts: the crossing Turn, or a Steward lowering the quota to
// today's use or below; and {"t":"paused","on":false} only when a Steward raises it above
// today's use. Nothing is sent at 00:00 UTC: Radios clear the pause at `resumes`.
//
// The Steward's route (src/beta.ts's table), in the Portal at /portal/api/beta:
//
//   PUT /accounts/<account>/quota   {"minutes": 0 to 1440} → Quota. 400 for a bad body, 404 for
//                                   no such Account. A change writes one `set quota` entry in
//                                   the Steward record and one `quota changed` entry in the
//                                   Account's record of changes; the same quota again writes
//                                   none, and a refused request writes none
//
// And an Owner's or Admin's, in their Account (src/admin.ts's table):
//
//   GET /quota                      → Quota
//
// A Quota is {"minutes", "usedSeconds", "paused", "resumes"}: the daily quota, the seconds
// transcribed today, whether Transcripts are paused, and the next 00:00 UTC in ms since
// 1970, when today's use starts again.

import type { Account } from "./account.ts";
import { now } from "./clock.ts";

export const DAY_MS = 24 * 60 * 60 * 1000;
/** Every Account's quota until a Steward sets another (spec #327). */
export const DEFAULT_MINUTES = 15;
/** The most a Steward may set: every minute of the day. */
export const MAX_MINUTES = 24 * 60;

/** An Account's quota and today's use, as the Portal and the Steward see it. */
export interface Quota {
  minutes: number;
  usedSeconds: number;
  paused: boolean;
  resumes: number;
}

/** The UTC day `t` falls on, as its first ms: the key today's use is kept under. */
export const dayOf = (t: number): number => Math.floor(t / DAY_MS) * DAY_MS;

/** The next 00:00 UTC after `t`. */
export const nextMidnight = (t: number): number => dayOf(t) + DAY_MS;

/** A WAV's seconds of audio, in ms: 16 kHz mono 16-bit after the 44-byte header, as a Turn is sent. */
export const audioMs = (wav: Uint8Array): number => Math.round(Math.max(0, wav.byteLength - 44) / 32);

/** A quota a Steward may set: a whole number of minutes, 0 to MAX_MINUTES. */
export const goodMinutes = (m: unknown): m is number => typeof m === "number" && Number.isInteger(m) && m >= 0 && m <= MAX_MINUTES;

/** RFC 0007's control message: paused until `resumes`, or (null) resumed early. */
export const pausedMessage = (resumes: number | null) => (resumes === null ? { t: "paused", on: false } : { t: "paused", on: true, resumes });

/**
 * A join's request to the Channel's object, with `paused` (when Transcripts resume) if the
 * Account `reg` is paused now: the object sends it straight after `transcripts`.
 */
export async function addPaused(inner: URL, reg: DurableObjectStub<Account>, env: Env): Promise<void> {
  const resumes = await reg.pausedUntil(now(env));
  if (resumes !== null) inner.searchParams.set("paused", String(resumes));
}

/**
 * Tells every connection on every Channel in use of the Account `reg` that its Transcripts
 * are paused until `resumes`, or (null) have resumed early. A Channel that can't be told
 * is logged: its Radios still meet the 429, and hear it on their next join.
 */
export async function tellPaused(env: Env, reg: DurableObjectStub<Account>, resumes: number | null): Promise<void> {
  const objects = await reg.objectsInUse();
  await Promise.all(
    objects.map(async (object) => {
      try {
        await env.CHANNEL.get(env.CHANNEL.idFromName(object)).paused(resumes);
      } catch (e) {
        console.error("paused not told", object, e);
      }
    }),
  );
}
