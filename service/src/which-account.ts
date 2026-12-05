// Which Account a request is for (#334, ADR 0002). The identity seam says who is asking
// (src/identity.ts); the directory says which Account that is in (src/directory.ts);
// a route then uses that Account's own register, and only that one. No route reaches a
// register any other way, so none can share one between Accounts.
//
// accountOf() gives the id, not the register: a stub handed back from an async function
// would be awaited as if it might be a promise, so routes get it with registerOf().
//
//   a Person or a Steward  the Account the request names in its Pops-Account header, if
//                          the directory has them in it; with none named, the one Account
//                          they're in. In none, or not in the one named: null, and the
//                          route answers 404. In several with none named: null too (the
//                          Portal API says to name one: seatOf). Being a Steward reaches
//                          no Account: a Steward gets in only as a Person the directory
//                          has in one (Chris and Richard are Owners)
//   a Radio, by its key    the Account the directory has its key in; in none, null
//   the test token         TEMPORARY(hack day): the first Account, today's one Account
//   nobody                 null, without asking the directory

import type { Account, Role } from "./account.ts";
import type { Directory, Membership } from "./directory.ts";
import type { Identity } from "./identity.ts";

/** The service-wide directory. */
export function directory(env: Env): DurableObjectStub<Directory> {
  return env.DIRECTORY.get(env.DIRECTORY.idFromName("directory"));
}

/** The Account `id`'s own register. */
export function registerOf(env: Env, id: string): DurableObjectStub<Account> {
  return env.ACCOUNT.get(env.ACCOUNT.idFromString(id));
}

/** The header a Portal request names its Account in (#337): the Account's id. */
export const ACCOUNT_HEADER = "Pops-Account";

/** The Account a Person acts in, and their role there. */
export interface Seat {
  account: string;
  role: Role;
}

/**
 * The Account the Person or Steward `who` acts in, and their role there: the one
 * `request` names in its Pops-Account header, or with none named, the one Account they're
 * in. null if they're in none, or not in the one named, which the route answers 404 as
 * if it didn't exist; "unnamed" if they're in several and the request names none. The
 * role is the Account's own (its register), not the directory's index of it.
 */
export async function seatOf(who: string, request: Request, env: Env): Promise<Seat | "unnamed" | null> {
  const named = request.headers.get(ACCOUNT_HEADER);
  const mine = await directory(env).accountsOf(who);
  let found: Membership | undefined;
  if (named !== null) found = mine.find((m) => m.account === named.trim());
  else if (mine.length > 1) return "unnamed";
  else found = mine[0];
  if (!found) return null;
  const role = await registerOf(env, found.account).roleOf(who);
  return role === null ? null : { account: found.account, role };
}

/**
 * The id of the Account `who` acts for, or null if they are in none. A Person or Steward
 * in several is null here: the Portal's routes, which can be told which, use seatOf().
 */
export async function accountOf(who: Identity, env: Env): Promise<string | null> {
  switch (who.kind) {
    case "person":
    case "steward": {
      const mine = await directory(env).accountsOf(who.who);
      return mine.length === 1 ? mine[0].account : null;
    }
    case "radio":
      if (who.key === null) return directory(env).firstAccount();
      // The seam's own pairing found its Account already (#320).
      return who.account ?? directory(env).accountOfKey(who.key);
    case "nobody":
      return null;
  }
}
