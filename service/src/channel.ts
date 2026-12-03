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
// A Radio that vanishes without closing (a restart, power gone, Wi-Fi gone)
// never fires webSocketClose, and its pings are answered without waking us,
// so the same alarm also checks when each Member was last heard from: the
// automatic pong's timestamp, or a message, or when it joined. A Member silent
// for STALE_MS is closed and let go as if it had left (#87).

import { DurableObject } from "cloudflare:workers";
import { readHeader } from "./frame";

const PROTOCOL_VERSION = 1;
const MAX_MEMBERS = 10;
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
interface Attachment extends Member {
  seen?: number;
}

interface Floor {
  who: number;
  grantedAt: number;
}

type EndReason = "end" | "silence" | "limit" | "left";

/** What became of a Turn's words: sent to the Channel, or why not. */
export type TranscriptOutcome = "sent" | "absent" | "private";

export class Channel extends DurableObject<Env> {
  private floor: Floor | null = null;
  private silenceTimer: number | null = null;
  private left = new WeakSet<WebSocket>();
  private heard = new WeakMap<WebSocket, number>(); // last Frame, while awake
  private staleMs: number;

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

  // A new client. The Worker has already checked the token, channel and name.
  async fetch(request: Request): Promise<Response> {
    const name = new URL(request.url).searchParams.get("name") ?? "";
    await this.dropSilent(); // so joined never lists a Member that's gone
    const isPrivate = await this.isPrivate();
    const members = this.members();
    if (members.length >= MAX_MEMBERS) return new Response("Channel full\n", { status: 409 });

    const taken = new Set(members.map((m) => m.id));
    let id = 1;
    while (taken.has(id)) id++; // lowest free id, reused after someone leaves

    const { 0: client, 1: server } = new WebSocketPair();
    this.ctx.acceptWebSocket(server);
    const me: Member = { id, name };
    server.serializeAttachment({ ...me, seen: Date.now() } satisfies Attachment);

    send(server, {
      t: "joined",
      v: PROTOCOL_VERSION,
      you: id,
      members: [...members, me],
      talking: this.floor?.who ?? null,
      private: isPrivate,
    });
    this.broadcast({ t: "member", id, name, present: true }, server);
    await this.schedule();
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    const me = memberOf(ws);
    if (!me) return;
    if (typeof message !== "string") {
      this.heard.set(ws, Date.now());
      return this.onFrame(ws, me, message);
    }
    ws.serializeAttachment({ ...me, seen: Date.now() } satisfies Attachment); // rare: kept across hibernation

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
   * A Turn's words, from /transcribe (#104): sent to every Member, the Talker
   * included, if `who` is here and the Channel isn't Private.
   */
  async transcript(who: number, spurt: number, text: string): Promise<TranscriptOutcome> {
    if (await this.isPrivate()) return "private";
    if (!this.socketOf(who)) return "absent";
    this.broadcast({ t: "transcript", who, spurt, text });
    return "sent";
  }

  /** The Channel's mode: true for Private, false for Transcribe, which it starts as. */
  async isPrivate(): Promise<boolean> {
    return (await this.ctx.storage.get<boolean>("private")) ?? false;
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
    await this.schedule();
  }

  private async onFloor(ws: WebSocket, me: Member): Promise<void> {
    if (this.floor === null) {
      this.floor = { who: me.id, grantedAt: Date.now() };
      // granted goes out before any of the turn's frames are accepted
      send(ws, { t: "granted" });
      this.broadcast({ t: "talking", who: me.id }, ws);
      this.armSilence(); // silence is counted from the grant
      await this.ctx.storage.put("floor", this.floor);
      await this.schedule();
    } else if (this.floor.who === me.id) {
      send(ws, { t: "granted" });
    } else {
      send(ws, { t: "denied", who: this.floor.who });
    }
  }

  /** A Member flips the mode: kept, then told to every Member, the one who flipped it included. */
  private async onPrivate(me: Member, on: unknown): Promise<void> {
    if (typeof on !== "boolean" || on === (await this.isPrivate())) return;
    await this.ctx.storage.put("private", on);
    this.broadcast({ t: "private", on, who: me.id, name: me.name });
  }

  private onFrame(ws: WebSocket, me: Member, frame: ArrayBuffer): void {
    const header = readHeader(frame);
    // Dropped silently: short, oversized or wrong-version frames, frames claiming
    // another sender, and frames from anyone who doesn't hold the floor.
    if (!header || header.sender !== me.id || this.floor?.who !== me.id) return;
    this.broadcast(frame, ws); // the exact bytes, never back to the talker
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
    const seen = (ws.deserializeAttachment() as Attachment | null)?.seen ?? 0;
    const pinged = this.ctx.getWebSocketAutoResponseTimestamp(ws)?.getTime() ?? 0;
    return Math.max(seen, pinged, this.heard.get(ws) ?? 0);
  }

  /** Sets the alarm for the next deadline: the Turn's 60 s limit, or a Member going silent. */
  private async schedule(): Promise<void> {
    const deadlines = this.openSockets().map((ws) => this.lastHeard(ws) + this.staleMs);
    if (this.floor) deadlines.push(this.floor.grantedAt + LIMIT_MS);
    if (deadlines.length === 0) await this.ctx.storage.deleteAlarm();
    else await this.ctx.storage.setAlarm(Math.min(...deadlines));
  }

  private async endTurn(reason: EndReason): Promise<void> {
    if (!this.floor) return;
    const who = this.floor.who;
    this.floor = null;
    this.clearSilence();
    this.broadcast({ t: "end", who, reason }); // everyone, the talker included
    await this.ctx.storage.delete("floor");
    await this.schedule();
  }

  private armSilence(): void {
    this.clearSilence();
    this.silenceTimer = setTimeout(() => void this.endTurn("silence"), SILENCE_MS) as unknown as number;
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

function memberOf(ws: WebSocket): Member | null {
  const a = ws.deserializeAttachment() as Attachment | null;
  return a ? { id: a.id, name: a.name } : null;
}

function send(ws: WebSocket, message: object | ArrayBuffer): void {
  try {
    ws.send(message instanceof ArrayBuffer ? message : JSON.stringify(message));
  } catch {
    // the socket closed under us; its close handler deals with it
  }
}
