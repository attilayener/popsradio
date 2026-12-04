// Pop's Radio channel service, protocol v0.1 (docs/protocol.md).
// The Worker checks the request and hands the WebSocket to the channel's
// Durable Object, one per channel.

import { admin, portalApi } from "./admin";
import { CHANNEL_RE, validName } from "./params";
import { agree, NO_VERSION } from "./subprotocol";
import { identify } from "./identity";
import { accountOf, registerOf } from "./which-account";
import { transcribe, transcripts } from "./transcribe";

export { Channel } from "./channel";
export { Account } from "./account";
export { Directory } from "./directory";

const PATH_RE = /^\/channel\/([^/]+)\/ws$/;

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/") return new Response("Pop's Radio channel service, protocol v0.1\n");
    if (url.pathname === "/transcribe") return transcribe(request, env, url);
    if (url.pathname === "/transcripts") return transcripts(request, env, url);
    if (url.pathname === "/admin/channels" || url.pathname.startsWith("/admin/channels/") || url.pathname === "/admin/changes") return admin(request, env, url);
    if (url.pathname === "/portal/api/channels" || url.pathname.startsWith("/portal/api/channels/") || url.pathname === "/portal/api/changes") {
      return portalApi(request, env, url);
    }
    const m = PATH_RE.exec(url.pathname);
    if (!m) return new Response("Not found\n", { status: 404 });

    const who = await identify(request, env);
    if (who.kind !== "radio") return new Response("Unauthorised\n", { status: 401 });
    const channel = m[1];
    const name = url.searchParams.get("name") ?? "";
    if (!CHANNEL_RE.test(channel) || !validName(name)) return new Response("Bad channel or name\n", { status: 400 });
    if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") return new Response("Expected a WebSocket\n", { status: 426 });
    // RFC 0001: refuse an offer of no Overline version we speak before the upgrade.
    const agreed = agree(request.headers.get("Sec-WebSocket-Protocol"));
    if (!agreed) return new Response(`${NO_VERSION}\n`, { status: 400 });
    // Accepted as overline.v1 until every Radio offers it; the log says who doesn't yet.
    if (!agreed.protocol) console.log(`no subprotocol: name=${JSON.stringify(name)} channel=${channel}`);

    // The name, resolved within the Radio's own Account (#203, #334). 400 is the spec's
    // answer for a bad channel; a Radio in no Account is 404.
    const account = await accountOf(who, env);
    if (account === null) return new Response("No such Account\n", { status: 404 });
    const found = await registerOf(env, account).resolve(channel);
    if (found === "unknown") return new Response("No such Channel\n", { status: 400 });
    if (found === "archived") return new Response("The Channel is archived\n", { status: 400 });

    const stub = env.CHANNEL.get(env.CHANNEL.idFromName(found.object));
    return stub.fetch(request);
  },
} satisfies ExportedHandler<Env>;
