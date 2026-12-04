# A Channel's identity is an opaque reference, not its name

Until the Portal, a Channel was its name: `/channel/family/ws` joined the Durable Object made from the name `family`, and any Radio with the token could make a Channel by naming it. With Accounts (decided 4 December 2026, with the Portal), two Accounts may each have a `kitchen`, so a Channel is now identified by an opaque reference the Channel service hands out, and its **Channel name** is only a label, unique within its Account. Paired Radios join by reference; a name is resolved to a reference through the Account of whoever is asking, never on its own.

## Considered options

- **Names made globally unique** (`chris-kitchen`): simple, but people must invent unique names, and renaming a Channel would change its identity and lose its Transcripts.
- **Account-qualified names on the wire** (`/channel/<account>/<name>`): readable, but a rename still moves the Channel, and the Account would be visible in every link.

## Consequences

- Renaming a Channel changes nothing on the wire; its Transcripts and Members stay.
- Today's `family` and `test` are moved into the one Account with references mapped to their existing data, and the name URL keeps working during the move, resolved within that Account.
- Joining by reference is a wire change, so it goes through an RFC (see docs/rfcs).
