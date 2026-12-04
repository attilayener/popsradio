// The rules for names in URLs, shared by the Channel route and /transcribe.

import type { Account } from "./account";

/** The one Account, which resolves Channel names (#203), until there are more (#200). */
export function account(env: Env): DurableObjectStub<Account> {
  return env.ACCOUNT.get(env.ACCOUNT.idFromName("account"));
}

/** A Channel's name: 1 to 32 of a-z, 0-9 and '-'. */
export const CHANNEL_RE = /^[a-z0-9-]{1,32}$/;

/** A Member's name: 1 to 32 characters, none of them control characters. */
export function validName(name: string): boolean {
  const chars = [...name];
  return chars.length >= 1 && chars.length <= 32 && !/[\u0000-\u001f\u007f]/.test(name);
}

/** A Channel's reference, as a Radio must treat it (RFC 0004): opaque, 1 to 64 of A-Z, a-z, 0-9, - and _. */
export const REF_RE = /^[A-Za-z0-9_-]{1,64}$/;

/** Which Channel: by its name (`channel=`), or by its reference (`ref=`, RFC 0004), never both. */
export type Where = { channel: string; ref?: undefined } | { ref: string; channel?: undefined };

/** `channel` or `ref`: null with neither, "bad" with both or one that breaks its rule. */
function where(params: URLSearchParams): Where | "bad" | null {
  const channel = params.get("channel");
  const ref = params.get("ref");
  if (channel !== null && ref !== null) return "bad";
  if (channel !== null) return CHANNEL_RE.test(channel) ? { channel } : "bad";
  if (ref !== null) return REF_RE.test(ref) ? { ref } : "bad";
  return null;
}

/** Where /transcribe sends a Transcript: the Channel, and whose Turn it was. */
export type TranscriptTarget = Where & { who: number; spurt: number };

/**
 * /transcribe's `channel` or `ref`, `who` and `spurt` (protocol, "Transcripts"): null
 * with neither `channel` nor `ref` (answer only, send nothing), "bad" for a 400, or
 * the target.
 */
export function transcriptTarget(params: URLSearchParams): TranscriptTarget | "bad" | null {
  const at = where(params);
  if (at === null || at === "bad") return at;
  const who = uint16(params.get("who"));
  const spurt = uint16(params.get("spurt"));
  if (who === null || spurt === null) return "bad";
  return { ...at, who, spurt };
}

/**
 * GET /transcripts' `channel` or `ref`, and `before` (protocol, "Transcripts"): the
 * Channel, and the time (ms since 1970) to list the Transcripts before; "bad" for a 400.
 */
export function transcriptsQuery(params: URLSearchParams): (Where & { before: number }) | "bad" {
  const at = where(params);
  const digits = params.get("before") ?? "";
  const before = /^\d{1,16}$/.test(digits) ? Number(digits) : NaN;
  if (at === null || at === "bad" || !Number.isSafeInteger(before)) return "bad";
  return { ...at, before };
}

/** The Channel's object, by name or by reference, within the one Account; or why there is none. */
export async function resolveWhere(env: Env, at: Where): Promise<{ object: string } | "unknown" | "archived"> {
  const reg = account(env);
  return at.ref !== undefined ? reg.resolveRef(at.ref) : reg.resolve(at.channel);
}

/** A whole number from 0 to 65535, written in plain digits; otherwise null. */
function uint16(s: string | null): number | null {
  if (s === null || !/^\d{1,5}$/.test(s)) return null;
  const n = Number(s);
  return n <= 0xffff ? n : null;
}
