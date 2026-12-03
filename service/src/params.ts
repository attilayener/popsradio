// The rules for names in URLs, shared by the Channel route and /transcribe.

/** A Channel's name: 1 to 32 of a-z, 0-9 and '-'. */
export const CHANNEL_RE = /^[a-z0-9-]{1,32}$/;

/** A Member's name: 1 to 32 characters, none of them control characters. */
export function validName(name: string): boolean {
  const chars = [...name];
  return chars.length >= 1 && chars.length <= 32 && !/[\u0000-\u001f\u007f]/.test(name);
}

/** Where /transcribe sends a Transcript: the Channel, and whose Turn it was. */
export interface TranscriptTarget {
  channel: string;
  who: number;
  spurt: number;
}

/**
 * /transcribe's `channel`, `who` and `spurt` (protocol, "Transcripts"): null
 * without `channel` (answer only, send nothing), "bad" for a 400, or the target.
 */
export function transcriptTarget(params: URLSearchParams): TranscriptTarget | "bad" | null {
  const channel = params.get("channel");
  if (channel === null) return null;
  const who = uint16(params.get("who"));
  const spurt = uint16(params.get("spurt"));
  if (!CHANNEL_RE.test(channel) || who === null || spurt === null) return "bad";
  return { channel, who, spurt };
}

/** A whole number from 0 to 65535, written in plain digits; otherwise null. */
function uint16(s: string | null): number | null {
  if (s === null || !/^\d{1,5}$/.test(s)) return null;
  const n = Number(s);
  return n <= 0xffff ? n : null;
}
