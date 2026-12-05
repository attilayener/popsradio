// A Channel's object and the paired Radios on it (#280): which are on now, for the
// Portal's Members, and closing a removed one. A paired Radio's connection carries its
// Radio's reference, as a join by reference gives it (#207, RFC 0004).
import { test } from "node:test";
import assert from "node:assert/strict";
import { channel } from "./fake-channel.mjs";

/** A Member joined as the paired Radio `radio`, or by name if none. */
const joinAs = (c, name, radio) => c.join(name, radio ? `&radio=${radio}` : "");

test("radiosOn gives the paired Radios on the Channel now, not those joined by name", async () => {
  const c = await channel(new Map());
  await joinAs(c, "Kitchen R1", "r1");
  await joinAs(c, "Dad");
  const gone = await joinAs(c, "Puck", "puck");
  gone.readyState = 3;
  assert.deepEqual(await c.ch.radiosOn(), ["r1"]);
});

test("closeRadio closes the removed Radio's connection, with the reason removed, and tells the others it left", async () => {
  const c = await channel(new Map());
  const r1 = await joinAs(c, "Kitchen R1", "r1");
  const dad = await joinAs(c, "Dad");
  assert.equal(await c.ch.closeRadio("r1"), 1);
  assert.equal(r1.readyState, 3);
  assert.equal(dad.readyState, 1);
  assert.deepEqual(dad.sent.at(-1), { t: "member", id: 1, name: "Kitchen R1", present: false });
  assert.equal(await c.ch.closeRadio("r1"), 0);
});
