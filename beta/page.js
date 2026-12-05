// The beta page (#331): draws the form, checks it, and sends it with Turnstile's token to
// the service (service/src/beta.ts). The logic is in form.js, where the tests can reach it.
import { serviceBase, countryOptions, guessCountry, GROUPS, RADIOS, WIFI, toApplication, problems, refusalText, withdrawLink, withdrawFromUrl, withoutWithdraw, withdrawnText } from "./form.js?v=332-review";

const $ = (id) => document.getElementById(id);
const base = serviceBase(location.search);
const el = (tag, props = {}, ...kids) => {
  const e = Object.assign(document.createElement(tag), props);
  e.append(...kids);
  return e;
};

// ---------- The look: light or dark, and text size, as the site's other pages ----------
const root = document.documentElement;
const save = (k, v) => { try { localStorage.setItem(k, v); } catch { /* not kept */ } };
const isDark = () => (root.dataset.theme ? root.dataset.theme === "dark" : matchMedia("(prefers-color-scheme: dark)").matches);
function paintControls() {
  const sz = root.dataset.size || "0";
  document.querySelectorAll("[data-set-size]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.setSize === sz)));
  const d = isDark();
  $("themeLbl").textContent = d ? "Light" : "Dark";
  $("themeBtn").setAttribute("aria-label", d ? "Switch to light" : "Switch to dark");
  $("themeIcon").setAttribute("d", d
    ? "M12 4V2M12 22v-2M4 12H2M22 12h-2M5.6 5.6 4.2 4.2M19.8 19.8l-1.4-1.4M5.6 18.4l-1.4 1.4M19.8 4.2l-1.4 1.4M12 17a5 5 0 1 0 0-10 5 5 0 0 0 0 10z"
    : "M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z");
}
document.querySelectorAll("[data-set-size]").forEach((b) => b.addEventListener("click", () => { root.dataset.size = b.dataset.setSize; save("wt-size", b.dataset.setSize); paintControls(); }));
$("themeBtn").addEventListener("click", () => { const t = isDark() ? "light" : "dark"; root.dataset.theme = t; save("wt-theme", t); paintControls(); });
matchMedia("(prefers-color-scheme: dark)").addEventListener("change", paintControls);
paintControls();

// ---------- The form's choices ----------
const locale = navigator.language || "en-NZ";
$("country").append(...countryOptions(locale).map((o) => el("option", { value: o.value, textContent: o.text })));
$("country").value = guessCountry(navigator.languages ?? [navigator.language]);

const choice = (type, name, { value, text }) => el("label", { className: "tick" }, el("input", { type, name, value }), ` ${text}`);
$("group").append(...GROUPS.map((g) => choice("radio", "group", g)));
$("radios").append(...RADIOS.map((r) => choice("checkbox", "radios", r)));
$("wifi").append(...WIFI.map((w) => choice("radio", "wifi", w)));

/** The form's values, as toApplication() takes them. */
function values() {
  const f = $("apply");
  const text = (n) => f.elements[n].value;
  return {
    name: text("name"), email: text("email"), country: text("country"), city: text("city"), heard: text("heard"),
    group: f.querySelector("input[name=group]:checked")?.value ?? "",
    size: text("size"), ages: text("ages"), languages: text("languages"),
    radios: [...f.querySelectorAll("input[name=radios]:checked")].map((i) => i.value),
    wifi: f.querySelector("input[name=wifi]:checked")?.value ?? "",
    hopes: text("hopes"), feedback: $("feedback").checked, call: $("call").checked, consent: $("consent").checked,
  };
}

const FIELDS = ["name", "email", "country", "city", "heard", "group", "size", "ages", "languages", "radios", "wifi", "hopes", "consent"];

/** Shows each problem by its field, and the list at the top; clears the rest. */
function showProblems(list) {
  for (const f of FIELDS) {
    const p = list.find((x) => x.field === f);
    $(`${f}-problem`).textContent = p?.text ?? "";
    $(`${f}-problem`).hidden = !p;
    const input = $(f);
    if (input && "value" in input) {
      if (p) input.setAttribute("aria-invalid", "true");
      else input.removeAttribute("aria-invalid");
    }
  }
  const box = $("problems");
  box.replaceChildren(...(list.length ? [el("p", { textContent: list.length === 1 ? "One answer needs a look:" : `${list.length} answers need a look:` }), el("ul", {}, ...list.map((p) => el("li", {}, el("a", { href: `#${p.field}`, textContent: p.text }))))] : []));
  box.hidden = list.length === 0;
}

function say(text, error = false) {
  $("sending").textContent = text;
  $("sending").classList.toggle("error", error);
  $("sending").hidden = !text;
}

// ---------- Turnstile: the check that a person, not a bot, is sending it ----------
let widget = null;
async function startTurnstile() {
  try {
    const { siteKey } = await (await fetch(`${base}/beta/turnstile`)).json();
    await new Promise((resolve, reject) => {
      const s = el("script", { src: "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit", async: true });
      s.onload = resolve;
      s.onerror = reject;
      document.head.append(s);
    });
    widget = window.turnstile.render("#turnstile", { sitekey: siteKey, theme: isDark() ? "dark" : "light", size: "flexible" });
  } catch {
    say("Couldn't load the check that you're a person. Reload the page to try again.", true);
  }
}
/** The withdraw link's page (#332): asks first, then withdraws. The token comes off the address at once. */
function offerWithdraw(token) {
  history.replaceState(null, "", withoutWithdraw(location.href));
  $("intro").hidden = true;
  $("withdraw").hidden = false;
  $("withdraw").focus();
  $("withdraw-yes").onclick = async () => {
    $("withdraw-yes").disabled = true;
    let status = 0;
    try {
      status = (await fetch(`${base}/beta/withdraw`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ token }) })).status;
    } catch { /* status 0: couldn't reach it */ }
    const said = withdrawnText(status);
    $("withdraw-said").textContent = said.text;
    $("withdraw-said").classList.toggle("error", !said.done);
    $("withdraw-said").hidden = false;
    if (said.done) {
      $("withdraw-title").textContent = "Withdrawn.";
      $("withdraw-yes").hidden = true;
      $("withdraw-lead").hidden = true;
      $("withdraw-no").textContent = "Back to Pop's Radio";
    } else {
      $("withdraw-yes").disabled = false;
    }
  };
}

// A withdraw link (#332) opens the page to withdraw, in place of the form.
const withdrawing = withdrawFromUrl(location.search);
if (withdrawing) offerWithdraw(withdrawing);
else startTurnstile();

let sending = false;
$("apply").addEventListener("submit", async (e) => {
  e.preventDefault();
  if (sending) return;
  const app = toApplication(values());
  const found = problems(app);
  showProblems(found);
  if (found.length) return $("problems").focus();
  const token = widget === null ? "" : window.turnstile.getResponse(widget);
  if (!token) return say("Wait a moment for the check that you're a person, below, then send it again.", true);
  sending = true;
  $("send").disabled = true;
  say("Sending…");
  let status = 0;
  let data = null;
  try {
    const r = await fetch(`${base}/beta/apply`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...app, turnstile: token }) });
    status = r.status;
    data = await r.json().catch(() => null);
  } catch { /* status 0: couldn't reach it */ }
  sending = false;
  $("send").disabled = false;
  if (status === 201 && typeof data?.withdraw === "string") return done(data.withdraw);
  // A Turnstile token works once: get a fresh one for the next try.
  window.turnstile.reset(widget);
  const why = refusalText(status, data);
  if (why.field) showProblems([{ field: why.field, text: why.text }]);
  say(why.text, true);
});

/** The confirmation, in place of the form, with the withdraw link. */
function done(token) {
  $("intro").hidden = true;
  $("withdraw-link").value = withdrawLink(location.href, token);
  $("done").hidden = false;
  $("done").focus();
  scrollTo(0, 0);
}

$("copy").addEventListener("click", async () => {
  const link = $("withdraw-link");
  link.select();
  try {
    await navigator.clipboard.writeText(link.value);
    $("copy").textContent = "Copied";
  } catch {
    $("copy").textContent = "Select and copy it";
  }
});
