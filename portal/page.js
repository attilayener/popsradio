// The Portal page (#205): draws the Account's Channels and wires the Admin's actions to
// the admin API. The logic is in portal.js, where the tests can reach it.
import { portalApi, nameProblem, talkLink, inOrder, moved, deleteWarning } from "./portal.js?v=253";
import { changeParts, adminText, whenText, moreLimit, CHANGES_FIRST } from "./portal.js?v=253";

const api = portalApi();
const $ = (id) => document.getElementById(id);
let channels = [];
let busy = false;
let loaded = false;
let changesLimit = CHANGES_FIRST; // how many recent changes to show (#253)
let changesGot = 0;

function say(text, error = false) {
  const s = $("status");
  s.textContent = text;
  s.classList.toggle("error", error);
  s.hidden = !text;
}

function el(tag, props = {}, ...kids) {
  const e = Object.assign(document.createElement(tag), props);
  e.append(...kids);
  return e;
}

function button(text, onclick, cls = "btn small", label) {
  const b = el("button", { type: "button", className: cls, textContent: text, onclick });
  if (label) b.setAttribute("aria-label", label);
  b.disabled = busy;
  return b;
}

/** Runs one change against the API, then draws what the service now says. */
async function act(change, done) {
  if (busy) return;
  busy = true;
  draw();
  try {
    const list = await change();
    channels = Array.isArray(list) ? list : await api.list();
    loaded = true;
    say(done ?? "");
  } catch (e) {
    say(e.message, true);
  } finally {
    busy = false;
    draw();
    loadChanges(); // the change just made, or anyone else's
  }
}

/** The recent changes (#253), newest first, from GET /portal/api/changes. */
async function loadChanges() {
  const note = $("changes-note");
  try {
    const list = await api.changes(changesLimit);
    changesGot = list.length;
    $("changes").replaceChildren(...list.map(changeItem));
    note.textContent = list.length ? "" : "No changes yet.";
  } catch (e) {
    changesGot = 0;
    note.textContent = `Couldn't load the recent changes. ${e.message}`;
  }
  note.hidden = !note.textContent;
  $("more-changes").hidden = moreLimit(changesLimit, changesGot) === null;
}

function changeItem(e) {
  const what = changeParts(e).map((p) => (typeof p === "string" ? p : el("span", { className: "name", textContent: p.name })));
  const when = el("time", { dateTime: e.at, textContent: whenText(e.at) });
  when.title = new Date(e.at).toLocaleString();
  return el("li", {},
    el("div", { className: "meta" }, when, el("span", { className: "by", textContent: adminText(e.admin) })),
    el("div", { className: "what" }, ...what));
}

$("more-changes").onclick = () => {
  const next = moreLimit(changesLimit, changesGot);
  if (next === null) return;
  changesLimit = next;
  loadChanges();
};

function liveItem(c, i, count) {
  const head = el("div", { className: "head" },
    el("span", { className: "pos", textContent: `${i + 1}.` }),
    el("span", { className: "name", textContent: c.name }));
  const link = talkLink(c.name);
  const li = el("li", {},
    head,
    el("a", { className: "link", href: link, textContent: link }),
    el("div", { className: "actions" },
      Object.assign(button("↑", () => act(() => api.reorder(moved(channels, c.ref, -1)), `Moved ${c.name} up.`), "btn small icon-only", `Move ${c.name} up`), { disabled: busy || i === 0 }),
      Object.assign(button("↓", () => act(() => api.reorder(moved(channels, c.ref, +1)), `Moved ${c.name} down.`), "btn small icon-only", `Move ${c.name} down`), { disabled: busy || i === count - 1 }),
      button("Rename", () => startRename(li, c)),
      button("Archive", () => act(() => api.archive(c.ref, true), `Archived ${c.name}. It's off every Radio and keeps its Transcripts.`))));
  return li;
}

function archivedItem(c) {
  return el("li", {},
    el("div", { className: "head" }, el("span", { className: "name", textContent: c.name })),
    el("div", { className: "actions" },
      button("Bring back", () => act(() => api.archive(c.ref, false), `Brought back ${c.name}.`)),
      button("Delete…", () => confirmDelete(c), "btn small danger")));
}

function startRename(li, c) {
  say("");
  const input = el("input", { value: c.name, maxLength: 32, autocomplete: "off", spellcheck: false });
  input.setAttribute("aria-label", `New name for ${c.name}`);
  const form = el("form", { className: "rename" }, input,
    el("button", { type: "submit", className: "btn small primary", textContent: "Save" }),
    button("Cancel", () => { say(""); draw(); }));
  form.onsubmit = (e) => {
    e.preventDefault();
    const name = input.value.trim();
    if (name === c.name) return draw();
    const problem = nameProblem(name);
    if (problem) return say(problem, true);
    act(() => api.rename(c.ref, name), `Renamed ${c.name} to ${name}. Its Transcripts and Radios stay with it.`);
  };
  li.querySelector(".head").replaceWith(form);
  input.focus();
  input.select();
}

function confirmDelete(c) {
  say("");
  const d = $("confirm");
  $("confirm-text").textContent = deleteWarning(c.name);
  d.returnValue = "";
  d.onclose = () => {
    if (d.returnValue === "delete") act(() => api.remove(c.ref), `Deleted ${c.name} and its Transcripts.`);
  };
  d.showModal();
}

function draw() {
  const { live, archived } = inOrder(channels);
  $("live").replaceChildren(...live.map((c, i) => liveItem(c, i, live.length)));
  $("archived").replaceChildren(...archived.map(archivedItem));
  $("none").hidden = !loaded || live.length > 0;
  $("archived-part").hidden = archived.length === 0;
  for (const b of $("add").querySelectorAll("button")) b.disabled = busy;
}

$("add").onsubmit = (e) => {
  e.preventDefault();
  const input = $("new-name");
  const name = input.value.trim();
  const problem = nameProblem(name);
  if (problem) return say(problem, true);
  act(async () => {
    await api.create(name);
    input.value = "";
  }, `Added ${name}.`);
};

act(() => api.list());
