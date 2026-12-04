// The Private control's words and padlock (docs/protocol.md, "Private"; #136).
// It always names Private, as the R1's chip does (#124): "Private: off" with an open
// padlock in Transcribe, "Private: on" with a closed padlock in Private.

/** What the chip shows for the Channel's mode: on is true for Private. */
export function privateChip(on) {
  return on
    ? { text: "Private: on", icon: "locked", label: "Private is on: tap to transcribe" }
    : { text: "Private: off", icon: "open", label: "Private is off: tap for Private" };
}
