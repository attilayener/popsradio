// The Portal page (#205): draws the Account's Channels and wires the Admin's actions to
// the admin API. The logic is in portal.js, where the tests can reach it.
import { portalApi, asName, nameProblem, talkLink, inOrder, moved, deleteWarning } from "./portal.js?v=280-radios";
import { changeParts, adminText, whenText, moreLimit, CHANGES_FIRST } from "./portal.js?v=280-radios";
import { TABS, tabFromHash, tabAfterKey, archivedLabel } from "./portal.js?v=280-radios";
import { radioNameProblem, wheel, wheelText, wheelToggled, wheelMoved, notMembers, membersText, removeRadioWarning } from "./portal.js?v=280-radios";

const api = portalApi();
const $ = (id) => document.getElementById(id);
let channels = [];
let radios = []; // the paired Radios (#280)
let radiosProblem = ""; // why they couldn't be loaded, if they couldn't
let members = new Map(); // a live Channel's ref → its Members, each {ref, name, model?, on}
let wheelDraft = null; // the Radio whose Channels are being changed: {ref, refs}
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

/** Shows a name's problem by its field (or clears it), so the Admin sees it where they're typing. */
function fieldProblem(input, problem, text) {
  problem.textContent = text ?? "";
  problem.hidden = !text;
  if (text) input.setAttribute("aria-invalid", "true");
  else input.removeAttribute("aria-invalid");
}

/** Channel names are lower case (#267): turn capitals to lower case as the Admin types. */
function nameField(input, problem) {
  input.addEventListener("input", () => {
    const { selectionStart: from, selectionEnd: to } = input;
    const lower = input.value.toLowerCase();
    if (lower !== input.value) {
      input.value = lower;
      input.setSelectionRange(from, to);
    }
    fieldProblem(input, problem, null);
  });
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
    await loadRadios();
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

/** The paired Radios, and each live Channel's Members (#280). A failure here leaves the Channels working. */
async function loadRadios() {
  try {
    radios = await api.radios();
    const live = inOrder(channels).live;
    const lists = await Promise.all(live.map((c) => api.members(c.ref)));
    members = new Map(live.map((c, i) => [c.ref, lists[i]]));
    radiosProblem = "";
  } catch (e) {
    if (e.status === 401 || e.status === 0) throw e;
    radios = [];
    members = new Map();
    radiosProblem = `Couldn't load the Radios. ${e.message}`;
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
  const what = changeParts(e).map((p) =>
    typeof p === "string" ? p : p.radio !== undefined ? el("span", { className: "radio-name", textContent: p.radio }) : el("span", { className: "name", textContent: p.name }));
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
      button("Archive", () => act(() => api.archive(c.ref, true), `Archived ${c.name}. It's off every Radio and keeps its Transcripts.`))),
    membersBlock(c));
  return li;
}

/** A Channel's Members (#280): who has it on their wheel, who's on now, and adding or taking one off. */
function membersBlock(c) {
  const list = members.get(c.ref) ?? [];
  const items = list.map((m) =>
    el("li", {},
      el("span", { className: "radio-name", textContent: m.name }),
      el("span", { className: `presence${m.on ? " on" : ""}`, textContent: m.on ? "on now" : "off" }),
      button("Take off", () => act(() => api.takeOff(c.ref, m.ref), `Took ${m.name} off ${c.name}. It's gone from its wheel.`), "btn small", `Take ${m.name} off ${c.name}`)));
  const block = el("div", { className: "members" },
    el("p", { className: "small muted", textContent: membersText(list) }),
    ...(items.length ? [el("ul", { className: "member-list", ariaLabel: `Members of ${c.name}` }, ...items)] : []));
  const addable = notMembers(radios, c.ref);
  if (addable.length) {
    const select = el("select", {}, ...addable.map((r) => el("option", { value: r.ref, textContent: r.name })));
    select.setAttribute("aria-label", `Radio to add to ${c.name}`);
    select.disabled = busy;
    const add = button("Add to Channel", () => {
      const r = radios.find((x) => x.ref === select.value);
      if (r) act(() => api.addMember(c.ref, r.ref), `Added ${r.name} to ${c.name}. It's last on its wheel.`);
    });
    block.append(el("div", { className: "row add-member" }, select, add));
  }
  return block;
}

/** One paired Radio (#280): its name, its wheel, and the Admin's changes. */
function radioItem(r) {
  const li = el("li", {},
    el("div", { className: "head" },
      el("span", { className: "radio-name", textContent: r.name }),
      ...(r.model ? [el("span", { className: "model", textContent: r.model })] : [])),
    el("p", { className: "wheel-text", textContent: wheelText(r, channels) }));
  if (wheelDraft?.ref === r.ref) {
    li.append(wheelEditor(r));
    return li;
  }
  li.append(el("div", { className: "actions" },
    button("Channels…", () => { say(""); wheelDraft = { ref: r.ref, refs: [...r.channels] }; draw(); }, "btn small", `Change ${r.name}'s Channels`),
    button("Rename", () => startRadioRename(li, r), "btn small", `Rename ${r.name}`),
    button("Remove…", () => confirmRemove(r), "btn small danger", `Remove ${r.name}`)));
  return li;
}

/** The Channels on a Radio's wheel, in order, to tick and move; then the Account's other Channels. */
function wheelEditor(r) {
  const refs = wheelDraft.refs;
  const on = wheel({ channels: refs }, channels);
  const off = inOrder(channels).live.filter((c) => !refs.includes(c.ref));
  const tick = (c, checked) => {
    const box = el("input", { type: "checkbox", checked });
    box.onchange = () => { wheelDraft.refs = wheelToggled(wheelDraft.refs, c.ref, box.checked); draw(); };
    return el("label", { className: "tick" }, box, el("span", { className: "name", textContent: c.name }), ...(c.archived ? [el("span", { className: "small muted", textContent: " (archived)" })] : []));
  };
  const move = (c, step, text, i) => {
    const b = button(text, () => { wheelDraft.refs = wheelMoved(wheelDraft.refs, c.ref, step) ?? wheelDraft.refs; draw(); }, "btn small icon-only", `Move ${c.name} ${step < 0 ? "up" : "down"}`);
    b.disabled = busy || (step < 0 ? i === 0 : i === on.length - 1);
    return b;
  };
  const form = el("form", { className: "wheel-editor" },
    el("p", { className: "small muted", textContent: on.length ? "Its wheel, in order. It starts on the first." : "On no Channels: it will show its pairing screen." }),
    el("ol", { className: "wheel" }, ...on.map((c, i) => el("li", {}, el("span", { className: "pos", textContent: `${i + 1}.` }), tick(c, true), move(c, -1, "↑", i), move(c, +1, "↓", i)))),
    ...(off.length ? [el("p", { className: "small muted", textContent: "Tick to add, last on its wheel:" }), el("ul", { className: "wheel off" }, ...off.map((c) => el("li", {}, tick(c, false))))] : []),
    el("div", { className: "row" },
      el("button", { type: "submit", className: "btn small primary", textContent: "Save", disabled: busy }),
      button("Cancel", () => { wheelDraft = null; say(""); draw(); })));
  form.onsubmit = (e) => {
    e.preventDefault();
    const refsNow = wheelDraft.refs;
    wheelDraft = null;
    act(() => api.setRadioChannels(r.ref, refsNow), `Saved ${r.name}'s Channels. It hears about it at once.`);
  };
  return form;
}

function startRadioRename(li, r) {
  say("");
  const input = el("input", { value: r.name, maxLength: 64, autocomplete: "off", spellcheck: false, className: "radio-input" });
  const problemEl = el("p", { id: `rename-radio-problem-${r.ref}`, className: "problem", hidden: true });
  input.setAttribute("aria-label", `New name for ${r.name}`);
  input.setAttribute("aria-describedby", problemEl.id);
  input.addEventListener("input", () => fieldProblem(input, problemEl, null));
  const form = el("form", { className: "rename" }, input,
    el("button", { type: "submit", className: "btn small primary", textContent: "Save" }),
    button("Cancel", () => { say(""); draw(); }),
    problemEl);
  form.onsubmit = (e) => {
    e.preventDefault();
    const name = input.value.trim();
    if (name === r.name) return draw();
    const problem = radioNameProblem(name);
    fieldProblem(input, problemEl, problem);
    if (problem) return input.focus();
    act(() => api.renameRadio(r.ref, name), `Renamed ${r.name} to ${name}. It joins its Channels by that name now.`);
  };
  li.querySelector(".head").replaceWith(form);
  input.focus();
  input.select();
}

function confirmRemove(r) {
  say("");
  confirm(removeRadioWarning(r.name), "Remove", () => act(() => api.removeRadio(r.ref), `Removed ${r.name}. It's back on its pairing screen.`));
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
  const problemEl = el("p", { id: `rename-problem-${c.ref}`, className: "problem", hidden: true });
  input.setAttribute("aria-label", `New name for ${c.name}`);
  input.setAttribute("aria-describedby", problemEl.id);
  nameField(input, problemEl);
  const form = el("form", { className: "rename" }, input,
    el("button", { type: "submit", className: "btn small primary", textContent: "Save" }),
    button("Cancel", () => { say(""); draw(); }),
    problemEl);
  form.onsubmit = (e) => {
    e.preventDefault();
    const name = asName(input.value);
    if (name === c.name) return draw();
    const problem = nameProblem(name);
    fieldProblem(input, problemEl, problem);
    if (problem) return input.focus();
    act(() => api.rename(c.ref, name), `Renamed ${c.name} to ${name}. Its Transcripts and Radios stay with it.`);
  };
  li.querySelector(".head").replaceWith(form);
  input.focus();
  input.select();
}

function confirmDelete(c) {
  say("");
  confirm(deleteWarning(c.name), "Delete", () => act(() => api.remove(c.ref), `Deleted ${c.name} and its Transcripts.`));
}

/** Asks before something that can't be undone: `text`, and `go` on the button that does it. */
function confirm(text, go, then) {
  const d = $("confirm");
  $("confirm-text").textContent = text;
  $("confirm-go").textContent = go;
  d.returnValue = "";
  d.onclose = () => {
    if (d.returnValue === "delete") then();
  };
  d.showModal();
}

function draw() {
  const { live, archived } = inOrder(channels);
  $("live").replaceChildren(...live.map((c, i) => liveItem(c, i, live.length)));
  $("archived").replaceChildren(...archived.map(archivedItem));
  $("radios").replaceChildren(...radios.map(radioItem));
  const noRadios = $("none-radios");
  noRadios.textContent = radiosProblem || "No Radios yet. A Radio is added with the Pairing code it shows.";
  noRadios.hidden = !loaded || (radios.length > 0 && !radiosProblem);
  $("none").hidden = !loaded || live.length > 0;
  $("none-archived").hidden = !loaded || archived.length > 0;
  $("tab-archived").textContent = archivedLabel(archived.length);
  for (const b of $("add").querySelectorAll("button")) b.disabled = busy;
}

$("add").onsubmit = (e) => {
  e.preventDefault();
  const input = $("new-name");
  const name = asName(input.value);
  const problem = nameProblem(name);
  fieldProblem(input, $("new-name-problem"), problem);
  if (problem) return input.focus();
  act(async () => {
    await api.create(name);
    input.value = "";
  }, `Added ${name}.`);
};

/** Shows one tab's part (#253) and keeps it in the hash, so a reload or a link opens it. */
function showTab(tab, focus = false) {
  for (const t of TABS) {
    const on = t === tab;
    const b = $(`tab-${t}`);
    b.setAttribute("aria-selected", String(on));
    b.tabIndex = on ? 0 : -1;
    $(`panel-${t}`).hidden = !on;
    if (on && focus) b.focus();
  }
  if (location.hash !== `#${tab}`) history.replaceState(null, "", `#${tab}`);
}

for (const t of TABS) {
  const b = $(`tab-${t}`);
  b.onclick = () => showTab(t);
  b.onkeydown = (e) => {
    const next = tabAfterKey(t, e.key);
    if (!next) return;
    e.preventDefault();
    showTab(next, true);
  };
}
addEventListener("hashchange", () => showTab(tabFromHash(location.hash)));
showTab(tabFromHash(location.hash));

nameField($("new-name"), $("new-name-problem"));
act(() => api.list());
