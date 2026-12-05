// The Portal's Beta area page (#331): draws the Applications and the Steward record. The
// logic is in beta.js, where the tests can reach it.
import { betaApi, statusText, placeText, groupText, emptyText, recordText } from "./beta.js?v=331-apply";
import { whenText } from "./portal.js?v=331-apply";

const api = betaApi();
const $ = (id) => document.getElementById(id);
const locale = navigator.language || "en-NZ";

function el(tag, props = {}, ...kids) {
  const e = Object.assign(document.createElement(tag), props);
  e.append(...kids);
  return e;
}

function say(text, error = false) {
  const s = $("status");
  s.textContent = text;
  s.classList.toggle("error", error);
  s.hidden = !text;
}

function setNote(id, text) {
  $(id).textContent = text;
  $(id).hidden = !text;
}

const time = (iso) => {
  const t = el("time", { dateTime: iso, textContent: whenText(iso) });
  t.title = new Date(iso).toLocaleString();
  return t;
};

function applicationItem(a) {
  return el("li", {},
    el("div", { className: "head" },
      el("span", { className: "radio-name", textContent: a.name }),
      el("span", { className: "role", textContent: statusText(a.status) })),
    el("p", { className: "email" }, a.email),
    el("p", {}, `${groupText(a)}, in ${placeText(a, locale)}`),
    el("p", { className: "small muted" }, "Applied ", time(a.made)));
}

function recordItem(e, names) {
  return el("li", {},
    el("div", { className: "meta" }, time(e.at)),
    el("div", { className: "what", textContent: recordText(e, names) }));
}

async function start() {
  let list;
  try {
    list = await api.applications();
  } catch (e) {
    return say(e.message, true);
  }
  $("steward").hidden = false;
  $("applications").replaceChildren(...list.map(applicationItem));
  setNote("none", emptyText(list));
  const names = new Map(list.map((a) => [a.id, `${a.name}'s Application`]));
  try {
    const record = await api.record(50);
    $("record").replaceChildren(...record.map((e) => recordItem(e, names)));
    setNote("record-note", record.length ? "" : "Nothing yet.");
  } catch (e) {
    setNote("record-note", `Couldn't load the Steward record. ${e.message}`);
  }
}

start();
