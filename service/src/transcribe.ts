// POST /transcribe?token=<token>: one Turn as a WAV in, {"text": …} out, from
// Workers AI Whisper (#52). A separate route from the Channel's Durable Object,
// which never reads audio. Only a listening page asks, with its Transcripts switch
// on, so end-to-end sealing can come later without changing the Channel.
//
//   curl -X POST --data-binary @turn.wav -H 'Content-Type: audio/wav' \
//        'http://127.0.0.1:8787/transcribe?token=<token>'
//
// Answers: 200 {"text": …}, 401 wrong token, 400 not a WAV, 413 over 62 s of
// codec 0 audio, 405 not POST, 502 if Whisper fails. CORS lets the site call it.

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
    ? { "Access-Control-Allow-Origin": origin, "Access-Control-Allow-Methods": "POST, OPTIONS", "Access-Control-Allow-Headers": "Content-Type", Vary: "Origin" }
    : { Vary: "Origin" };
}

function json(body: object, status: number, request: Request): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", ...cors(request) } });
}

export async function transcribe(request: Request, env: Env, url: URL): Promise<Response> {
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors(request) });
  if (request.method !== "POST") return json({ error: "POST a WAV" }, 405, request);
  if (!(await tokenOk(url.searchParams.get("token"), env))) return json({ error: "Unauthorised" }, 401, request);

  const length = Number(request.headers.get("Content-Length") ?? 0);
  if (length > MAX_BYTES) return json({ error: `Over ${MAX_SECONDS} s of audio` }, 413, request);
  const body = new Uint8Array(await request.arrayBuffer());
  if (body.byteLength > MAX_BYTES) return json({ error: `Over ${MAX_SECONDS} s of audio` }, 413, request);
  const tag = (at: number) => String.fromCharCode(...body.subarray(at, at + 4));
  if (body.byteLength < 44 || tag(0) !== "RIFF" || tag(8) !== "WAVE") return json({ error: "Not a WAV" }, 400, request);

  try {
    const result = await env.AI.run(MODEL, { audio: toBase64(body) });
    return json({ text: (result.text ?? "").trim() }, 200, request);
  } catch (e) {
    console.error("transcribe failed", e);
    return json({ error: "Transcription failed" }, 502, request);
  }
}

function toBase64(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
