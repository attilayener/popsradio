// Which Overline version a connection speaks, from the Radio's
// Sec-WebSocket-Protocol offer (RFC 0001, docs/rfcs/0001-overline-subprotocol.md).

/** The Overline versions this service speaks. */
const SPOKEN = [1];

/** The version a Radio that offers nothing speaks: v1, during the move (RFC 0001, Compatibility). */
const UNOFFERED_VERSION = 1;

/** The body of the 400 when a Radio offers no version the service speaks. */
export const NO_VERSION = "No supported Overline version";

// overline.v<N>: N a decimal integer with no leading zeros.
const NAME_RE = /^overline\.v([1-9][0-9]*)$/;

/** What the service agreed: the version, and the subprotocol to send back (null if none was offered). */
export interface Agreed {
  version: number;
  protocol: string | null;
}

/**
 * The highest `overline.v<N>` the service speaks among those offered, ignoring
 * values it doesn't know. Nothing offered is accepted as version 1 with no
 * subprotocol sent back (the move period); offers with no version it speaks
 * get null, to be refused with HTTP 400 `NO_VERSION`.
 */
export function agree(offered: string | null): Agreed | null {
  const values = (offered ?? "").split(",").map((v) => v.trim()).filter(Boolean);
  if (values.length === 0) return { version: UNOFFERED_VERSION, protocol: null };
  let best = 0;
  for (const v of values) {
    const n = Number(NAME_RE.exec(v)?.[1] ?? 0);
    if (SPOKEN.includes(n) && n > best) best = n;
  }
  return best ? { version: best, protocol: `overline.v${best}` } : null;
}
