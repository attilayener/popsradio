// One Durable Object per channel: presence, the floor, audio fan-out and
// Transcripts (/transcribe hands it the words; it never reads audio),
// as protocol v0.1 (docs/protocol.md) sets out.
//
// It uses hibernating WebSockets, so an idle channel costs nothing, and an
// automatic ping -> pong reply that doesn't wake the object. Each socket's
// member id and name live in its attachment, so they survive hibernation.
// The floor is kept in storage too, with an alarm for the 60-second limit.
//
// The Channel's mode, Transcribe or Private (protocol, "Private", #123), lives
// only in storage, so it outlasts this object and everyone going off.
//
// Every Transcript is kept in storage too (protocol, "Transcripts", #119): one
// record per Turn under a key made from `at`, when the Turn ended. A new Turn
// adds a record and rewrites none, and the keys sort by time, so the last 20,
// or the 20 before a time, are one short read.
//
// A Radio that vanishes without closing (a restart, power gone, Wi-Fi gone)
// never fires webSocketClose, and its pings are answered without waking us,
// so the same alarm also checks when each Member was last heard from: the
// automatic pong's timestamp, or a message, or when it joined. A Member silent
// for STALE_MS is closed and let go as if it had left (#87).
//
// It keeps one Turn's Frames, in memory only, so a Radio that joins with `replay=1`
// hears that Turn from its start (#314, protocol "Hearing a Turn from Its Start").
//
// A Channel moved to another region (#415) gets a new object there: the old one hands
// over what it keeps (keptForMove, then moveOut, which closes its Members so they join
// again, now at the new one), the new one takes it over, and the old one is erased.

import { DurableObject } from "cloudflare:workers";
import { readHeader } from "./frame";
import { agree, NO_VERSION } from "./subprotocol";
import { pausedMessage } from "./quota";
import { wake } from "./push";
import { CLOSE_REASON, closedJoin } from "./closed";

const MAX_MEMBERS = 10;
/** The most Frames of a Turn kept for a late Radio: 60 s of them, the Turn limit. */
export const KEPT_FRAMES = 3_000;
/** How long an ended Turn is kept for a late Radio after its `end`. */
export const KEEP_AFTER_END_MS = 10_000;
export const SILENCE_MS = 1500;
export const LIMIT_MS = 60_000;
// Radios ping every 30 s, so this is two missed pings and a margin. wrangler.jsonc
// sets it as the STALE_MS var, which `wrangler dev --var STALE_MS:3000` can shorten.
export const STALE_MS = 75_000;

interface Member {
  id: number;
  name: string;
}

// A socket's attachment: the Member, and when we last heard from it other than
// by an automatic ping (it starts as the time it joined).
// `ended` is the Member's last Turn, until its words arrive from /transcribe.
// `radio` is the paired Radio's reference, for a join by reference (#207, RFC 0004):
// what channels(), radiosOn() and closeRadio() look for.
interface Attachment extends Member {
  radio?: string;
  seen?: number;
  ended?: { spurt: number; at: number };
}

interface Floor {
  who: number;
  grantedAt: number;
  spurt?: number; // from the Turn's Frames; not stored
}

/** A kept Transcript: a `transcript` message without its `t`. */
export interface Transcript {
  who: number;
  name: string;
  spurt: number;
  text: string;
  at: number; // when the Turn ended, ms since 1970: unique within the Channel
}

const TRANSCRIPTS_PAGE = 20;
// Set while the Channel is archived or deleted (#203): "archived" or "deleted".
const CLOSED_KEY = "closed";
// The register's number for the last archive change applied (#256).
const CHANGE_KEY = "archive-change";
// Set while the Channel's Account is closed (#343, #345, #447): it refuses joins 423 `Account closed`.
const SUSPENDED_KEY = "suspended";
// What a join hears while it is set: the same answers the Worker gives.
const CLOSED_ANSWER = { archived: "The Channel is archived\n", deleted: "No such Channel\n" };
// The Channel's Account and reference (#312), from the Worker on each join, for waking Radios.
const HOME_KEY = "home";
interface Home {
  account: string;
  ref: string;
}
// Set once a Member flips the mode here (#415): a move's copy then leaves the mode alone.
const FLIPPED_KEY = "private-flipped";
// How a move closes Members (#415): 1012, Service Restart (RFC 6455, 7.4.1). It is a drop
// to a Radio like any other, not archived, deleted or removed, so it joins again after its
// usual second (docs/protocol.md, "Reconnecting"), and the Worker sends it to the new object.
const MOVED_CLOSE = 1012;
const TRANSCRIPT_PREFIX = "transcript:";
// Zero-padded to the digits of Number.MAX_SAFE_INTEGER, so the keys sort by time.
const transcriptKey = (at: number) => TRANSCRIPT_PREFIX + String(at).padStart(16, "0");

type EndReason = "end" | "silence" | "limit" | "left";

/**
 * The Turn kept for a Radio that asks to hear it from its start: from `granted`, a copy
 * of each Frame forwarded, until KEEP_AFTER_END_MS after its `end` (#314). Memory only.
 */
interface KeptTurn {
  who: number;
  name: string;
  spurt?: number; // from its Frames
  frames: ArrayBuffer[];
  ended?: { reason: EndReason; at: number };
}

/** What a Channel's object hands over when the Channel moves to another region (#415). */
export interface KeptForMove {
  private: boolean;
  transcripts: Transcript[];
  home: Home | null;
}

/** What became of a Turn's words: sent to the Channel, or why not. */
export type TranscriptOutcome = "sent" | "absent" | "private";

export class Channel extends DurableObject<Env> {
  private floor: Floor | null = null;
  private silenceTimer: number | null = null;
  private left = new WeakSet<WebSocket>();
  private heard = new WeakMap<WebSocket, number>(); // last Frame, while awake
  private home: Home | undefined; // the Account and reference, once a join has said (#312)
  private staleMs: number;
  private kept: KeptTurn | null = null;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.staleMs = Number(env.STALE_MS) || STALE_MS;
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('{"t":"ping"}', '{"t":"pong"}'));
    ctx.blockConcurrencyWhile(async () => {
      // Waking from hibernation: restore the floor if its holder is still here.
      const saved = await ctx.storage.get<Floor>("floor");
      if (saved && this.socketOf(saved.who)) {
        this.floor = saved;
        this.armSilence();
      } else if (saved) {
        await ctx.storage.delete("floor");
        await this.schedule();
      }
    });
  }

  // A new client. The Worker has already checked the token, channel, name and subprotocol.
  // A join by reference (RFC 0004) also carries `radio`, the paired Radio's reference,
  // and is refused 404 rather than 400 while the Channel is closed, so the Radio fetches
  // its list again. While the Account's Transcripts are paused (RFC 0007, #342) the Worker
  // adds `paused`, when they resume, and the Member hears it straight after `transcripts`.
  async fetch(request: Request): Promise<Response> {
    const params = new URL(request.url).searchParams;
    const name = params.get("name") ?? "";
    const radio = params.get("radio") ?? undefined;
    const paused = params.has("paused") ? Number(params.get("paused")) : null;
    const account = params.get("account");
    const ref = params.get("ref");
    const replay = params.get("replay") === "1"; // the Worker passes it only by reference
    const agreed = agree(request.headers.get("Sec-WebSocket-Protocol"));
    if (!agreed) return new Response(`${NO_VERSION}\n`, { status: 400 });
    // The Account comes before the Channel (docs/protocol.md, "Closed Accounts").
    if (await this.ctx.storage.get(SUSPENDED_KEY)) return closedJoin();
    const closed = await this.ctx.storage.get<"archived" | "deleted">(CLOSED_KEY);
    if (closed) return new Response(CLOSED_ANSWER[closed], { status: radio ? 404 : 400 });
    if (account && ref) await this.setHome({ account, ref });
    await this.dropSilent(); // so joined never lists a Member that's gone
    const isPrivate = await this.isPrivate();
    const kept = await this.transcripts();
    const members = this.members();
    if (members.length >= MAX_MEMBERS) return new Response("Channel full\n", { status: 409 });

    const taken = new Set(members.map((m) => m.id));
    let id = 1;
    while (taken.has(id)) id++; // lowest free id, reused after someone leaves

    const { 0: client, 1: server } = new WebSocketPair();
    this.ctx.acceptWebSocket(server);
    const me: Member = { id, name };
    server.serializeAttachment({ ...me, ...(radio && { radio }), seen: Date.now() } satisfies Attachment);

    send(server, {
      t: "joined",
      v: agreed.version,
      you: id,
      members: [...members, me],
      talking: this.floor?.who ?? null,
      private: isPrivate,
    });
    send(server, { t: "transcripts", list: kept });
    if (paused !== null) send(server, pausedMessage(paused));
    // No await from joined to the last kept Frame, so no Frame lands between them.
    if (replay) this.replayTo(server);
    this.broadcast({ t: "member", id, name, present: true }, server);
    await this.schedule();
    // RFC 0001: the runtime doesn't add the selected subprotocol for us, so the 101 carries it.
    const headers = agreed.protocol ? { "Sec-WebSocket-Protocol": agreed.protocol } : undefined;
    return new Response(null, { status: 101, webSocket: client, headers });
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    const me = memberOf(ws);
    if (!me) return;
    if (typeof message !== "string") {
      this.heard.set(ws, Date.now());
      return this.onFrame(ws, me, message);
    }
    ws.serializeAttachment({ ...attachmentOf(ws)!, seen: Date.now() } satisfies Attachment); // rare: kept across hibernation

    let msg: { t?: unknown; on?: unknown };
    try {
      msg = JSON.parse(message);
    } catch {
      return; // not JSON: ignore
    }
    switch (msg?.t) {
      case "floor":
        return this.onFloor(ws, me);
      case "end":
        if (this.floor?.who === me.id) await this.endTurn("end");
        return;
      case "private":
        return this.onPrivate(me, msg.on);
      case "ping": // a ping that isn't byte-for-byte {"t":"ping"} reaches here
        send(ws, { t: "pong" });
        return;
      default:
        return; // unknown types are ignored, so later versions can add them
    }
  }

  /**
   * A Turn's words, from /transcribe (#104): kept, and sent to every Member, the
   * Talker included, if `who` is here and the Channel isn't Private.
   */
  async transcript(who: number, spurt: number, text: string): Promise<TranscriptOutcome> {
    if (await this.isPrivate()) return "private";
    if (await this.ctx.storage.get(CLOSED_KEY)) return "absent"; // archived or deleted: nothing kept
    const talker = this.socketOf(who);
    const a = talker && attachmentOf(talker);
    if (!a) return "absent";
    // Words for a Turn we didn't see end (or a second Turn that ended before the
    // first one's words came) are timed as they arrive.
    let at = a.ended?.spurt === spurt ? a.ended.at : Date.now();
    // `at` is the key, so it must be free: nothing kept is ever written over.
    while ((await this.ctx.storage.get(transcriptKey(at))) !== undefined) at++;
    const kept: Transcript = { who, name: a.name, spurt, text, at };
    await this.ctx.storage.put(transcriptKey(at), kept);
    this.broadcast({ t: "transcript", ...kept });
    return "sent";
  }

  /**
   * Tells every connection of these paired Radios that its Channel list changed
   * (RFC 0004, {"t":"channels"}). Returns how many it told.
   */
  async channels(radios: string[]): Promise<number> {
    const told = this.openSockets().filter((ws) => {
      const radio = attachmentOf(ws)?.radio;
      return radio !== undefined && radios.includes(radio);
    });
    for (const ws of told) send(ws, { t: "channels" });
    return told.length;
  }

  /**
   * Tells every Member that the Account's Transcripts are paused until `resumes`, or (null)
   * have resumed early (RFC 0007, #342). The Channel keeps nothing of it: the Account does.
   */
  async paused(resumes: number | null): Promise<void> {
    this.broadcast(pausedMessage(resumes));
  }

  /** Up to 20 kept Transcripts, oldest first: the last ones, or those that ended before `before`. */
  async transcripts(before?: number): Promise<Transcript[]> {
    const found = await this.ctx.storage.list<Transcript>({
      prefix: TRANSCRIPT_PREFIX,
      end: before === undefined ? undefined : transcriptKey(before),
      reverse: true,
      limit: TRANSCRIPTS_PAGE,
    });
    return [...found.values()].reverse();
  }

  /**
   * A new Channel's object, got first with its Account's region as the location hint
   * (#336): it keeps the region, so it exists there from now on, before anyone joins.
   */
  async place(region: string): Promise<void> {
    await this.ctx.storage.put("region", region);
  }

  /**
   * Everything the Channel keeps, for its move to another region (#415): its mode, every
   * Transcript, and its Account. Null once erased: it has handed everything over already,
   * so a move sent again after the erase can't write an empty mode over the new object's.
   */
  async keptForMove(): Promise<KeptForMove | null> {
    if ((await this.ctx.storage.get(CLOSED_KEY)) === "deleted") return null;
    const all = await this.ctx.storage.list<Transcript>({ prefix: TRANSCRIPT_PREFIX });
    const home = this.home ?? (await this.ctx.storage.get<Home>(HOME_KEY)) ?? null;
    return { private: await this.isPrivate(), transcripts: [...all.values()], home };
  }

  /**
   * The Channel's move away (#415): closes every Member, so each joins again, at the new
   * object now that the register points there; then everything it keeps, as keptForMove().
   */
  async moveOut(): Promise<KeptForMove | null> {
    await this.closeSockets("", MOVED_CLOSE);
    return this.keptForMove();
  }

  /**
   * The new object of a Channel moved to `region` (#415) takes over what the old one kept.
   * Run again, it adds only what it hasn't got: a Transcript it has is skipped, and one
   * whose time is taken by another of its own is kept just after, as transcript() does.
   * The mode is the old one's unless a Member has flipped it here since.
   */
  async takeOver(kept: KeptForMove | null, region: string): Promise<void> {
    await this.place(region);
    if (!kept) return; // the old object was erased: it handed everything over before
    if (!(await this.ctx.storage.get(FLIPPED_KEY))) await this.ctx.storage.put("private", kept.private);
    if (kept.home && !(await this.ctx.storage.get(HOME_KEY))) await this.ctx.storage.put(HOME_KEY, kept.home);
    for (const t of kept.transcripts) {
      let at = t.at;
      let here: Transcript | undefined;
      while ((here = await this.ctx.storage.get<Transcript>(transcriptKey(at))) !== undefined && !sameWords(here, t)) at++;
      if (here === undefined) await this.ctx.storage.put(transcriptKey(at), { ...t, at });
    }
  }

  /** The Channel's mode: true for Private, false for Transcribe, which it starts as. */
  async isPrivate(): Promise<boolean> {
    return (await this.ctx.storage.get<boolean>("private")) ?? false;
  }

  /**
   * Archives the Channel (#203), or brings it back, as the register's change number
   * `change` says. Archived, it closes every Member and refuses joins and Transcripts.
   * The refusal is kept in storage, so it also catches a join the Worker looked up just
   * before the register archived the Channel. A change no newer than the last one
   * applied is ignored, so two admin requests that cross end as the register does (#256).
   */
  async setArchived(on: boolean, change: number): Promise<void> {
    if ((await this.ctx.storage.get(CLOSED_KEY)) === "deleted") return;
    if (change <= ((await this.ctx.storage.get<number>(CHANGE_KEY)) ?? 0)) return;
    await this.ctx.storage.put(CHANGE_KEY, change);
    if (on) await this.closeAll("archived");
    else await this.ctx.storage.delete(CLOSED_KEY);
  }

  /**
   * Its Account is closed, or open again: suspended by a Steward (#343) or being deleted by
   * an Owner (#345); the register says which, and tells it `on` only while either holds.
   * Closed, it closes every Member with 1000 `closed` and refuses joins 423 `Account closed`
   * until opened (#447, docs/protocol.md "Closed Accounts"). Its archived or deleted state is
   * its own, and stays.
   */
  async suspend(on: boolean): Promise<void> {
    if (!on) return void (await this.ctx.storage.delete(SUSPENDED_KEY));
    await this.ctx.storage.put(SUSPENDED_KEY, true);
    await this.closeSockets(CLOSE_REASON);
  }

  /** Closes every Member's connection with status `code` (1000 unless said) and `reason`, and lets each go. */
  private async closeSockets(reason: string, code = 1000): Promise<void> {
    for (const ws of this.openSockets()) {
      await this.onLeave(ws);
      try {
        ws.close(code, reason);
      } catch {
        // already closed
      }
    }
  }

  /** Closes every Member and refuses joins and Transcripts, archived or deleted. */
  private async closeAll(reason: "archived" | "deleted"): Promise<void> {
    await this.ctx.storage.put(CLOSED_KEY, reason);
    await this.closeSockets(reason);
  }

  /**
   * Closes every Member and removes everything kept: its Transcripts and mode (#203).
   * It stays closed for good: a deleted Channel's object is never used again. `moved`: the
   * Channel moved to another region (#415), so a Member that reached this object late is
   * closed as a drop, as moveOut() closes them, and joins the new object.
   */
  async erase(moved = false): Promise<void> {
    if (moved) await this.closeSockets("", MOVED_CLOSE);
    await this.closeAll("deleted");
    this.floor = null;
    this.kept = null;
    this.clearSilence();
    await this.ctx.storage.deleteAlarm();
    await this.ctx.storage.deleteAll();
    await this.ctx.storage.put(CLOSED_KEY, "deleted");
  }

  /** The references of the paired Radios on the Channel now (#280), for the Portal's Members. */
  async radiosOn(): Promise<string[]> {
    return this.openSockets()
      .map((ws) => attachmentOf(ws)?.radio)
      .filter((r): r is string => r !== undefined);
  }

  /**
   * Closes every connection of a Radio an Admin removed (#280, RFC 0003 "Removal"), with
   * the reason `removed`. It reconnects, meets 410, and pairs again. Returns how many.
   */
  async closeRadio(radio: string): Promise<number> {
    const gone = this.openSockets().filter((ws) => attachmentOf(ws)?.radio === radio);
    for (const ws of gone) {
      await this.onLeave(ws);
      try {
        ws.close(1000, "removed");
      } catch {
        // already closed
      }
    }
    return gone.length;
  }

  async webSocketClose(ws: WebSocket, code: number, reason: string): Promise<void> {
    await this.onLeave(ws);
    try {
      ws.close(code, reason);
    } catch {
      // already closed
    }
  }

  async webSocketError(ws: WebSocket): Promise<void> {
    await this.onLeave(ws);
  }

  // The 60-second limit, and Members gone silent: the alarm is set for whichever comes first.
  async alarm(): Promise<void> {
    if (this.floor && Date.now() - this.floor.grantedAt >= LIMIT_MS - 100) await this.endTurn("limit");
    await this.dropSilent();
    this.dropKeptIfOld();
    await this.schedule();
  }

  private async onFloor(ws: WebSocket, me: Member): Promise<void> {
    if (this.floor === null) {
      this.floor = { who: me.id, grantedAt: Date.now() };
      // granted goes out before any of the turn's frames are accepted
      this.kept = { who: me.id, name: me.name, frames: [] }; // the last Turn's are dropped at once
      send(ws, { t: "granted" });
      this.broadcast({ t: "talking", who: me.id }, ws);
      // Only now the pushes (#312): they never hold up granted or talking.
      this.ctx.waitUntil(this.wake());
      this.armSilence(); // silence is counted from the grant
      await this.ctx.storage.put("floor", this.floor);
      await this.schedule();
    } else if (this.floor.who === me.id) {
      send(ws, { t: "granted" });
    } else {
      send(ws, { t: "denied", who: this.floor.who });
    }
  }

  /** Keeps which Account the Channel is in and its reference, as the Worker says on each join (#312). */
  private async setHome(home: Home): Promise<void> {
    if (this.home?.account === home.account && this.home.ref === home.ref) return;
    this.home = home;
    await this.ctx.storage.put(HOME_KEY, home);
  }

  /**
   * Wakes the Radios registered for this Channel that aren't on it now (#312, RFC 0005):
   * one push each, for the Turn just granted. A failure is logged and the Turn goes on.
   */
  private async wake(): Promise<void> {
    try {
      const home = this.home ?? (await this.ctx.storage.get<Home>(HOME_KEY));
      if (!home) return;
      await wake(this.env, home.account, home.ref, await this.radiosOn());
    } catch (e) {
      console.error("push: not sent", e);
    }
  }

  /** A Member flips the mode: kept, then told to every Member, the one who flipped it included. */
  private async onPrivate(me: Member, on: unknown): Promise<void> {
    if (typeof on !== "boolean" || on === (await this.isPrivate())) return;
    await this.ctx.storage.put("private", on);
    await this.ctx.storage.put(FLIPPED_KEY, true);
    this.broadcast({ t: "private", on, who: me.id, name: me.name });
  }

  private onFrame(ws: WebSocket, me: Member, frame: ArrayBuffer): void {
    const header = readHeader(frame);
    // Dropped silently: short, oversized or wrong-version frames, frames claiming
    // another sender, and frames from anyone who doesn't hold the floor.
    if (!header || header.sender !== me.id || this.floor?.who !== me.id) return;
    this.floor.spurt = header.spurt;
    this.broadcast(frame, ws); // the exact bytes, never back to the talker
    this.keep(me, header.spurt, frame);
    this.armSilence();
  }

  private async onLeave(ws: WebSocket): Promise<void> {
    if (this.left.has(ws)) return; // close and error can both fire
    this.left.add(ws);
    const me = memberOf(ws);
    if (!me) return;
    if (this.floor?.who === me.id) await this.endTurn("left");
    this.broadcast({ t: "member", id: me.id, name: me.name, present: false }, ws);
    await this.schedule();
  }

  /** Closes and lets go every Member not heard from for staleMs. */
  private async dropSilent(): Promise<void> {
    const now = Date.now();
    for (const ws of this.openSockets()) {
      if (now - this.lastHeard(ws) < this.staleMs - 100) continue;
      await this.onLeave(ws);
      try {
        ws.close(1000, "no ping");
      } catch {
        // already closed
      }
    }
  }

  /** When we last heard from a socket: an automatic ping, a message or a Frame, or its join. */
  private lastHeard(ws: WebSocket): number {
    const seen = attachmentOf(ws)?.seen ?? 0;
    const pinged = this.ctx.getWebSocketAutoResponseTimestamp(ws)?.getTime() ?? 0;
    return Math.max(seen, pinged, this.heard.get(ws) ?? 0);
  }

  /** Sets the alarm for the next deadline: the Turn's 60 s limit, a Member going silent, or dropping the kept Turn. */
  private async schedule(): Promise<void> {
    const deadlines = this.openSockets().map((ws) => this.lastHeard(ws) + this.staleMs);
    if (this.floor) deadlines.push(this.floor.grantedAt + LIMIT_MS);
    if (this.kept?.ended) deadlines.push(this.kept.ended.at + KEEP_AFTER_END_MS);
    if (deadlines.length === 0) await this.ctx.storage.deleteAlarm();
    else await this.ctx.storage.setAlarm(Math.min(...deadlines));
  }

  private async endTurn(reason: EndReason): Promise<void> {
    if (!this.floor) return;
    const { who, spurt } = this.floor;
    this.floor = null;
    const talker = this.socketOf(who);
    if (talker && spurt !== undefined) {
      talker.serializeAttachment({ ...attachmentOf(talker)!, ended: { spurt, at: Date.now() } } satisfies Attachment);
    }
    this.clearSilence();
    if (this.kept?.who === who && !this.kept.ended) this.kept.ended = { reason, at: Date.now() };
    this.broadcast({ t: "end", who, reason }); // everyone, the talker included
    await this.ctx.storage.delete("floor");
    await this.schedule();
  }

  /** Keeps a copy of a forwarded Frame of the Turn, up to KEPT_FRAMES. */
  private keep(me: Member, spurt: number, frame: ArrayBuffer): void {
    // Not this Turn's copy (woken from hibernation mid-Turn, it was lost): keep none of
    // it, rather than a Turn that doesn't start at seq 0.
    if (this.kept?.who !== me.id || this.kept.ended) return;
    this.kept.spurt ??= spurt;
    if (this.kept.frames.length < KEPT_FRAMES) this.kept.frames.push(frame);
  }

  /** Sends `replay` and the kept Turn's Frames from seq 0, all at once. */
  private replayTo(ws: WebSocket): void {
    this.dropKeptIfOld();
    const kept = this.kept;
    if (!kept || kept.frames.length === 0) return send(ws, { t: "replay", frames: 0 });
    send(ws, {
      t: "replay",
      who: kept.who,
      name: kept.name,
      spurt: kept.spurt,
      frames: kept.frames.length,
      ...(kept.ended && { ended: kept.ended.reason }),
    });
    for (const frame of kept.frames) send(ws, frame);
  }

  /** Drops the kept Turn once KEEP_AFTER_END_MS have passed since its end. */
  private dropKeptIfOld(): void {
    if (this.kept?.ended && Date.now() - this.kept.ended.at >= KEEP_AFTER_END_MS) this.kept = null;
  }

  private armSilence(): void {
    this.clearSilence();
    this.silenceTimer = setTimeout(() => void this.endTurn("silence"), SILENCE_MS);
  }

  private clearSilence(): void {
    if (this.silenceTimer !== null) clearTimeout(this.silenceTimer);
    this.silenceTimer = null;
  }

  private openSockets(except?: WebSocket): WebSocket[] {
    return this.ctx
      .getWebSockets()
      .filter((ws) => ws !== except && !this.left.has(ws) && ws.readyState === WebSocket.OPEN);
  }

  private members(): Member[] {
    return this.openSockets()
      .map(memberOf)
      .filter((m): m is Member => m !== null)
      .sort((a, b) => a.id - b.id);
  }

  private socketOf(id: number): WebSocket | undefined {
    return this.openSockets().find((ws) => memberOf(ws)?.id === id);
  }

  private broadcast(message: object | ArrayBuffer, except?: WebSocket): void {
    for (const ws of this.openSockets(except)) send(ws, message);
  }
}

/** Whether two kept Transcripts are the same Turn's words, wherever each is kept. */
function sameWords(a: Transcript, b: Transcript): boolean {
  return a.who === b.who && a.name === b.name && a.spurt === b.spurt && a.text === b.text;
}

function attachmentOf(ws: WebSocket): Attachment | null {
  return ws.deserializeAttachment() as Attachment | null;
}

function memberOf(ws: WebSocket): Member | null {
  const a = attachmentOf(ws);
  return a ? { id: a.id, name: a.name } : null;
}

function send(ws: WebSocket, message: object | ArrayBuffer): void {
  try {
    ws.send(message instanceof ArrayBuffer ? message : JSON.stringify(message));
  } catch {
    // the socket closed under us; its close handler deals with it
  }
}
