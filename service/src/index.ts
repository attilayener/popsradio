// Pop's Radio channel service, protocol v0.1 (docs/protocol.md).
// The Worker checks the request and hands the WebSocket to the channel's
// Durable Object, one per channel.

export { Channel } from "./channel";

const CHANNEL_RE = /^[a-z0-9-]{1,32}$/;
const PATH_RE = /^\/channel\/([^/]+)\/ws$/;

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/") {
      return new Response("Pop's Radio channel service, protocol v0.1\n");
    }
    const m = PATH_RE.exec(url.pathname);
    if (!m) return new Response("Not found\n", { status: 404 });

    if (!env.TEST_TOKEN || !(await sameText(url.searchParams.get("token") ?? "", env.TEST_TOKEN))) {
      return new Response("Unauthorised\n", { status: 401 });
    }
    const channel = m[1];
    const name = url.searchParams.get("name") ?? "";
    if (!CHANNEL_RE.test(channel) || !validName(name)) {
      return new Response("Bad channel or name\n", { status: 400 });
    }
    if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
      return new Response("Expected a WebSocket\n", { status: 426 });
    }

    const stub = env.CHANNEL.get(env.CHANNEL.idFromName(channel));
    return stub.fetch(request);
  },
} satisfies ExportedHandler<Env>;

/** 1 to 32 characters, none of them control characters. */
function validName(name: string): boolean {
  const chars = [...name];
  return chars.length >= 1 && chars.length <= 32 && !/[\u0000-\u001f\u007f]/.test(name);
}

/** Constant-time comparison, so the token can't be guessed from timing. */
async function sameText(a: string, b: string): Promise<boolean> {
  const enc = new TextEncoder();
  const [ha, hb] = await Promise.all([
    crypto.subtle.digest("SHA-256", enc.encode(a)),
    crypto.subtle.digest("SHA-256", enc.encode(b)),
  ]);
  return crypto.subtle.timingSafeEqual(ha, hb);
}
