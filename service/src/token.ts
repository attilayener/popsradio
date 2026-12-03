// TEMPORARY(hack day): the shared test token, checked the same way on every route
// until each Radio signs in with its own key pair (protocol v0.1, "Temporary for
// the hack day").

/** True if `given` is the test token. Constant-time, so it can't be guessed from timing. */
export async function tokenOk(given: string | null, env: Env): Promise<boolean> {
  return !!env.TEST_TOKEN && (await sameText(given ?? "", env.TEST_TOKEN));
}

async function sameText(a: string, b: string): Promise<boolean> {
  const enc = new TextEncoder();
  const [ha, hb] = await Promise.all([
    crypto.subtle.digest("SHA-256", enc.encode(a)),
    crypto.subtle.digest("SHA-256", enc.encode(b)),
  ]);
  return crypto.subtle.timingSafeEqual(ha, hb);
}
