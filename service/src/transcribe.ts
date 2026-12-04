// POST /transcribe?token=<token>[&channel=<channel>&who=<id>&spurt=<spurt>]: one
// Turn as a WAV in, {"text": …} out, from Workers AI Whisper (#52). A separate
// route from the Channel's Durable Object, which never reads audio.
//
// With channel, who and spurt (protocol, "Transcripts", #104) the Talker sends its
// own Turn, and if `who` is a Member of that Channel, its Durable Object sends
// {"t":"transcript","who","spurt","text"} to every Member, the Talker included.
// Without channel it only answers, as before. While the Channel is Private
// (protocol, "Private", #123) it answers 409 and makes, sends and keeps nothing.
// A Turn with no real speech in it (#164, see words.ts) is answered {"text": ""},
// and nothing is sent or kept.
//
//   curl -X POST --data-binary @turn.wav -H 'Content-Type: audio/wav' \
//        'http://127.0.0.1:8787/transcribe?token=<token>&channel=family&who=1&spurt=12'
//
// A paired Radio sends `ref=<ref>` in place of `channel` and signs the request, with the
// WAV as the body its signature covers (RFC 0004, RFC 0003): the seam is handed the
// body. Both `ref` and `channel` is 400.
//
// Answers: 200 {"text": …}, 401 wrong token, 400 not a WAV or a bad channel, ref, who
// or spurt, 409 the Channel is Private, 413 over 62 s of codec 0 audio, 405 not
// POST, 502 if Whisper fails. By reference: the signature's 400, 401, 403 `not paired`
// or 410 `removed`, and 404 for a reference that is unknown or archived. The Channel is
// looked up in the Radio's own Account (#334), so another Account's Channel answers as
// one in no Account: 400 by name, 404 by reference. CORS lets the site call it.
//
// GET /transcripts?token=<token>&channel=<channel>&before=<at> (protocol,
// "Transcripts", #119): {"list": […]}, up to 20 of the Channel's kept Transcripts
// that ended before `before`, oldest first. Answers: 200, 401 wrong token, 400 a
// missing or bad channel or before, 405 not GET. `ref=` as for /transcribe, signed
// with no body. The same CORS.
//
// FAKE_TRANSCRIPT, a var for `wrangler dev --local` only (which has no Workers AI):
// when set, it is the words of every Turn and Whisper isn't called. Never set it in
// wrangler.jsonc or on the deployed service.

import { byKey, identify, type Identity } from "./identity.ts";
import { transcriptTarget, transcriptsQuery, type Where } from "./params.ts";
import { accountOf, registerOf } from "./which-account.ts";
import { MODEL, turnWords } from "./words.ts";

// The longest Turn: 60 s from the grant (the service's limit), up to 1 s of Pre-roll
// from before it, and a second spare, at 16 kHz mono 16-bit.
const MAX_SECONDS = 62;
const MAX_BYTES = 44 + MAX_SECONDS * 16000 * 2;

/** The site, and a page served from this laptop for testing. */
export function allowedOrigin(origin: string | null): string | null {
  if (!origin) return null;
  if (origin === "https://popsradio.chrisbarlow.nz") return origin;
  if (/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)) return origin;
  return null;
}

function cors(request: Request): Record<string, string> {
  const origin = allowedOrigin(request.headers.get("Origin"));
  return origin
    ? { "Access-Control-Allow-Origin": origin, "Access-Control-Allow-Methods": "GET, POST, OPTIONS", "Access-Control-Allow-Headers": "Content-Type", Vary: "Origin" }
    : { Vary: "Origin" };
}

function json(body: object, status: number, request: Request): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", ...cors(request) } });
}

/**
 * The Channel's object the request names, looked up in the asking Radio's own Account
 * (#334), or the answer that refuses it. By reference (RFC 0004) it must be a Radio by its
 * own key, and a Channel its Account doesn't have is 404, so the Radio fetches its list
 * again. By name, any Radio, and 400 as before.
 */
async function channelOf(who: Identity, at: Where, env: Env, request: Request): Promise<{ object: string } | Response> {
  let by: Identity = who;
  if (at.ref !== undefined) {
    const signed = byKey(who);
    if ("error" in signed) return json({ error: signed.error }, signed.status, request);
    by = signed.who;
  } else if (who.kind !== "radio") {
    return json({ error: "Unauthorised" }, 401, request);
  }
  const account = await accountOf(by, env);
  if (account === null) return json({ error: "No such Account" }, 404, request);
  const reg = registerOf(env, account);
  const found = at.ref !== undefined ? await reg.resolveRef(at.ref) : await reg.resolve(at.channel);
  if (typeof found !== "string") return found;
  return json({ error: found === "archived" ? "The Channel is archived" : "No such Channel" }, at.ref !== undefined ? 404 : 400, request);
}

export async function transcribe(request: Request, env: Env, url: URL): Promise<Response> {
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors(request) });
  if (request.method !== "POST") return json({ error: "POST a WAV" }, 405, request);
  const tooLong = () => json({ error: `Over ${MAX_SECONDS} s of audio` }, 413, request);
  if (Number(request.headers.get("Content-Length") ?? 0) > MAX_BYTES) return tooLong();
  // A Radio's signature covers the WAV (RFC 0003), so the seam is handed it.
  const body = new Uint8Array(await request.arrayBuffer());
  if (body.byteLength > MAX_BYTES) return tooLong();
  const who = await identify(request, env, { body });

  const target = transcriptTarget(url.searchParams);
  if (target === null || target === "bad") {
    if (who.kind !== "radio") return json({ error: "Unauthorised" }, 401, request);
    if (target === "bad") return json({ error: "Bad channel, ref, who or spurt" }, 400, request);
  }
  const object = target && (await channelOf(who, target, env, request));
  if (object instanceof Response) return object;
  const channel = object && env.CHANNEL.get(env.CHANNEL.idFromName(object.object));
  const isPrivate = () => json({ error: "The Channel is Private" }, 409, request);
  if (await channel?.isPrivate()) return isPrivate();

  const tag = (at: number) => String.fromCharCode(...body.subarray(at, at + 4));
  if (body.byteLength < 44 || tag(0) !== "RIFF" || tag(8) !== "WAVE") return json({ error: "Not a WAV" }, 400, request);

  let text: string;
  try {
    text = await words(body, env);
  } catch (e) {
    console.error("transcribe failed", e);
    return json({ error: "Transcription failed" }, 502, request);
  }
  if (channel && target && text) {
    try {
      // Private here means the mode flipped while Whisper was working.
      if ((await channel.transcript(target.who, target.spurt, text)) === "private") return isPrivate();
    } catch (e) {
      console.error("transcript not sent", e); // the Talker still gets its words
    }
  }
  return json({ text }, 200, request);
}

export async function transcripts(request: Request, env: Env, url: URL): Promise<Response> {
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors(request) });
  if (request.method !== "GET") return json({ error: "GET only" }, 405, request);
  const who = await identify(request, env);
  const query = transcriptsQuery(url.searchParams);
  if (query === "bad") return json(who.kind === "radio" ? { error: "Bad channel, ref or before" } : { error: "Unauthorised" }, who.kind === "radio" ? 400 : 401, request);
  const found = await channelOf(who, query, env, request);
  if (found instanceof Response) return found;
  const channel = env.CHANNEL.get(env.CHANNEL.idFromName(found.object));
  return json({ list: await channel.transcripts(query.before) }, 200, request);
}

/**
 * The Turn's words (see words.ts), or FAKE_TRANSCRIPT's under `wrangler dev --local`:
 * every Turn's, silence included, since the smoke and web checks send silent Turns.
 */
function words(wav: Uint8Array, env: Env): Promise<string> {
  const fake = (env as Env & { FAKE_TRANSCRIPT?: string }).FAKE_TRANSCRIPT;
  if (fake !== undefined) return Promise.resolve(fake);
  return turnWords(wav, (ask) => env.AI.run(MODEL, ask));
}
