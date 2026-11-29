# Channel service

The Pop's Radio channel service: a Cloudflare Worker with one Durable Object per channel. It handles join, floor control and fan-out of audio frames, as set out in the [protocol spec](../docs/protocol.md) and the [service design](../docs/Walkie-Talkie%20Service%20Design.md). Building it is Stage 1b, task 6 of the [Hack Day plan](../docs/Hack%20Day%20Action%20Plan.md).

## Setup (task 5, done 29 November 2026)

You need Node 22.12 or later. Wrangler is installed here, pinned in `package.json`, rather than globally, so everyone gets the same version.

```
cd service
npm install          # wrangler 4.169.0
npx wrangler login   # opens the browser: sign in to Cloudflare and click Allow
npx wrangler whoami  # shows the account
```

- **npm 11 holds back install scripts.** It lists `esbuild` and `workerd` under "install-scripts". You don't need to approve them: both ship ready-built Linux programs, and `npx esbuild --version` and `npx workerd --version` work without them.
- **The login token is saved in `~/.config/.wrangler/`,** not in the repo. `wrangler login` asks for Wrangler's default permissions, which include billing. If that's too broad, use a scoped API token instead (`CLOUDFLARE_API_TOKEN`).
- **The free Workers plan is enough** for the service, including Durable Objects.
