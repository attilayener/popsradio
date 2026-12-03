# Overline RFCs

An **RFC** is a numbered proposal to change Overline's wire. Overline is the protocol in [`docs/protocol.md`](../protocol.md), the contract between every Radio and the Channel service. Both people, Chris (`cgbarlow`) and Richard (`richardofortune`), accept an RFC before it changes the spec.

## What needs an RFC

A change to the wire:

- a control message, or a field in one
- the Frame header, or what a Frame carries
- an endpoint, or the query it takes
- a Floor rule: who gets the Floor, when, and what the Channel service drops
- the WebSocket subprotocol, `overline.v1` and its successors

Everything else goes on an issue, where either person decides:

- wording fixes to the spec that leave the wire as it is
- client behaviour (screens, sounds, colours) in `docs/client-behaviour.md`

When it's unclear which side a change falls on, treat it as a wire change.

## How an RFC goes

1. **Open an issue** for the RFC, so the register tracks it.
2. **Write it.** Copy [`0000-template.md`](0000-template.md) to `NNNN-short-name.md`, taking the next free four-digit number (`0001`, `0002`). Its status starts as `draft`.
3. **Open a PR** with only the RFC in it, saying `Part of #<issue>`. The discussion happens in that PR.
4. **Decide.** Each person approves the PR to accept the RFC. Before merging, set the status to `accepted` and fill in Decision with the date and both names. To reject it, set the status to `rejected`, say why under Decision, and merge it all the same, so the reasoning stays on record.
5. **Fold it in.** A follow-up PR changes `docs/protocol.md` to match the accepted RFC, links to it, and says `Closes #<issue>`. The code follows the spec.

## Status

Every RFC carries one status line under its title:

| Status | Meaning |
|---|---|
| `draft` | Being discussed in its PR |
| `accepted` | Both people accepted it. Folded into the spec, or about to be |
| `rejected` | Turned down. Decision says why |
| `superseded` | Replaced by a later RFC, named on the status line, as in `superseded by 0007` |

An RFC keeps its number for good, whatever its status.
