// Random ids and link tokens, and the hash a link's token is kept as: for Invites (#338)
// and beta Applications' withdraw links (#331).

const hex = (b: Uint8Array) => [...b].map((x) => x.toString(16).padStart(2, "0")).join("");

/** An id: 128 random bits as 32 hex digits, like a Channel's ref. */
export const newId = () => hex(crypto.getRandomValues(new Uint8Array(16)));

/** A link's token: 32 random bytes as base64url. */
export function newToken(): string {
  const b = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** The SHA-256 of `text`, as hex: what the directory keeps of a link's token. */
export async function hashOf(text: string): Promise<string> {
  return hex(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))));
}
