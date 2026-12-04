// Pop's Radio channel service, protocol v0.1 (docs/protocol.md).
// The Worker checks the request and hands the WebSocket to the channel's
// Durable Object, one per channel.

import { admin, portalApi } from "./admin";
import { BY_REFERENCE, joinByReference } from "./by-reference";
import { changed, radioChannels } from "./channel-list";
import { standInAdmin } from "./paired";
import { account, CHANNEL_RE, validName } from "./params";
import { agree, NO_VERSION } from "./subprotocol";
import { tokenOk } from "./token";
import { transcribe, transcripts } from "./transcribe";

export { Channel } from "./channel";
export { Account } from "./account";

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
    // A paired Radio's Channel list, and joining by reference (#207, RFC 0004).
    if (url.pathname === "/radio/channels") return radioChannels(request, env, url);
    if (BY_REFERENCE.test(url.pathname)) return joinByReference(request, env, url);
    // TEMPORARY(#206): a stand-in paired Radio, for local checks only (src/paired.ts).
    if (url.pathname.startsWith("/admin/radios/")) return standInAdmin(request, env, url, changed);

    // The name URL, for unpaired Radios and talk.html during the move (RFC 0004).
    const m = PATH_RE.exec(url.pathname);
    if (!m) return new Response("Not found\n", { status: 404 });

    if (!(await tokenOk(url.searchParams.get("token"), env))) return new Response("Unauthorised\n", { status: 401 });
    const channel = m[1];
    const name = url.searchParams.get("name") ?? "";
    if (!CHANNEL_RE.test(channel) || !validName(name)) return new Response("Bad channel or name\n", { status: 400 });
    if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") return new Response("Expected a WebSocket\n", { status: 426 });
    // RFC 0001: refuse an offer of no Overline version we speak before the upgrade.
    const agreed = agree(request.headers.get("Sec-WebSocket-Protocol"));
    if (!agreed) return new Response(`${NO_VERSION}\n`, { status: 400 });
    // Accepted as overline.v1 until every Radio offers it; the log says who doesn't yet.
    if (!agreed.protocol) console.log(`no subprotocol: name=${JSON.stringify(name)} channel=${channel}`);

    // The name, resolved within the Account (#203). 400 is the spec's answer for a bad channel.
    const found = await account(env).resolve(channel);
    if (found === "unknown") return new Response("No such Channel\n", { status: 400 });
    if (found === "archived") return new Response("The Channel is archived\n", { status: 400 });

    // RFC 0004: who still joins by name, until every Radio joins by reference.
    console.log(`joined by name: name=${JSON.stringify(name)} channel=${channel}`);
    // Only the name goes on to the Channel's object, so a join by name can't pass as a Radio.
    const inner = new URL("https://channel/ws");
    inner.searchParams.set("name", name);
    const stub = env.CHANNEL.get(env.CHANNEL.idFromName(found.object));
    return stub.fetch(new Request(inner, request));
  },
} satisfies ExportedHandler<Env>;
