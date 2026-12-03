// POST /transcribe?token=<token>[&channel=<channel>&who=<id>&spurt=<spurt>]: one
// Turn as a WAV in, {"text": …} out, from Workers AI Whisper (#52). A separate
// route from the Channel's Durable Object, which never reads audio.
//
// With channel, who and spurt (protocol, "Transcripts", #104) the Talker sends its
// own Turn, and if `who` is a Member of that Channel, its Durable Object sends
// {"t":"transcript","who","spurt","text"} to every Member, the Talker included.
// Without channel it only answers, as before. While the Channel is Private
// (protocol, "Private", #123) it answers 409 and makes, sends and keeps nothing.
//
//   curl -X POST --data-binary @turn.wav -H 'Content-Type: audio/wav' \
//        'http://127.0.0.1:8787/transcribe?token=<token>&channel=family&who=1&spurt=12'
//
// Answers: 200 {"text": …}, 401 wrong token, 400 not a WAV or a bad channel, who
// or spurt, 409 the Channel is Private, 413 over 62 s of codec 0 audio, 405 not
// POST, 502 if Whisper fails.
// CORS lets the site call it.
//
// GET /transcripts?token=<token>&channel=<channel>&before=<at> (protocol,
// "Transcripts", #119): {"list": […]}, up to 20 of the Channel's kept Transcripts
// that ended before `before`, oldest first. Answers: 200, 401 wrong token, 400 a
// missing or bad channel or before, 405 not GET. The same CORS.
//
// FAKE_TRANSCRIPT, a var for `wrangler dev --local` only (which has no Workers AI):
// when set, it is the words of every Turn and Whisper isn't called. Never set it in
// wrangler.jsonc or on the deployed service.

import { transcriptTarget, transcriptsQuery } from "./params";
import { tokenOk } from "./token";

const MODEL = "@cf/openai/whisper-large-v3-turbo";
// The longest Turn: 60 s from the grant (the service's limit), up to 1 s of Pre-roll
// from before it, and a second spare, at 16 kHz mono 16-bit.
const MAX_SECONDS = 62;
const MAX_BYTES = 44 + MAX_SECONDS * 16000 * 2;

/** The site, and a page served from this laptop for testing. */
function allowedOrigin(origin: string | null): string | null {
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

export async function transcribe(request: Request, env: Env, url: URL): Promise<Response> {
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors(request) });
  if (request.method !== "POST") return json({ error: "POST a WAV" }, 405, request);
  if (!(await tokenOk(url.searchParams.get("token"), env))) return json({ error: "Unauthorised" }, 401, request);

  const target = transcriptTarget(url.searchParams);
  if (target === "bad") return json({ error: "Bad channel, who or spurt" }, 400, request);
  const channel = target && env.CHANNEL.get(env.CHANNEL.idFromName(target.channel));
  const isPrivate = () => json({ error: "The Channel is Private" }, 409, request);
  if (await channel?.isPrivate()) return isPrivate();

  const length = Number(request.headers.get("Content-Length") ?? 0);
  if (length > MAX_BYTES) return json({ error: `Over ${MAX_SECONDS} s of audio` }, 413, request);
  const body = new Uint8Array(await request.arrayBuffer());
  if (body.byteLength > MAX_BYTES) return json({ error: `Over ${MAX_SECONDS} s of audio` }, 413, request);
  const tag = (at: number) => String.fromCharCode(...body.subarray(at, at + 4));
  if (body.byteLength < 44 || tag(0) !== "RIFF" || tag(8) !== "WAVE") return json({ error: "Not a WAV" }, 400, request);

  let text: string;
  try {
    text = await words(body, env);
  } catch (e) {
    console.error("transcribe failed", e);
    return json({ error: "Transcription failed" }, 502, request);
  }
  if (channel) {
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
  if (!(await tokenOk(url.searchParams.get("token"), env))) return json({ error: "Unauthorised" }, 401, request);
  const query = transcriptsQuery(url.searchParams);
  if (query === "bad") return json({ error: "Bad channel or before" }, 400, request);
  const channel = env.CHANNEL.get(env.CHANNEL.idFromName(query.channel));
  return json({ list: await channel.transcripts(query.before) }, 200, request);
}

/** The Turn's words: Whisper's, or FAKE_TRANSCRIPT's under `wrangler dev --local`. */
async function words(wav: Uint8Array, env: Env): Promise<string> {
  const fake = (env as Env & { FAKE_TRANSCRIPT?: string }).FAKE_TRANSCRIPT;
  if (fake !== undefined) return fake;
  const result = await env.AI.run(MODEL, { audio: toBase64(wav) });
  return (result.text ?? "").trim();
}

function toBase64(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
