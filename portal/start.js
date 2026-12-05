// Starting an Account from an Invite (#336): after accepting, the new Owner names the
// Account and confirms its region. The region is one of Cloudflare's location hints
// (service/src/region.ts). The service suggests one from where the request came from;
// if it can't, the browser's time zone is the guess. Plain functions, tested with node.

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

const isRegion = (r) => REGIONS.some((x) => x.value === r);

/** The longest an Account's name may be (the service's ACCOUNT_NAME_MAX). */
export const ACCOUNT_NAME_MAX = 60;

const EAST_EUROPE = /^Europe\/(Warsaw|Prague|Bratislava|Budapest|Bucharest|Sofia|Kiev|Kyiv|Minsk|Chisinau|Vilnius|Riga|Tallinn|Moscow|Kaliningrad|Belgrade|Zagreb|Ljubljana|Sarajevo|Podgorica|Skopje|Tirane|Athens|Istanbul|Simferopol|Volgograd|Samara|Ulyanovsk|Saratov|Astrakhan|Kirov)$/;
const MIDDLE_EAST = /^Asia\/(Dubai|Riyadh|Qatar|Bahrain|Kuwait|Muscat|Baghdad|Tehran|Amman|Beirut|Damascus|Jerusalem|Tel_Aviv|Gaza|Hebron|Aden)$/;
const CAUCASUS = /^Asia\/(Tbilisi|Yerevan|Baku)$/;
const WEST_AMERICA = /^America\/(Los_Angeles|Vancouver|Tijuana|Denver|Phoenix|Edmonton|Boise|Anchorage|Juneau|Sitka|Metlakatla|Nome|Yakutat|Whitehorse|Dawson|Dawson_Creek|Fort_Nelson|Yellowknife|Inuvik|Cambridge_Bay|Creston|Hermosillo|Mazatlan|Chihuahua|Ciudad_Juarez|Ojinaga|Regina|Swift_Current)$|^Pacific\/Honolulu$/;
const SOUTH_AMERICA = /^America\/(Argentina\/.+|Buenos_Aires|Sao_Paulo|Santiago|Punta_Arenas|Lima|Bogota|Caracas|Montevideo|La_Paz|Asuncion|Guayaquil|Cayenne|Paramaribo|Guyana|Manaus|Fortaleza|Recife|Belem|Bahia|Maceio|Araguaina|Cuiaba|Campo_Grande|Porto_Velho|Boa_Vista|Santarem|Rio_Branco|Eirunepe|Noronha)$/;

/** The region a browser's time zone (an IANA name, such as Pacific/Auckland) suggests; null if it says nothing useful. */
export function regionFromTimeZone(timeZone = "") {
  const tz = String(timeZone);
  if (WEST_AMERICA.test(tz)) return "wnam";
  if (SOUTH_AMERICA.test(tz)) return "sam";
  if (tz.startsWith("America/")) return "enam";
  if (EAST_EUROPE.test(tz)) return "eeur";
  if (tz.startsWith("Europe/") || /^Atlantic\/(Reykjavik|Canary|Azores|Madeira|Faroe|Faeroe)$/.test(tz)) return "weur";
  if (MIDDLE_EAST.test(tz)) return "me";
  if (CAUCASUS.test(tz)) return "eeur";
  if (tz.startsWith("Asia/") || tz.startsWith("Indian/")) return "apac";
  if (tz.startsWith("Africa/")) return "afr";
  if (tz.startsWith("Pacific/") || tz.startsWith("Australia/") || tz.startsWith("Antarctica/")) return "oc";
  return null;
}

/**
 * The region to start with: the service's suggestion (from where the request came from),
 * else the browser's time zone's, else Eastern North America.
 */
export function defaultRegion(fromService, timeZone) {
  if (isRegion(fromService)) return fromService;
  return regionFromTimeZone(timeZone) ?? "enam";
}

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

/** What's wrong with an Account's name, or null if it will do. */
export function accountNameProblem(name = "") {
  const n = String(name).trim();
  if (!n) return "Give your Account a name.";
  if (n.length > ACCOUNT_NAME_MAX) return `That's too long: up to ${ACCOUNT_NAME_MAX} characters.`;
  if (/\p{Cc}/u.test(n)) return "Use letters, numbers, spaces and punctuation only.";
  return null;
}

/** What the new Owner is told once the Account is made. */
export function startedText(name, region) {
  return `${name} is ready, in ${regionText(region)}, and you're its Owner. Next, add a Channel.`;
}
