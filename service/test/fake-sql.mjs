// A Durable Object's `ctx.storage.sql`, as much of it as the service uses, over Node's own
// SQLite, so tests can run the Account's tables with no Workers runtime.
import { DatabaseSync } from "node:sqlite";

export function fakeSql() {
  const db = new DatabaseSync(":memory:");
  return {
    db,
    exec(query, ...bindings) {
      const statement = db.prepare(query);
      const rows = statement.columns().length ? statement.all(...bindings).map((r) => ({ ...r })) : (statement.run(...bindings), []);
      return {
        toArray: () => rows,
        one() {
          if (rows.length !== 1) throw new Error(`Expected exactly one row, got ${rows.length}`);
          return rows[0];
        },
      };
    },
  };
}
