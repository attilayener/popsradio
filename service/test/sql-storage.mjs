// SqlStorage over an in-memory SQLite (Node's), as much of it as the Account uses, so
// tests can run the real register without `wrangler dev`.
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";

export function sqlStorage() {
  const db = new DatabaseSync(":memory:");
  return {
    exec(query, ...params) {
      const rows = db.prepare(query).all(...params);
      const rowsWritten = /^\s*(INSERT|UPDATE|DELETE)/i.test(query) ? db.prepare("SELECT changes() AS n").get().n : 0;
      return { toArray: () => rows, one: () => (assert.equal(rows.length, 1), rows[0]), rowsWritten };
    },
  };
}
