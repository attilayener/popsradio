# Cloudflare limits, costs and regions for a worldwide beta — as of 5 December 2026

Two questions. How far does Pop's Radio go on Cloudflare's free tiers, and what does it cost after that? And where do the Worker and each Channel's Durable Object run, and can an Admin choose?

Researcher caveats that apply to the whole file:
- Prices and limits come from Cloudflare's own docs and pricing pages, read on 5 December 2026. Each page's last-updated date is given where the page had one. Cloudflare changes these often: check them again before a launch.
- The usage model in section 3 is mine. Every figure marked "assumed" is a guess Chris can change. The arithmetic is shown so a changed assumption is easy to carry through.
- Some billing questions the docs don't answer. They are marked "not documented" and listed in the open questions.
- Latency figures between continents are general knowledge, not measured or sourced here. They are marked "(inference)".

## 1. How Pop's Radio uses Cloudflare today

Read from `service/wrangler.jsonc` and `service/src/` on `main` at 7c28c4e.

| Part | What it does | Metered by |
|---|---|---|
| Worker `popsradio-channel` | Answers `pops-api.chrisbarlow.nz` and `popsradio.chrisbarlow.nz/portal/api/*`. Checks the token, then hands the WebSocket to the Channel's object | Worker requests, CPU ms |
| `Channel` Durable Object, one per Channel (SQLite-backed) | Holds every Radio's WebSocket with the Hibernation API (`ctx.acceptWebSocket`). Answers `{"t":"ping"}` with `{"t":"pong"}` by `setWebSocketAutoResponse`, without waking. Runs the Floor, relays each Frame to every other Member, keeps Transcripts. An alarm drops Members not heard from for 75 s (`STALE_MS`) and ends a Turn at 60 s | DO requests, duration (GB-s), rows read and written, storage |
| `Account` Durable Object, one in all (`idFromName("account")`) | The register of Channels. Every join, `/transcribe` and `/transcripts` call asks it to resolve the Channel's name first | DO requests, rows |
| Workers AI, `@cf/openai/whisper-large-v3-turbo` (`service/src/words.ts`) | One call per Turn from `/transcribe` (two when the voice filter empties a loud Turn). Quiet Turns are skipped before the call | Neurons |
| Cloudflare Access (Zero Trust free plan) | Signs Admins in to the Portal | Seats |
| GitHub Pages behind the Cloudflare proxy | The site | Not metered by Cloudflare |

Two details matter for cost:
- **During a Turn the Channel can't hibernate.** `armSilence()` sets a 1.5 s `setTimeout` on each Frame, and the docs say a pending `setTimeout` prevents hibernation. So the object is billed wall-clock for the whole Turn plus 1.5 s.
- **The stale-Member alarm keeps waking the Channel.** The auto-response doesn't wake the object, so `schedule()` sets an alarm for the earliest "last heard + 75 s". With Radios pinging every 30 s, that alarm fires every 45 to 75 s for as long as anyone is connected, all day. Each firing is one DO request, one wake, and one `setAlarm` (a row written).

## 2. The prices and limits

### Takeaway
The free plan is daily and hard: past a limit, calls fail until 00:00 UTC. Workers Paid is $5 a month and turns every limit into a per-use charge. For Pop's Radio the costs that matter are Durable Object requests, Durable Object duration, rows written and Whisper's neurons. Worker requests and CPU barely register.

### Cited Findings

**Workers** ([Workers pricing](https://developers.cloudflare.com/workers/platform/pricing/), updated 2026-12-03; [Workers limits](https://developers.cloudflare.com/workers/platform/limits/), updated 2026-11-25)

| | Free | Paid ($5/month minimum per account) |
|---|---|---|
| Requests | 100,000 a day | 10 million a month, then $0.30 per million |
| CPU time | 10 ms per invocation | 30 million CPU ms a month, then $0.02 per million ms. Up to 5 min per invocation (default 30 s) |
| Memory | 128 MB per isolate | 128 MB per isolate |
| Subrequests per invocation | 50 | 10,000 |
| Over the free limit | Error 1027 until midnight UTC (or the Worker is bypassed, if the route fails open) | Billed |

- "For Workers, only the initial WebSocket upgrade request is billed": messages on a socket the Worker handed to a Durable Object are not Worker requests ([Workers pricing](https://developers.cloudflare.com/workers/platform/pricing/)).

**Durable Objects** ([DO pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/), updated 2026-11-13; [DO limits](https://developers.cloudflare.com/durable-objects/platform/limits/), updated 2026-11-13)

| | Free | Paid |
|---|---|---|
| Requests (HTTP, RPC sessions, WebSocket messages, alarms) | 100,000 a day | 1 million a month, then $0.15 per million |
| Duration | 13,000 GB-s a day | 400,000 GB-s a month, then $12.50 per million GB-s |
| SQLite rows read | 5 million a day | 25 billion a month, then $0.001 per million |
| SQLite rows written | 100,000 a day | 50 million a month, then $1.00 per million |
| SQLite stored data | 5 GB in all | 5 GB-month, then $0.20 per GB-month |
| Storage per object | 1 GB per the FAQ; the limits table says 10 GB (the docs conflict) | 10 GB |
| Classes per account | 100 | 500 |
| Requests per second per object | Soft limit of 1,000 | Soft limit of 1,000 |

- WebSocket messages: "a 20:1 ratio is applied to incoming WebSocket messages" for request billing, so 100 incoming messages bill as 5 requests. "There is no charge for outgoing WebSocket messages, nor for incoming WebSocket protocol pings" ([DO pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/)).
- Auto-responses "handled by `state.setWebSocketAutoResponse()` will not incur additional wall-clock time", so they add no duration. **Whether they count as requests is not documented.** Our `{"t":"ping"}` is a text message, not a WebSocket protocol ping, so the protocol-ping exemption doesn't obviously cover it ([DO pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/)).
- Duration is "billed in wall-clock time as long as the Object is active and not eligible for hibernation". It bills 128 MB per object whatever the object really uses. "Idle objects that qualify for hibernation are not billed for duration, even before the runtime hibernates them" ([DO pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/)).
- "Events such as alarms, incoming requests, and scheduled callbacks prevent hibernation. This includes `setTimeout` and `setInterval` usage" ([DO WebSockets best practices](https://developers.cloudflare.com/durable-objects/best-practices/websockets/), updated 2026-11-18).
- On SQLite-backed objects each `setAlarm()` is billed as one row written, and deletes count as rows written (search extract of [DO pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/)).
- On the free plan, past any one limit "further operations of that type will fail with an error", reset at 00:00 UTC ([Workers AI pricing](https://developers.cloudflare.com/workers-ai/platform/pricing/); the same rule is stated for Durable Objects (search extract of the DO pricing page)).
- Cloudflare's own worked example of hibernating WebSockets (100 objects, 100 connections each, one message a minute) comes to $20.65 a month, mostly duration ([DO pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/)).

**Workers AI** ([Workers AI pricing](https://developers.cloudflare.com/workers-ai/platform/pricing/), updated 2026-11-18)

- 10,000 neurons a day at no charge, on both plans. Paid: $0.011 per 1,000 neurons. Free: "N/A - Upgrade to Workers Paid"; over the limit, calls fail until 00:00 UTC.
- `@cf/openai/whisper-large-v3-turbo` (the model in `words.ts`): $0.0005 per audio minute, 46.63 neurons per audio minute. (`@cf/openai/whisper`: $0.0005 per minute, 41.14 neurons.)

**Cloudflare Access (Zero Trust)**

- Free plan: 50 users. Pay-as-you-go: $7 per user per month ([Cloudflare One plans](https://www.cloudflare.com/plans/sase-zero-trust.md)).
- "A user consumes a seat when they perform an authentication event", and holds it "until you remove the user from your account". Revoking a user doesn't free the seat. When seats run out, "additional users who attempt to log in are blocked". Seat expiry can be set to remove users after one month to one year without use. Service tokens don't take seats ([Seat management](https://developers.cloudflare.com/cloudflare-one/team-and-resources/users/seat-management/), updated 2026-05-01). The page names no exception for one-time PIN, so a one-time PIN sign-in is an authentication event and takes a seat.

### Inferences
- **The per-Channel throughput limit is far off.** A Turn sends 50 Frames a second into one object, and it sends at most 50 × 9 = 450 a second out (`MAX_MEMBERS` is 10). The soft limit is 1,000 requests a second per object, and outgoing messages aren't requests. Memory per object is not a concern for a relay of 648-byte Frames.
- **The one `Account` object is the shared choke point.** Every join and every Transcript in every family goes through it. At 10,000 families (section 3) that is about 8 calls a second on average, under the soft limit, but every call crosses the world to wherever that one object lives. Gate #289 already asks for one Account object per Account, which fixes both.
- **Access seats cap Admins, not Members.** Radios use the token, not Access. At 50 Admins the free plan is full, and the 51st Admin can't sign in. A worldwide beta where each family has its own Admin passes 50 families' Admins quickly. Then it's $7 per Admin per month, or Admin sign-in moves off Access to something the service runs itself.
- **The free plan's 10 ms CPU limit is a risk for `/transcribe`.** It measures the level of up to 62 s of 16-bit audio and base64-encodes it for Whisper in one invocation. I did not measure its CPU time. On Workers Paid the limit is 30 s by default, so the question goes away.

## 3. The model: one family's day

### Assumptions (change any of these)

| Symbol | Assumed value | Why |
|---|---|---|
| R | 5 Radios in one Channel | A family |
| — | Connected 24 hours a day | Radios stay on |
| P | A `{"t":"ping"}` every 30 s per Radio | Protocol, "Keeping the Connection Alive" |
| N | 50 Turns a day | A chatty family: about 8 minutes of talk |
| T | 10 s per Turn | |
| F | 50 Frames a second during a Turn, so 500 Frames, plus a `floor` and an `end` message: 502 incoming messages | Protocol, codecs 0 and 1 |
| A | The stale-Member alarm fires every 50 s | Earliest of 5 Radios' "last heard + 75 s"; the oldest of 5 pings is about 25 s old on average |
| J | 20 joins a day (each Radio reconnects 4 times) | Wi-Fi drops, restarts |
| S | 10 `/transcripts` reads a day | Scrolling back |
| W | 1 Whisper call per Turn, on all 10 s | The skip for quiet Turns and the occasional second ask roughly cancel |
| d | 0.05 s of billed wall-clock per wake (alarm or RPC call) | Includes waking, `blockConcurrencyWhile` and storage reads. Not measured |
| — | A Turn is billed for T + 1.5 s = 11.5 s | The silence `setTimeout` stops hibernation |
| — | Auto-response pings count as incoming messages at 20:1 | Not documented; the conservative choice |
| — | A month is 30 days | |

### Per family, per day

**Durable Object requests**

| Source | Arithmetic | Requests |
|---|---|---|
| Stale-Member alarms | 86,400 s ÷ 50 s | 1,728 |
| Pings (if counted) | 5 × 2,880 pings ÷ 20 | 720 |
| Turns | 50 × 502 messages ÷ 20 | 1,255 |
| `/transcribe` | 50 × 3 calls (Account `resolve`, Channel `isPrivate`, Channel `transcript`) | 150 |
| Joins | 20 × 2 (Account `resolve`, Channel `fetch`) | 40 |
| `/transcripts` | 10 × 2 | 20 |
| **Total** | | **3,913** |

Idle, with nobody talking, a family still costs 1,728 + 720 + 40 + 20 = 2,508 requests a day.

**Durable Object duration**

| Source | Arithmetic | Seconds |
|---|---|---|
| Alarm wakes | 1,728 × 0.05 s | 86.4 |
| Turns | 50 × 11.5 s | 575 |
| Other calls | (150 + 40 + 20) × 0.05 s | 10.5 |
| **Total** | 671.9 s × 0.125 GB | **84 GB-s** |

**Rows written:** 1,728 `setAlarm` from the alarm, plus 5 per Turn (Floor saved, Floor deleted, Transcript saved, two `setAlarm`) × 50 = 250, plus 20 `setAlarm` on joins. **About 2,000 a day.** Rows read are a few hundred a day: never a limit.

**Workers AI:** 10 s is 1/6 of a minute, so 46.63 ÷ 6 = 7.77 neurons a Turn. × 50 = **389 neurons a day**. In money: $0.0005 ÷ 6 = $0.000083 a Turn.

**Worker requests:** 20 joins + 50 `/transcribe` + 10 `/transcripts` = **80 a day**. CPU assumed 5 ms per `/transcribe` and 1 ms for the rest: 280 ms a day.

**Storage:** a Transcript is about 200 bytes, so 50 a day is about 10 KB a day, 3.6 MB a year. Not a limit for years.

### How many families fit in the free tier

| Metered resource | Free a day | Per family a day | Families that fit |
|---|---|---|---|
| Workers AI neurons | 10,000 | 389 | **25.7** |
| DO requests | 100,000 | 3,913 | **25.6** (31.3 if pings aren't counted) |
| DO rows written | 100,000 | 2,000 | 50 |
| DO duration | 13,000 GB-s | 84 GB-s | 155 |
| Worker requests | 100,000 | 80 | 1,250 |
| Access seats | 50 Admins | 1 Admin | 50 |

**About 25 active families fit on the free tier.** Whisper's neurons and DO requests run out at the same point. Which comes first depends on the assumptions:

| Family | Neurons cap | DO requests cap | First limit |
|---|---|---|---|
| Chatty: 50 Turns a day | 25.7 | 25.6 | A tie |
| Quiet: 20 Turns a day (2,508 + 20 × 28.1 = 3,070 requests; 155 neurons) | 64 | 32.6 | DO requests |
| Silent: 0 Turns, all connected | none | 39.9 | DO requests |

The two fail differently. Out of neurons, Transcripts stop and talk carries on. Out of DO requests, every Channel stops taking messages and Frames until 00:00 UTC (midday in New Zealand). **The first limit that hurts is DO requests**, and most of it is the idle cost: the alarm and the pings.

### Monthly cost on Workers Paid

Per family per month (× 30): 117,390 DO requests; 2,520 GB-s; 59,940 rows written; 11,658 neurons; 2,400 Worker requests; 8,400 CPU ms. Included usage is per account per month; Whisper's 10,000 neurons a day is 300,000 a month. I haven't rounded up to whole millions as Cloudflare's own examples do, so the bill may be a few cents higher.

| | 100 families | 1,000 families | 10,000 families |
|---|---|---|---|
| Plan minimum | $5.00 | $5.00 | $5.00 |
| DO requests | 11.74 M − 1 M = 10.74 M × $0.15 = **$1.61** | 116.39 M × $0.15 = **$17.46** | 1,172.9 M × $0.15 = **$175.94** |
| DO duration | 252,000 GB-s, under 400,000: **$0** | 2.12 M GB-s × $12.50 = **$26.50** | 24.8 M GB-s × $12.50 = **$310.00** |
| Rows written | 6 M, under 50 M: **$0** | 9.94 M × $1 = **$9.94** | 549.4 M × $1 = **$549.40** |
| Whisper | 0.87 M neurons × $0.011/k = **$9.52** | 11.36 M × $0.011/k = **$124.94** | 116.28 M × $0.011/k = **$1,279.08** |
| Worker requests | 0.24 M: **$0** | 2.4 M: **$0** | 14 M over × $0.30 = **$4.20** |
| Worker CPU | **$0** | **$0** | 54 M ms over × $0.02 = **$1.08** |
| **Total a month** | **about $16** | **about $184** | **about $2,325** |
| Per family | $0.16 | $0.18 | $0.23 |

At 10,000 families Whisper is 55% of the bill, and the stale-Member alarm (most of the rows written, nearly half the requests, an eighth of the duration) is about a quarter.

### Inferences
- **Opus doesn't change the Cloudflare bill.** Durable Objects bill per message, not per byte, and Cloudflare doesn't charge for Worker bandwidth. Codec 1 sends 68-byte Frames instead of 648, but still 50 a second. Opus is still worth making the default for the Radios' own data and Wi-Fi, but not for cost.
- **What does cut the bill:**
  - Wake the Channel less for stale Members. Sweeping every 5 minutes instead of every 50 s takes 1,728 alarms a day to 288. That cuts about 1,440 requests, 1,440 rows written and 72 s of duration per family a day, and raises the free tier's ceiling for silent families from about 40 to about 94. The cost: a dead Radio is listed for up to 5 minutes longer (#87's trade-off).
  - Two or three Frames per WebSocket message would halve or third a Turn's requests. That is a wire format change, so it goes through the protocol first.
  - A cheaper or shorter transcription: Whisper's price is per audio minute, so Pre-roll and silence at the ends of a Turn cost money. Making Transcripts optional per Channel (the Private mode already skips them) cuts it directly.

## 4. Where it runs, and can an Admin choose

### Takeaway
The Worker runs in every Cloudflare data centre, near each Radio. Each Channel's Durable Object lives in one place, chosen when it is first reached, and never moves. Every Frame of a Turn goes through that place. A `locationHint` on the first `get()` lets us choose the region, so an Admin can pick "Where is this family?" when making a Channel. Existing Channels, such as `family`, stay where they are unless we make a new object and copy across.

### Cited Findings
- Cloudflare's network lists "348 cities · 8 regions" in 100+ countries ([Cloudflare network](https://www.cloudflare.com/network/), read 5 December 2026; the page's counters are inconsistent). Workers run on that network.
- "By default, a Durable Object is created in a data center near the first `get()` request". Objects "do not currently change locations after they are created"; moving them is planned ([DO data location](https://developers.cloudflare.com/durable-objects/reference/data-location/), updated 2026-06-26).
- `locationHint` values: `wnam` (Western North America), `enam` (Eastern North America), `sam` (South America, "spawns in Eastern North America"), `weur`, `eeur`, `apac`, `apac-ne`, `apac-se`, `oc` (Oceania), `afr` and `me` (both spawn in "a nearby supported location"). Only the first `get()` for an object respects the hint, and hints are "best effort", "not a guarantee" (same page).
- Jurisdictions: `eu`, `us` and `fedramp`. A jurisdiction restricts where the object runs and stores data; Workers can still reach it from anywhere; the object's ID is logged outside the jurisdiction. Cloudflare recommends a jurisdiction-restricted namespace (`env.CHANNEL.jurisdiction("eu")`) over per-ID jurisdictions, and a mismatched namespace and ID is an error. The page doesn't say whether a jurisdiction and a hint can be combined (same page).
- Workers AI "now has GPUs in more than 180 cities around the world" and "has been designed to run AI inference locally as close to the user as possible" ([Cloudflare press release](https://www.cloudflare.com/press/press-releases/2024/cloudflare-enhances-ai-inference-platform-with-powerful-gpu-upgrade/), 26 September 2024). The product page says 200+ cities, undated ([Workers AI](https://cloudflare.com/products/workers-ai)). I found no documented way to choose where a Workers AI call runs.

### What this means for a Channel with Radios on two continents
- Each Radio connects to its nearest data centre, and the Worker there forwards the WebSocket to the Channel's object. The audio path is Talker → Talker's data centre → the object → each listener's data centre → listener.
- A Channel made in New Zealand lives in Oceania. A grandchild in London talking to it: London → Oceania → London, for every Frame. London to Sydney is roughly 250 to 300 ms there and back (inference), so each Turn reaches listeners up to about 150 ms later, and `granted` comes back about 300 ms after the button goes down. For push-to-talk, where one person talks at a time, that is noticeable but workable. Two Members in London on an Oceania Channel hear each other through Oceania.
- The best place for a mixed family is near most of its Members, or between them. Without a hint, the object lands near whoever joins first, which may be the installer and not the family.
- Transcripts are kept in the Channel's object, so its location is also where a family's words are stored. Whisper runs on whatever GPU Cloudflare picks, which may be in a different country. That belongs in the privacy note (#158) and the Transcripts decisions (#154, #156).

### Can Pop's Radio let an Admin pick a region? Yes, for new Channels.

How the code gets a Channel's object today: always `env.CHANNEL.get(env.CHANNEL.idFromName(object))`, in `index.ts` (join), `transcribe.ts` (`/transcribe`, `/transcripts`) and `admin.ts` (archive, delete). `object` comes from the Account's register: for a Channel made in the Portal it is the Channel's `ref` (`account.ts`, `create`); for a Channel moved in from before the register, such as `family`, it is the name. Making a Channel in the Portal only writes the register. Nothing calls the object, so it is created by the first Radio that joins.

Changes needed (not made here):
1. **Store the region.** A `region` column in the Account's `channels` table (one of the hints, or empty for "near the first Radio").
2. **Create the object at once, with the hint.** In the `POST /portal/api/channels` route, after `reg.create`, call `env.CHANNEL.get(env.CHANNEL.idFromName(ref), { locationHint })` and make one RPC call on it (a small "hello" or "set up" method), so the first `get()` is the one with the hint, before any Radio joins.
3. **Leave the other `get()` calls alone.** A hint after the first `get()` is ignored, so joins and `/transcribe` don't need to know the region.
4. **The Portal offers "Where is this family?"** with the hints in plain words: Oceania, Asia-Pacific (with North-east and South-east), Western Europe, Eastern Europe, Western North America, Eastern North America, South America, Africa, Middle East. It defaults to the Admin's own region, from `request.cf.continent` and `request.cf.country` on the Portal request. Cloudflare places `sam`, `afr` and `me` elsewhere, so the Portal should say so ("hosted in Eastern North America"), or leave them out.
5. **An EU-only option is a different namespace.** `eu` needs `env.CHANNEL.jurisdiction("eu")`, and every `get()` for that Channel must use the same namespace. So the register stores the jurisdiction and every `get()` reads it. That is more change than a hint; leave it until someone needs it.
6. **The one `Account` object** sits wherever its first call came from (likely New Zealand). Under #289 there is one per Account, made with the creating Admin's region as its hint.

**Existing Channels, `family` included, can't be moved in place.** To move one: make a new object under a new name with the hint, copy its Transcripts and mode across, and point the register's `object` at it. The register already keeps the object separate from the name, and `account.ts` already has a "moves" table for names moved in, so the pattern is there. Radios rejoin after their connection drops, so the cut-over is one reconnect. Old Transcripts left behind would be erased from the old object.

### What to measure
- **Round-trip time from each Radio to its Channel's object.** The ping already goes to the object: the auto-response is answered at the object without waking it. A Radio that times `ping` to `pong` has the number already. Reporting it (in a log, or a message the Portal can show) is a protocol change, so it goes on an issue first.
- **Where each Radio connects:** `request.cf.colo` and `request.cf.country` on the join, logged by the Worker.
- **Where each object is.** There is no documented API for an object's own location. A `fetch` from the object to `https://www.cloudflare.com/cdn-cgi/trace` shows the data centre it runs in (a common trick, not checked in Cloudflare's docs).
- **Time from `floor` to `granted`**, as each Radio sees it: the one delay a user feels on every Turn.
- Before launch, the real cost per family: the Cloudflare dashboard's DO requests, GB-s, rows written and neurons for a week of the existing families, against section 3.

## 5. What this means for the beta

**Headline numbers** (5 Radios, 50 ten-second Turns a day, all day connected):
- About **25 active families** fit on the free tier. Even silent families top out at about 40.
- **The first limit is Durable Object requests**, tied with Whisper's neurons for chatty families, and alone for quieter ones. Past it, every Channel stops until 00:00 UTC. Most of it is idle cost: the stale-Member alarm every 50 s and the pings.
- On Workers Paid: **about $16 a month for 100 families, $184 for 1,000, $2,325 for 10,000**, which is 16 to 23 cents a family a month. Whisper is over half of it.
- Admins: Access's free plan holds **50 Admins**, then $7 an Admin a month.

**Recommended steps**
1. **Move to Workers Paid ($5 a month) before the beta opens.** It turns a hard daily stop (no talk for anyone until midday NZ time) into a few dollars, lifts the 10 ms CPU limit on `/transcribe`, and keeps the 10,000 free neurons a day. Set a spending limit on Durable Objects.
2. **Cut the idle cost.** Sweep stale Members every few minutes instead of every 50 s. Find out from Cloudflare whether auto-response pings are billed as requests.
3. **Quotas per Account, as gate #289 asks:** a cap on Turns or transcribed minutes a day per Account, so one Account can't spend the shared allowance. Whisper is the cost that grows with use.
4. **Opus by default** for the Radios' data, knowing it doesn't change the Cloudflare bill.
5. **A region for each new Channel**, chosen in the Portal, defaulting to the Admin's region, and the round-trip time measured per Radio before deciding whether `family` needs moving.
6. **One Account object per Account** (#289), made in its Admin's region, so joins don't all go through one object.
7. **Plan Admin sign-in past 50 Admins:** pay for Access seats, set seat expiry, or move Admin sign-in into the service.

**Open questions**
- Are `setWebSocketAutoResponse` replies counted as DO requests? (Changes the free-tier ceiling from about 26 to 31 chatty families.)
- What does a wake really cost in billed wall-clock? The 0.05 s assumed here only matters at scale (duration is $310 of the $2,325).
- Does the free plan's 10 ms CPU limit cut off a long `/transcribe`? Measure it with `wrangler tail` before relying on the free plan.
- Is storage per object 1 GB or 10 GB on the free plan? (The docs disagree; not a near-term limit.)
- Can a jurisdiction and a `locationHint` be combined?
- Is the free-plan 20:1 ratio for WebSocket messages the same as the paid one? The pricing page states it for "compute requests billing" without saying which plan; this model assumes both.
- How many Turns does a real family make? The model is most sensitive to N and to whether Radios stay connected all day.

## Gaps
- No measurement of the service's own usage was made. The dashboard figures for the existing families would test section 3.
- Cloudflare's docs give no list of Workers AI GPU cities and no way to pin inference to a region.
- The inter-continent latency figures are not sourced.
