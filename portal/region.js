// An Account's region (spec #327, "Regions"): one of Cloudflare's location hints
// (service/src/region.ts), where its new Channels are made. The one list of regions the
// Portal has: starting an Account (#336, start.js) and changing its region (#344) share it.
// Plain functions, tested with node (region.test.mjs).

/** The regions, in the order the Portal lists them, with their words. Keep in step with service/src/region.ts. */
export const REGIONS = [
  { value: "oc", text: "Oceania" },
  { value: "apac", text: "Asia-Pacific" },
  { value: "me", text: "Middle East" },
  { value: "afr", text: "Africa" },
  { value: "eeur", text: "Eastern Europe" },
  { value: "weur", text: "Western Europe" },
  { value: "enam", text: "Eastern North America" },
  { value: "wnam", text: "Western North America" },
  { value: "sam", text: "South America" },
];

export const isRegion = (r) => REGIONS.some((x) => x.value === r);

/** The region's choices, with `chosen` selected. */
export function regionChoices(chosen) {
  return REGIONS.map((r) => ({ ...r, selected: r.value === chosen }));
}

/** A region's words, such as Oceania. */
export const regionText = (region) => REGIONS.find((r) => r.value === region)?.text ?? region;

/** Where a region is actually served from, when Cloudflare serves it from somewhere else; or null. */
export function regionNote(region) {
  if (region === "sam") return "Cloudflare doesn't run this part of Pop's Radio in South America yet, so your Channels are relayed from Eastern North America, the nearest place it does.";
  if (region === "afr") return "Cloudflare doesn't run this part of Pop's Radio in Africa yet, so your Channels are relayed from the nearest place it does.";
  if (region === "me") return "Cloudflare doesn't run this part of Pop's Radio in the Middle East yet, so your Channels are relayed from the nearest place it does.";
  return null;
}

const withNote = (text, region) => [text, regionNote(region)].filter(Boolean).join(" ");

/** The line under the Account (#344): its region, and where it is really served from if that differs. */
export function regionLine(region) {
  return withNote(`Region: ${regionText(region)}. New Channels are made here.`, region);
}

/** A Channel's region (#414), where its object was made, in the Channels list; null for none. */
export function channelRegionLine(region) {
  return region ? withNote(`Region: ${regionText(region)}.`, region) : null;
}

/** Making a Channel (#414): every region, the Account's chosen and marked as its region. */
export function newChannelChoices(accountRegion) {
  return regionChoices(accountRegion).map((r) => (r.selected ? { ...r, text: `${r.text} (the Account's region)` } : r));
}

/** What picking `chosen` when making a Channel says (#414); null when there's nothing to add. */
export function newChannelRegionNote(accountRegion, chosen) {
  if (chosen === accountRegion) return regionNote(chosen);
  return withNote(`This Channel will be made in ${regionText(chosen)}, not the Account's region, ${regionText(accountRegion)}. It stays there until an Owner or Admin moves it.`, chosen);
}

/**
 * Moving a Channel (#415): every region but the one it's in, the Account's marked. The
 * Account's is chosen first when it's another; otherwise the first in the list.
 */
export function moveChoices(channelRegion, accountRegion) {
  const others = REGIONS.filter((r) => r.value !== channelRegion);
  const chosen = others.some((r) => r.value === accountRegion) ? accountRegion : others[0].value;
  return others.map((r) => ({
    value: r.value,
    text: r.value === accountRegion ? `${r.text} (the Account's region)` : r.text,
    selected: r.value === chosen,
  }));
}

/** The words of the move confirm (#415): it goes off the air for a moment, and what it keeps. */
export function moveWarning(name, from, to) {
  return withNote(
    `Move ${name} from ${regionText(from)} to ${regionText(to)}? It goes off the air for a moment: every Radio on it is dropped and joins again at once. It keeps its name, Radios, Transcripts and Private setting.`,
    to,
  );
}

/** What changing the region from `from` to `to` does (#344): new Channels only. */
export function regionChangeNote(from, to) {
  if (from === to) return "This is the Account's region now.";
  return withNote(`New Channels will be made in ${regionText(to)}. The Account's existing Channels stay where they are.`, to);
}

/** What the Owner is told once the region has changed (#344). */
export function regionChangedText(region) {
  return `The Account's region is now ${regionText(region)}. New Channels are made there; existing Channels stay where they are.`;
}
