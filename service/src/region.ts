// An Account's region (spec #327, "Regions"; #336): one of Cloudflare's Durable Object
// location hints. A new Channel's object is made in its Account's region, by the hint on
// the first get() of it; an existing Channel moves only when an Owner or Admin moves it (#415). The new Account's register is made
// there too. Hints are a best effort (developers.cloudflare.com/durable-objects/reference/
// data-location): Cloudflare doesn't run Durable Objects in South America, Africa or the
// Middle East yet, so those hints are served from somewhere near (South America's from
// Eastern North America). The Portal says so.
//
// The default, where the first Owner signs up: Cloudflare's own idea of where the request
// came from (request.cf), mapped to a hint as below. A guess only: the Owner confirms it.
//
//   continent OC (Oceania) or AN (Antarctica)          oc
//   continent SA                                       sam
//   continent NA: west of 100°W (request.cf.longitude) wnam; otherwise, or with no longitude, enam
//   continent EU: the countries in EASTERN below       eeur; the rest of Europe weur
//   continent AS: the Middle East (MIDDLE_EAST below)  me; the Caucasus and Türkiye eeur;
//                                                      the rest of Asia apac
//   continent AF                                       afr
//   nothing known                                      null: the Portal guesses from the browser's time zone

export const REGIONS = ["wnam", "enam", "sam", "weur", "eeur", "apac", "oc", "afr", "me"] as const;
export type Region = (typeof REGIONS)[number];

export const isRegion = (r: unknown): r is Region => REGIONS.includes(r as Region);

/** Europe's countries whose nearest hint is Eastern Europe. */
const EASTERN = new Set(["AL", "BA", "BG", "BY", "CY", "CZ", "EE", "GR", "HR", "HU", "LT", "LV", "MD", "ME", "MK", "PL", "RO", "RS", "RU", "SI", "SK", "UA", "XK"]);
/** Asia's countries in the Middle East. */
const MIDDLE_EAST = new Set(["AE", "BH", "IL", "IQ", "IR", "JO", "KW", "LB", "OM", "PS", "QA", "SA", "SY", "YE"]);
/** Asia's countries nearer Eastern Europe than the rest of Asia-Pacific. */
const WEST_ASIA = new Set(["AM", "AZ", "GE", "TR"]);

/** What request.cf says about where a request came from: the parts used here. */
export interface Whereabouts {
  continent?: unknown;
  country?: unknown;
  longitude?: unknown;
}

/** The region nearest where a request came from, by `cf` (request.cf); null if it says nothing useful. */
export function regionFrom(cf: Whereabouts | undefined | null): Region | null {
  const continent = typeof cf?.continent === "string" ? cf.continent.toUpperCase() : null;
  const country = typeof cf?.country === "string" ? cf.country.toUpperCase() : "";
  switch (continent) {
    case "OC":
    case "AN":
      return "oc";
    case "SA":
      return "sam";
    case "NA": {
      const longitude = Number(cf?.longitude);
      return cf?.longitude !== undefined && Number.isFinite(longitude) && longitude < -100 ? "wnam" : "enam";
    }
    case "EU":
      return EASTERN.has(country) ? "eeur" : "weur";
    case "AS":
      return MIDDLE_EAST.has(country) ? "me" : WEST_ASIA.has(country) ? "eeur" : "apac";
    case "AF":
      return "afr";
    default:
      return null;
  }
}
