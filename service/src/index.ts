// Pop's Radio channel service, protocol v0.1 (docs/protocol.md).
// The Worker checks the request and hands the WebSocket to the channel's
// Durable Object, one per channel.

import { tokenOk } from "./token";
import { transcribe } from "./transcribe";

export { Channel } from "./channel";

const CHANNEL_RE = /^[a-z0-9-]{1,32}$/;
const PATH_RE = /^\/channel\/([^/]+)\/ws$/;

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/") {
      return new Response("Pop's Radio channel service, protocol v0.1\n");
    }
    if (url.pathname === "/transcribe") return transcribe(request, env, url);
    const m = PATH_RE.exec(url.pathname);
    if (!m) return new Response("Not found\n", { status: 404 });

    if (!(await tokenOk(url.searchParams.get("token"), env))) {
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
