// The APNs sender (#312, protocol "When the Service Pushes"): one Push to Talk push to one
// device, as an HTTP request to Apple's Push Notification service, with token-based auth.
//
// The ApnsSender interface is the seam: tests hand the Worker a fake APNs as the APNS
// binding (test/push.test.mjs), and test this sender against a stand-in for fetch
// (test/apns.test.mjs). Swapping how a push reaches Apple changes only this file.
//
// Auth is an ES256 JWT signed with the .p8 key Apple gives (the APNS_KEY_P8, APNS_KEY_ID
// and APPLE_TEAM_ID secrets). Apple asks that one be reused, refreshed no more often than
// every 20 minutes and no less often than every hour, so it is kept for 50 minutes in the
// isolate, and made again at once if APNs refuses it. The key and the JWT are never logged,
// and nor is a device token.
//
// HTTP/2: APNs speaks HTTP/2 only. Under `wrangler dev`, local workerd's fetch speaks
// HTTP/1.1, and APNs' answer fails with "invalid HTTP version parsed" (#312's first step).
// Whether Cloudflare's edge reaches it over HTTP/2 is checked once deployed; if it can't,
// the fallback is a small HTTP/2 relay elsewhere that takes this same request, and only
// the URL below changes (README, "Waking a Radio").

/** The app's bundle id with `.voip-ptt` added: the service's setting, not the Radio's. APNS_TOPIC overrides it. */
export const TOPIC = "nz.chrisbarlow.popsradio.voip-ptt";

const HOSTS = { production: "https://api.push.apple.com", sandbox: "https://api.sandbox.push.apple.com" };

/** How long a JWT is reused: under Apple's hour, over its 20 minutes. */
const JWT_MS = 50 * 60 * 1000;

/** The APNs environment an app was signed for: a TestFlight or App Store build is `production`. */
export type ApnsEnv = "production" | "sandbox";

/** One push: the device's token, its APNs environment, and the payload. */
export interface Push {
  token: string;
  env: ApnsEnv;
  payload: { ref: string };
}

/** What APNs answered: its status (0 if it couldn't be reached) and, for a refusal, its reason. */
export interface ApnsAnswer {
  status: number;
  reason?: string;
}

/** Sends one push. Never throws: a push that couldn't go comes back as status 0. */
export interface ApnsSender {
  send(push: Push): Promise<ApnsAnswer>;
}

/** The secrets and setting the sender needs. */
export interface ApnsConfig {
  APNS_KEY_P8: string;
  APNS_KEY_ID: string;
  APPLE_TEAM_ID: string;
  APNS_TOPIC?: string;
}

type Fetch = (url: string, init: RequestInit) => Promise<Response>;

/** JWTs in use in this isolate, by the key they're signed with. */
const jwts = new Map<string, { jwt: string; at: number }>();

/** A sender that sends with `fetchFn` (the runtime's fetch by default), timed by `now`. */
export function apnsSender(config: ApnsConfig, fetchFn: Fetch = (u, i) => fetch(u, i), now: () => number = Date.now): ApnsSender {
  const id = `${config.APPLE_TEAM_ID}\n${config.APNS_KEY_ID}\n${config.APNS_KEY_P8}`;
  const topic = config.APNS_TOPIC || TOPIC;

  async function jwt(): Promise<string> {
    const kept = jwts.get(id);
    if (kept && now() - kept.at < JWT_MS) return kept.jwt;
    const at = now();
    const made = await signJwt(config, at);
    jwts.set(id, { jwt: made, at });
    return made;
  }

  return {
    async send(push) {
      try {
        const r = await fetchFn(`${HOSTS[push.env]}/3/device/${push.token}`, {
          method: "POST",
          headers: {
            authorization: `bearer ${await jwt()}`,
            "apns-push-type": "pushtotalk",
            "apns-topic": topic,
            "apns-priority": "10",
            "apns-expiration": "0",
            "content-type": "application/json",
          },
          body: JSON.stringify(push.payload),
        });
        if (r.status === 200) return { status: 200 };
        const reason = await reasonOf(r);
        if (r.status === 403 && /ProviderToken/.test(reason ?? "")) jwts.delete(id); // expired or refused: a new one next time
        return reason === undefined ? { status: r.status } : { status: r.status, reason };
      } catch (e) {
        // A runtime may put the URL, and so the device token, in the message: never logged.
        const reason = (e instanceof Error ? e.message : String(e)).split(push.token).join("<token>");
        console.error(`push: APNs unreachable (${push.env}): ${reason}`);
        return { status: 0, reason };
      }
    },
  };
}

/** APNs' JSON reason, if its answer has one. */
async function reasonOf(r: Response): Promise<string | undefined> {
  try {
    const got = (await r.json()) as { reason?: unknown };
    return typeof got?.reason === "string" ? got.reason : undefined;
  } catch {
    return undefined;
  }
}

const b64url = (bytes: Uint8Array): string => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const part = (o: object): string => b64url(new TextEncoder().encode(JSON.stringify(o)));

/** The provider token: {alg ES256, kid} and {iss team, iat}, signed with the .p8 key. */
async function signJwt(config: ApnsConfig, at: number): Promise<string> {
  const der = Uint8Array.from(atob(config.APNS_KEY_P8.replace(/-----[^-]+-----/g, "").replace(/\s+/g, "")), (c) => c.charCodeAt(0));
  const key = await crypto.subtle.importKey("pkcs8", der, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  const head = `${part({ alg: "ES256", kid: config.APNS_KEY_ID })}.${part({ iss: config.APPLE_TEAM_ID, iat: Math.floor(at / 1000) })}`;
  // WebCrypto's ECDSA signature is r and s side by side, as JWS's ES256 wants.
  const sig = new Uint8Array(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, new TextEncoder().encode(head)));
  return `${head}.${b64url(sig)}`;
}

/**
 * The service's sender: the APNS stand-in if there is one (tests), otherwise one that sends
 * with the APNs secrets; null while any of them is unset, and pushes are skipped.
 */
export function senderOf(env: Env): ApnsSender | null {
  const e = env as Env & Partial<ApnsConfig> & { APNS?: ApnsSender };
  if (e.APNS) return e.APNS;
  if (!e.APNS_KEY_P8 || !e.APNS_KEY_ID || !e.APPLE_TEAM_ID) return null;
  return apnsSender({ APNS_KEY_P8: e.APNS_KEY_P8, APNS_KEY_ID: e.APNS_KEY_ID, APPLE_TEAM_ID: e.APPLE_TEAM_ID, APNS_TOPIC: e.APNS_TOPIC });
}
