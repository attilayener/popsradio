// Calls Workers AI over Cloudflare's REST API from this laptop, for the #169
// measuring scripts. Not the service: the deployed Worker uses its AI binding.
//
//   CLOUDFLARE_API_TOKEN   a token with Workers AI access. Without it, the token
//                          `npx wrangler login` saved (run `npx wrangler whoami`
//                          first to refresh it: it lasts an hour)
//   CLOUDFLARE_ACCOUNT_ID  without it, the token's first account

import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const API = "https://api.cloudflare.com/client/v4";

function token() {
  if (process.env.CLOUDFLARE_API_TOKEN) return process.env.CLOUDFLARE_API_TOKEN;
  try {
    const toml = readFileSync(join(homedir(), ".config/.wrangler/config/default.toml"), "utf8");
    const t = toml.match(/^oauth_token = "(.+)"$/m)?.[1];
    if (t) return t;
  } catch {}
  throw new Error("No Cloudflare token: set CLOUDFLARE_API_TOKEN, or run `npx wrangler login`");
}

let account = process.env.CLOUDFLARE_ACCOUNT_ID;

async function call(path, init = {}) {
  const res = await fetch(`${API}${path}`, { ...init, headers: { Authorization: `Bearer ${token()}`, "Content-Type": "application/json", ...init.headers } });
  return res;
}

async function accountId() {
  if (account) return account;
  const res = await call("/accounts");
  const body = await res.json();
  account = body.result?.[0]?.id;
  if (!account) throw new Error(`No Cloudflare account (${res.status}): run \`npx wrangler whoami\` to refresh the login`);
  return account;
}

/** Runs a model. JSON answers come back as their `result`; anything else as bytes. */
export async function run(model, input) {
  const res = await call(`/accounts/${await accountId()}/ai/run/${model}`, { method: "POST", body: JSON.stringify(input) });
  if (!res.ok) throw new Error(`${model}: ${res.status} ${(await res.text()).slice(0, 300)}`);
  if ((res.headers.get("Content-Type") ?? "").includes("application/json")) return (await res.json()).result;
  return new Uint8Array(await res.arrayBuffer());
}

export function toBase64(bytes) {
  return Buffer.from(bytes).toString("base64");
}
