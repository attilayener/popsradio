// Which Account a request is for (#334, ADR 0002). The identity seam says who is asking
// (src/identity.ts); the directory says which Account that is in (src/directory.ts);
// a route then uses that Account's own register, and only that one. No route reaches a
// register any other way, so none can share one between Accounts.
//
// accountOf() gives the id, not the register: a stub handed back from an async function
// would be awaited as if it might be a promise, so routes get it with registerOf().
//
//   a Person or a Steward  the Account the directory has them in. In none: null, and the
//                          route answers 404. TEMPORARY(#337): with several, the first
//                          they were added to, until the Portal can switch between them.
//                          Being a Steward reaches no Account: a Steward gets in only as
//                          a Person the directory has in one (Chris and Richard are Owners)
//   a Radio, by its key    the Account the directory has its key in; in none, null
//   the test token         TEMPORARY(hack day): the first Account, today's one Account
//   nobody                 null, without asking the directory

import type { Account } from "./account.ts";
import type { Directory } from "./directory.ts";
import type { Identity } from "./identity.ts";

/** The service-wide directory. */
export function directory(env: Env): DurableObjectStub<Directory> {
  return env.DIRECTORY.get(env.DIRECTORY.idFromName("directory"));
}

/** The Account `id`'s own register. */
export function registerOf(env: Env, id: string): DurableObjectStub<Account> {
  return env.ACCOUNT.get(env.ACCOUNT.idFromString(id));
}

/** The id of the Account `who` acts for, or null if they are in none. */
export async function accountOf(who: Identity, env: Env): Promise<string | null> {
  switch (who.kind) {
    case "person":
    case "steward":
      return (await directory(env).accountsOf(who.who))[0]?.account ?? null;
    case "radio":
      return who.key === null ? directory(env).firstAccount() : directory(env).accountOfKey(who.key);
    case "nobody":
      return null;
  }
}
