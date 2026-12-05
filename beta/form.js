// The beta page's logic (#331): the form's answers, checked as the service checks them
// (service/src/beta.ts), and what the page says back. The page (beta/page.js) draws it;
// the tests (beta/form.test.mjs) check it without a browser.

export const DEFAULT_BASE = "https://pops-api.chrisbarlow.nz";

/**
 * The service to send the form to, from the page's ?base=: the live service, or this
 * laptop's `wrangler dev` for testing. Anything else gets the live service.
 */
export function serviceBase(search = "") {
  const raw = new URLSearchParams(search).get("base");
  if (!raw) return DEFAULT_BASE;
  let u;
  try { u = new URL(raw); } catch { return DEFAULT_BASE; }
  if (u.username || u.password || u.search || u.hash || (u.pathname !== "/" && u.pathname !== "")) return DEFAULT_BASE;
  const local = (u.hostname === "localhost" || u.hostname === "127.0.0.1") && u.protocol === "http:";
  return local ? `${u.protocol}//${u.host}` : DEFAULT_BASE;
}

/** Every country the form offers: ISO 3166-1 alpha-2 codes, and Kosovo's XK. */
export const COUNTRIES = (
  "AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ " +
  "DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP " +
  "KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ " +
  "OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ " +
  "UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS XK YE YT ZA ZM ZW"
).split(" ");

/** A country's name from its code, in `locale`; the code itself if the browser has no name for it. */
export function countryName(code, locale = "en-NZ") {
  try {
    return new Intl.DisplayNames([locale], { type: "region" }).of(code) ?? code;
  } catch {
    return code;
  }
}

/** The country choices, by name. */
export function countryOptions(locale = "en-NZ") {
  return COUNTRIES.map((value) => ({ value, text: countryName(value, locale) })).sort((a, b) => a.text.localeCompare(b.text, locale));
}

/** The country to start on, from the browser's language (en-NZ → NZ), if it's one of ours. */
export function guessCountry(languages = []) {
  for (const l of languages) {
    const region = /^[a-z]{2,3}-([A-Z]{2})\b/i.exec(l)?.[1]?.toUpperCase();
    if (region && COUNTRIES.includes(region)) return region;
  }
  return "";
}

export const GROUPS = [
  { value: "family", text: "A family" },
  { value: "team", text: "A team" },
  { value: "friends", text: "Friends" },
  { value: "other", text: "Something else" },
];

export const RADIOS = [
  { value: "browser", text: "A web browser, on a computer, tablet or phone" },
  { value: "iphone", text: "An iPhone" },
  { value: "android", text: "An Android phone" },
  { value: "r1", text: "A Rabbit R1" },
  { value: "puck", text: "A puck we'd build ourselves" },
];

export const WIFI = [
  { value: "yes", text: "Yes" },
  { value: "no", text: "No" },
  { value: "unsure", text: "Not sure" },
];

/** The longest each free-text answer may be, as the service has it. */
export const LIMITS = { name: 100, city: 100, heard: 200, ages: 100, languages: 200, hopes: 2000 };

const EMAIL_RE = /^[^\s@/]+@[^\s@/]+\.[^\s@/]+$/;

/**
 * The Application to send, from the form's values: text as typed (trimmed), size as a
 * number, radios as a list, the ticks as true or false. The Turnstile token is added on
 * sending.
 */
export function toApplication(v) {
  const t = (s) => String(s ?? "").trim();
  const size = t(v.size);
  return {
    name: t(v.name),
    email: t(v.email),
    country: t(v.country),
    city: t(v.city),
    heard: t(v.heard),
    group: t(v.group),
    size: /^\d+$/.test(size) ? Number(size) : size === "" ? null : NaN,
    ages: t(v.ages),
    languages: t(v.languages),
    radios: [...(v.radios ?? [])],
    wifi: t(v.wifi),
    hopes: t(v.hopes),
    feedback: v.feedback === true,
    call: v.call === true,
    consent: v.consent === true,
  };
}

const ASK = {
  name: "Tell us your name.",
  city: "Tell us your town or city.",
  heard: "Tell us how you heard of Pop's Radio.",
  ages: "Give their rough ages, such as 8 to 90.",
  languages: "Tell us the languages your group speaks.",
  hopes: "Tell us what you hope it solves.",
};

/**
 * What's wrong with an Application, each {field, text}, in the form's order; none if it's
 * ready to send. The same rules as the service's, so a refusal there is rare.
 */
export function problems(a) {
  const out = [];
  const add = (field, text) => out.push({ field, text });
  const text = (field) => {
    if (!a[field]) add(field, ASK[field]);
    else if (a[field].length > LIMITS[field]) add(field, `That's too long: up to ${LIMITS[field]} characters.`);
  };
  text("name");
  if (!a.email) add("email", "Give your email, so we can reach you.");
  else if (a.email.length > 254 || !EMAIL_RE.test(a.email)) add("email", "Check your email: it looks like pat@example.com.");
  if (!COUNTRIES.includes(a.country)) add("country", "Choose your country.");
  text("city");
  text("heard");
  if (!GROUPS.some((g) => g.value === a.group)) add("group", "Choose what kind of group you are.");
  if (a.size === null) add("size", "Tell us how many people.");
  else if (!Number.isInteger(a.size) || a.size < 2 || a.size > 500) add("size", "Give a number from 2 to 500.");
  text("ages");
  text("languages");
  if (a.radios.length === 0) add("radios", "Tick at least one.");
  if (!WIFI.some((w) => w.value === a.wifi)) add("wifi", "Choose yes, no or not sure.");
  text("hopes");
  if (!a.consent) add("consent", "Tick the box to agree, so we can keep your application.");
  return out;
}

/** The words for a refusal from the service: its status and JSON. A field to show it by, if it names one. */
export function refusalText(status, data) {
  if (status === 429) return { field: null, text: "Too many applications have come from your internet connection in the last hour. Try again in an hour." };
  if (status === 403) return { field: null, text: "The check that you're a person didn't pass. Reload the page and try again." };
  if (status === 0) return { field: null, text: "Couldn't reach Pop's Radio. Check your connection and try again." };
  const field = data?.field && data.field !== "turnstile" ? data.field : null;
  return { field, text: data?.error ? `${data.error}.`.replace(/\.\.$/, ".") : `Something went wrong (${status}). Try again in a minute.` };
}

/** The link that withdraws an Application, on this page: its address with ?withdraw=<token> (and its ?base=, if it has one). */
export function withdrawLink(href, token) {
  const u = new URL(href);
  const base = u.searchParams.get("base");
  return `${u.origin}${u.pathname}?withdraw=${encodeURIComponent(token)}${base ? `&base=${encodeURIComponent(base)}` : ""}`;
}

// Withdrawing (#332): the link the confirmation gave, beta.html?withdraw=<token>.

/** The withdraw token a link carries, or null. */
export function withdrawFromUrl(search = "") {
  const t = new URLSearchParams(search).get("withdraw");
  return t && /^[A-Za-z0-9_-]{1,100}$/.test(t) ? t : null;
}

/** The address without its withdraw token, so it isn't left in the history: ?base= stays. */
export function withoutWithdraw(href) {
  const u = new URL(href);
  u.searchParams.delete("withdraw");
  return u.href;
}

/** What the applicant is told after asking to withdraw, from the service's status; `done` once it is withdrawn. */
export function withdrawnText(status) {
  if (status === 200) return { done: true, text: "Your application is withdrawn. We'll erase it 90 days from now, and won't contact you about it again." };
  if (status === 410) return { done: true, text: "This application was withdrawn already. We erase it 90 days after it was withdrawn." };
  if (status === 404) return { done: false, text: "We can't find that application. Check you copied the whole link. If it was declined or withdrawn more than 90 days ago, it has been erased already." };
  if (status === 409) return { done: false, text: "You've joined the beta already, so there's no application to withdraw." };
  if (status === 0) return { done: false, text: "Couldn't reach Pop's Radio. Check your connection and try again." };
  return { done: false, text: `Something went wrong (${status}). Try again in a minute.` };
}
