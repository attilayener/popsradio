// Pop's Radio channel service, protocol v0.1 (docs/protocol.md).
// The Worker checks the request and hands the WebSocket to the channel's
// Durable Object, one per channel.

import { admin, portalApi } from "./admin";
import { joinByReference } from "./by-reference";
import { radioChannels } from "./channel-list";
import { radioPush } from "./push";
import { CHANNEL_RE, validName } from "./params";
import { agree, NO_VERSION } from "./subprotocol";
import { identify } from "./identity";
import { accountOf, registerOf } from "./which-account";
import { transcribe, transcripts } from "./transcribe";
import { radioPair } from "./radio";
import { radioSignIn, radioSignOut } from "./sign-in";
import { betaPublic, stewardApi } from "./beta";
import { addPaused } from "./quota";
import { closedJoin } from "./closed";

export { Channel } from "./channel";
export { Account } from "./account";
export { Directory } from "./directory";

/** One of the service's routes: its path, the methods it answers, and what answers it. */
export interface Route {
  /**
   * The path, with `:ref` for a Channel's or a Radio's reference, `:radio` for a Radio's after a Channel's, `:reference` for one as a
   * Radio sends it (any segment: the route answers 400 for one that breaks RFC 0004's rule),
   * `:channel` for a Channel's name, `:application` for a beta Application's id, `:who` for a Person's URL-encoded email,
   * `:code` for a Pairing code as typed, and `:account` for an Account's id.
   */
  path: string;
  methods: string[];
  handle: (request: Request, env: Env, url: URL) => Promise<Response> | Response;
}

/**
 * Every route the service has (#335). The Worker answers a path only if it is here, and
 * test/isolation.test.mjs has an isolation case (one Account's credentials against another's things) for each method of each route: a
 * route added here without one fails the build, and one added anywhere else isn't
 * reachable. A method not listed is still handed to the route, which refuses it (404 or
 * 405); the isolation suite checks that each one does.
 *
 * The Portal's rows (/portal/api/…) say only which paths reach portalApi. Who may use
 * each is its role rule, in admin.ts's own ROUTES (#337); the isolation suite checks
 * that the two tables list the same Portal routes. The Steward's rows (/portal/api/beta/…
 * and /admin/beta/…) reach stewardApi instead, whose own table is beta.ts's STEWARD_ROUTES.
 */
export const ROUTES: Route[] = [
  { path: "/", methods: ["GET", "HEAD"], handle: home },
  { path: "/channel/:channel/ws", methods: ["GET"], handle: join },
  { path: "/transcribe", methods: ["POST", "OPTIONS"], handle: transcribe },
  { path: "/transcripts", methods: ["GET", "OPTIONS"], handle: transcripts },
  { path: "/radio/pair", methods: ["POST", "OPTIONS"], handle: radioPair },
  // A Person signs in on a Radio, and the Radio signs out (#321, docs/protocol.md "Signing In"). GET sends a browser back to talk.html.
  { path: "/radio/sign-in", methods: ["GET", "HEAD", "POST"], handle: radioSignIn },
  { path: "/radio/sign-out", methods: ["POST", "OPTIONS"], handle: radioSignOut },
  { path: "/radio/channels", methods: ["GET", "OPTIONS"], handle: radioChannels },
  // A paired Radio's Push token, for waking it when a Turn starts (#312, RFC 0005).
  { path: "/radio/push", methods: ["POST", "OPTIONS"], handle: radioPush },
  { path: "/ref/:reference/ws", methods: ["GET"], handle: joinByReference },
  { path: "/admin/channels", methods: ["GET", "POST"], handle: admin },
  { path: "/admin/channels/order", methods: ["PUT"], handle: admin },
  { path: "/admin/channels/:ref", methods: ["PATCH", "DELETE"], handle: admin },
  { path: "/admin/channels/:ref/region", methods: ["PUT"], handle: admin }, // #415
  { path: "/admin/channels/:ref/members", methods: ["GET"], handle: admin },
  { path: "/admin/channels/:ref/members/:radio", methods: ["PUT", "DELETE"], handle: admin },
  { path: "/admin/changes", methods: ["GET"], handle: admin },
  { path: "/admin/radios", methods: ["GET", "POST"], handle: admin },
  { path: "/admin/radios/code/:code", methods: ["GET"], handle: admin },
  { path: "/admin/radios/:ref", methods: ["PATCH", "DELETE"], handle: admin },
  { path: "/admin/radios/forget-waiting", methods: ["POST"], handle: admin },
  { path: "/admin/account/deletion", methods: ["POST", "DELETE"], handle: admin }, // #345
  { path: "/portal/api/channels", methods: ["GET", "POST"], handle: portalApi },
  { path: "/portal/api/channels/order", methods: ["PUT"], handle: portalApi },
  { path: "/portal/api/channels/:ref", methods: ["PATCH", "DELETE"], handle: portalApi },
  { path: "/portal/api/channels/:ref/region", methods: ["PUT"], handle: portalApi }, // moving a Channel to another region (#415)
  { path: "/portal/api/channels/:ref/members", methods: ["GET"], handle: portalApi },
  { path: "/portal/api/channels/:ref/members/:radio", methods: ["PUT", "DELETE"], handle: portalApi },
  { path: "/portal/api/changes", methods: ["GET"], handle: portalApi },
  { path: "/portal/api/accounts", methods: ["GET"], handle: portalApi },
  { path: "/portal/api/people", methods: ["GET", "POST"], handle: portalApi },
  { path: "/portal/api/people/:who", methods: ["PATCH", "DELETE"], handle: portalApi },
  { path: "/portal/api/people/:who/channels", methods: ["PUT"], handle: portalApi },
  { path: "/portal/api/me", methods: ["GET"], handle: portalApi },
  { path: "/portal/api/me/radios/:ref", methods: ["DELETE"], handle: portalApi },
  { path: "/portal/api/radios", methods: ["GET", "POST"], handle: portalApi },
  { path: "/portal/api/radios/code/:code", methods: ["GET"], handle: portalApi },
  { path: "/portal/api/radios/:ref", methods: ["PATCH", "DELETE"], handle: portalApi },
  { path: "/portal/api/radios/forget-waiting", methods: ["POST"], handle: portalApi },
  { path: "/portal/api/radios/:ref/person", methods: ["PUT", "DELETE"], handle: portalApi },
  { path: "/portal/api/invites", methods: ["GET", "POST"], handle: portalApi },
  { path: "/portal/api/invites/accept", methods: ["POST"], handle: portalApi },
  { path: "/portal/api/invites/open", methods: ["POST"], handle: portalApi },
  { path: "/portal/api/invites/:invite", methods: ["DELETE"], handle: portalApi },
  // Whether an Account's people can sign in yet, and an Owner's "Try again" (#491).
  { path: "/portal/api/sign-in", methods: ["GET"], handle: portalApi },
  { path: "/portal/api/sign-in/retry", methods: ["POST"], handle: portalApi },
  { path: "/portal/api/quota", methods: ["GET"], handle: portalApi },
  // An Owner deletes the Account, or cancels that (#345).
  { path: "/portal/api/account/deletion", methods: ["POST", "DELETE"], handle: portalApi },
  // The Account's region (#344): where its new Channels are made.
  { path: "/portal/api/region", methods: ["GET", "PUT"], handle: portalApi },
  // The beta (#331): applying from the site, and the Steward area, which names no Account.
  { path: "/beta/turnstile", methods: ["GET", "OPTIONS"], handle: betaPublic },
  { path: "/beta/apply", methods: ["POST", "OPTIONS"], handle: betaPublic },
  { path: "/beta/withdraw", methods: ["POST", "OPTIONS"], handle: betaPublic },
  ...["/portal/api/beta", "/admin/beta"].flatMap((base) => [
    { path: `${base}/applications`, methods: ["GET"], handle: stewardApi },
    { path: `${base}/applications/:application`, methods: ["GET", "PATCH"], handle: stewardApi },
    { path: `${base}/applications/:application/notes`, methods: ["POST"], handle: stewardApi },
    { path: `${base}/applications/:application/invite`, methods: ["POST", "DELETE"], handle: stewardApi },
    { path: `${base}/applications/:application/invite/resend`, methods: ["POST"], handle: stewardApi },
    { path: `${base}/record`, methods: ["GET"], handle: stewardApi },
    // A Steward sets an Account's daily quota of transcribed minutes (#342).
    { path: `${base}/accounts/:account/quota`, methods: ["PUT"], handle: stewardApi },
    // The Accounts view (#343): usage counts, and suspending and restoring an Account.
    { path: `${base}/accounts`, methods: ["GET"], handle: stewardApi },
    { path: `${base}/accounts/:account/suspend`, methods: ["POST"], handle: stewardApi },
    { path: `${base}/accounts/:account/restore`, methods: ["POST"], handle: stewardApi },
    // The Access group's sync (#490): its status, for the Portal (#491).
    { path: `${base}/access`, methods: ["GET"], handle: stewardApi },
  ]),
];

/** What each `:part` of a route's path matches. */
const PART: Record<string, string> = { ":ref": "[0-9a-f]{32}", ":radio": "[0-9a-f]{32}", ":invite": "[0-9a-f]{32}", ":application": "[0-9a-f]{32}", ":reference": "[^/]+", ":channel": "[^/]+", ":who": "[^/]+", ":code": "[^/]{1,32}", ":account": "[^/]+" };
/** Each route, with the pattern its path matches. */
const MATCHES = ROUTES.map((r) => ({ route: r, re: new RegExp(`^${r.path.split("/").map((p) => PART[p] ?? p).join("/")}$`) }));

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const route = MATCHES.find((m) => m.re.test(url.pathname))?.route;
    if (!route) return new Response("Not found\n", { status: 404 });
    return route.handle(request, env, url);
  },
} satisfies ExportedHandler<Env>;

function home(request: Request): Response {
  if (request.method !== "GET" && request.method !== "HEAD") return new Response("Only GET\n", { status: 405 });
  return new Response("Pop's Radio channel service, protocol v0.1\n");
}

/**
 * GET /channel/<channel>/ws: a Radio joins the Channel by name, and its socket goes to the
 * Channel's object. For unpaired Radios and talk.html during the move to references (RFC 0004).
 */
async function join(request: Request, env: Env, url: URL): Promise<Response> {
  if (request.method !== "GET") return new Response("Only GET\n", { status: 405 });
  const who = await identify(request, env);
  if (who.kind !== "radio") return new Response("Unauthorised\n", { status: 401 });
  const channel = url.pathname.split("/")[2]; // the route is /channel/:channel/ws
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
  const reg = registerOf(env, account);
  const found = await reg.resolve(channel);
  if (found === "closed") return closedJoin(); // the Account is closed (#447), whatever the name
  if (found === "unknown") return new Response("No such Channel\n", { status: 400 });
  if (found === "archived") return new Response("The Channel is archived\n", { status: 400 });

  // RFC 0004: who still joins by name, until every Radio joins by reference.
  console.log(`joined by name: name=${JSON.stringify(name)} channel=${channel}`);
  // Only the name goes on to the Channel's object, so a join by name can't pass as a Radio;
  // and, while the Account's Transcripts are paused, when they resume (RFC 0007).
  const inner = new URL("https://channel/ws");
  inner.searchParams.set("name", name);
  // Where the Channel is, so a Turn on it can wake its Radios (#312).
  inner.searchParams.set("account", account);
  inner.searchParams.set("ref", found.ref);
  await addPaused(inner, reg, env);
  const stub = env.CHANNEL.get(env.CHANNEL.idFromName(found.object));
  return stub.fetch(new Request(inner, request));
}
