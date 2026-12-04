# One register per Account, one identity seam, and Stewards outside every Account

Pop's Radio is opening a worldwide beta (spec #327): many groups, each with its own Account, Persons and roles, and none able to see another's. Today one shared register serves every request for the one Account, so isolation between groups would depend on every route checking the Account correctly, forever. We decided (5 December 2026, in the tenancy grilling) to make isolation a property of where the data lives rather than of the code that reads it, to put sign-in behind one replaceable function, and to keep the people who run the service out of every Account.

## Decision

1. **One register per Account.** Each Account has its own Account object, keyed by the Account's id, holding its Channels, Radios, Persons' roles, Invites and record of changes. A request reaches only the Account its credentials resolve to; no request path touches a register shared between Accounts. Isolation comes by construction: a route that forgets a check can at worst reach the wrong thing inside the caller's own Account, never another Account.
2. **A small service-wide directory outside every Account.** It maps Persons (by email) to their Accounts and roles, Radio keys to their Account, and Invites to their target, and it holds the Stewards and Applications. It never holds Channels, Transcripts or Radio details, so it is only an index to the right Account, never a second copy of one.
3. **One identity seam.** One function turns a request into exactly one of: a Person (by email, from Cloudflare Access for now), a Steward (a Person on the service's Steward list), a Radio (by its Radio key, RFC 0003), or nobody. Everything else asks it and nothing else reads tokens, so a request it cannot place fails closed, and replacing Cloudflare Access with the service's own sign-in changes this one function. Access, opened to any email, stays the sign-in for the beta; its 50-seat free plan is the trigger for that replacement.
4. **Stewards outside every Account.** A Steward reviews Applications, sees each Account's usage counts and quota, changes the quota, and suspends or restores an Account, all through the directory and the counts each Account reports. Being a Steward gives no role in any Account, so running the service never needs to see an Account's Channels or Transcripts. Chris and Richard are the first Stewards and, separately, the Owners of the first Account.

## Considered options

- **One shared register with an Account check on every route**: the least change from today, but isolation would rest on every present and future route remembering the check, and one miss leaks another group's conversations. The tenant-isolation suite (#289) would be the only guard rather than a second one.
- **A hosted identity provider** (Auth0, Clerk and the like) in place of Access now: richer sign-in sooner, but a new vendor, cost and lock-in before the beta has proved itself. Access already guards the Portal and costs nothing up to 50 seats, and the seam keeps the later move, to our own sign-in or to a provider, to one function.
- **Admins of a special operators' Account as the people who run the service**: no new word, but operators would then hold a role that reaches content, one bug or one wrong role away from every Account's Channels and Transcripts, and the operators' Account would be a shared register by another name. Stewards are a separate kind of caller with their own narrow routes.

## Consequences

- Every Account's data is reachable only through its own object. The tenant-isolation suite (#289) checks that every route aimed at another Account answers 404, and a route with no isolation case fails the build. The public beta opens only when #289 is green.
- Today's Account moves into this model as the first Account, keeping its Channels, Radios, Transcripts and record of changes, with Chris and Richard as Owners and region `oc`.
- Every later change to an Account's people, roles, Invites, region and quota writes an entry in that Account's record of changes, and every Steward action writes an entry in the Steward record, which is separate from every Account's record. A refused action writes nothing. Recording these words and this decision changes no stored data, so it writes nothing.
- Person sign-in on Radios (spec #313, RFC 0006) builds on the Persons and roles here, through the same identity seam.
