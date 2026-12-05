// The Portal page (#205): draws the Account's Channels and wires the Admin's actions to
// the admin API. The logic is in portal.js, where the tests can reach it.
import { portalApi, asName, nameProblem, talkLink, inOrder, moved, deleteWarning } from "./portal.js?v=280-edit";
import { changeParts, adminText, whenText, moreLimit, CHANGES_FIRST } from "./portal.js?v=280-edit";
import { TABS, tabFromHash, tabAfterKey, archivedLabel } from "./portal.js?v=280-edit";
import { ACCOUNT_KEY, chooseAccount, switcherOptions, accountLabel, roleText, canManage, noRoleNote } from "./portal.js?v=280-edit";
import { asCode, codeProblem, radioNameProblem, foundText, tickedInOrder, radioChannelsText, removeWarning } from "./portal.js?v=280-edit";
import { notMembers, membersText, channelsEditorNote } from "./portal.js?v=280-edit";

let accounts = []; // the Person's Accounts, with their role in each (#337)
let current = null; // the chosen Account's id, which every call names
const api = portalApi(undefined, () => current);
const $ = (id) => document.getElementById(id);
let channels = [];
let radios = []; // the paired Radios (#206)
let radiosLoaded = false;
let pairing = null; // the code being added, once looked up
let members = new Map(); // each live Channel's ref -> its Members, each {ref, name, model, on} (#280)
let editing = null; // the Radio whose Channels are being changed: {ref, ticked: Set of refs} (#280)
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
    loaded = true;
    say(done ?? "");
  } catch (e) {
    say(e.message, true);
  } finally {
    busy = false;
    draw();
    loadChanges(); // the change just made, or anyone else's
    loadRadios(); // a Channel's new name, or a Radio added
  }
}

/** The recent changes (#253), newest first, from GET /portal/api/changes. */
async function loadChanges() {
  const note = $("changes-note");
  const asked = current;
  try {
    const list = await api.changes(changesLimit);
    if (asked !== current) return; // another Account was chosen meanwhile: its own call draws it
    changesGot = list.length;
    $("changes").replaceChildren(...list.map(changeItem));
    note.textContent = list.length ? "" : "No changes yet.";
  } catch (e) {
    if (asked !== current) return;
    changesGot = 0;
    note.textContent = `Couldn't load the recent changes. ${e.message}`;
  }
  note.hidden = !note.textContent;
  $("more-changes").hidden = moreLimit(changesLimit, changesGot) === null;
}

function changeItem(e) {
  const what = changeParts(e).map((p) => {
    if (typeof p === "string") return p;
    if (p.person !== undefined) return el("span", { className: "person", textContent: p.person });
    if (p.radio !== undefined) return el("span", { className: "radio-name", textContent: p.radio });
    return el("span", { className: "name", textContent: p.name });
  });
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

/** A Channel's Members (#280): the Radios with it, who's on now, and adding or taking one off. */
function membersBlock(c) {
  const list = members.get(c.ref) ?? [];
  const block = el("div", { className: "members" }, el("p", { className: "small muted", textContent: membersText(list) }));
  if (list.length) {
    const ul = el("ul", { className: "member-list" },
      ...list.map((m) => el("li", {},
        el("span", { className: "radio-name", textContent: m.name }),
        el("span", { className: `presence${m.on ? " on" : ""}`, textContent: m.on ? "on now" : "not on now" }),
        button("Take off", () => act(() => api.takeOff(c.ref, m.ref), `Took ${m.name} off ${c.name}. It hears about it at once.`), "btn small", `Take ${m.name} off ${c.name}`))));
    ul.setAttribute("aria-label", `Radios with ${c.name}`);
    block.append(ul);
  }
  const addable = notMembers(radios, c.ref);
  if (addable.length) {
    const select = el("select", { disabled: busy }, ...addable.map((r) => el("option", { value: r.ref, textContent: r.name })));
    select.setAttribute("aria-label", `Radio to add to ${c.name}`);
    const add = button("Add to Channel", () => {
      const r = radios.find((x) => x.ref === select.value);
      if (r) act(() => api.addMember(c.ref, r.ref), `Added ${r.name} to ${c.name}. It hears about it at once.`);
    });
    block.append(el("div", { className: "row add-member" }, select, add));
  }
  return block;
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
  const d = $("confirm");
  $("confirm-text").textContent = deleteWarning(c.name);
  $("confirm-yes").textContent = "Delete";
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
  $("none-archived").hidden = !loaded || archived.length > 0;
  $("tab-archived").textContent = archivedLabel(archived.length);
  for (const b of $("add").querySelectorAll("button")) b.disabled = busy;
  $("account").disabled = busy; // one Account's change finishes before another is chosen
  drawRadios();
}

// Radios (#206): add one by its Pairing code, list them, remove one.

async function loadRadios() {
  const asked = current;
  try {
    const list = await api.radios();
    // Each live Channel's Members (#280), for the Channels tab.
    const live = inOrder(channels).live;
    const lists = await Promise.all(live.map((c) => api.members(c.ref)));
    if (asked !== current) return; // another Account was chosen meanwhile: its own call draws it
    radios = list;
    members = new Map(live.map((c, i) => [c.ref, lists[i]]));
    radiosLoaded = true;
  } catch (e) {
    if (asked !== current) return;
    if (radiosLoaded) say(e.message, true);
  }
  draw();
}

function radioItem(r) {
  const when = el("time", { dateTime: r.addedAt, textContent: whenText(r.addedAt) });
  const li = el("li", {},
    el("div", { className: "head" },
      el("span", { className: "radio-name", textContent: r.name }),
      el("span", { className: "model", textContent: r.model ?? "" })),
    el("p", { className: "on" }, el("span", { className: "muted", textContent: "Channels: " }), radioChannelsText(r)),
    el("p", { className: "small muted" }, "Added by ", adminText(r.addedBy), ", ", when));
  if (editing?.ref === r.ref) {
    li.append(channelsEditor(r));
    return li;
  }
  li.append(el("div", { className: "actions" },
    button("Channels…", () => { say(""); editing = { ref: r.ref, ticked: new Set(r.channels.map((c) => c.ref)) }; draw(); }, "btn small", `Change ${r.name}'s Channels`),
    button("Rename", () => startRadioRename(li, r), "btn small", `Rename ${r.name}`),
    button("Remove…", () => confirmRemove(r), "btn small danger", `Remove ${r.name}`)));
  return li;
}

/** The Account's Channels in use, ticked if the Radio has them (#280). */
function channelsEditor(r) {
  const note = el("p", { className: "small muted", textContent: channelsEditorNote(editing.ticked) });
  const ticks = el("div", { className: "ticks" },
    ...inOrder(channels).live.map((c) => {
      const box = el("input", { type: "checkbox", value: c.ref, checked: editing.ticked.has(c.ref) });
      box.onchange = () => {
        if (box.checked) editing.ticked.add(c.ref);
        else editing.ticked.delete(c.ref);
        note.textContent = channelsEditorNote(editing.ticked);
      };
      return el("label", {}, box, c.name);
    }));
  const form = el("form", { className: "channels-editor" },
    el("fieldset", {}, el("legend", { textContent: `${r.name}'s Channels` }), ticks),
    note,
    el("div", { className: "row" },
      el("button", { type: "submit", className: "btn small primary", textContent: "Save", disabled: busy }),
      button("Cancel", () => { editing = null; say(""); draw(); })));
  form.onsubmit = (e) => {
    e.preventDefault();
    const chosen = tickedInOrder(channels, editing.ticked);
    editing = null;
    act(() => api.setRadioChannels(r.ref, chosen), `Saved ${r.name}'s Channels. It hears about it at once.`);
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

function drawRadios() {
  $("radios").replaceChildren(...radios.map(radioItem));
  $("none-radios").hidden = !radiosLoaded || radios.length > 0;
  for (const b of document.querySelectorAll("#pair button, #pair-details button")) b.disabled = busy;
}

function confirmRemove(r) {
  say("");
  const d = $("confirm");
  $("confirm-text").textContent = removeWarning(r.name);
  $("confirm-yes").textContent = "Remove";
  d.returnValue = "";
  d.onclose = () => {
    if (d.returnValue === "delete") act(() => api.removeRadio(r.ref), `Removed ${r.name}. It's back on its pairing screen.`);
  };
  d.showModal();
}

/** Looks a code up, then asks for the Radio's name and Channels. */
async function lookUp(typed) {
  say("");
  const input = $("pair-code");
  const code = asCode(typed);
  const problem = codeProblem(code);
  fieldProblem(input, $("pair-code-problem"), problem);
  if (problem) return input.focus();
  try {
    const found = await api.peekCode(code);
    pairing = code;
    $("pair-found").textContent = foundText(found);
    $("radio-name").value = found.name ?? "";
    const live = inOrder(channels).live;
    $("radio-channels").replaceChildren(...live.map((c) => el("label", {}, el("input", { type: "checkbox", value: c.ref }), c.name)));
    if (!live.length) $("radio-channels").append(el("p", { className: "muted", textContent: "There are no Channels yet. Add one on the Channels tab first." }));
    for (const id of ["radio-name-problem", "radio-channels-problem"]) $(id).hidden = true;
    $("pair-details").hidden = false;
    $("radio-name").focus();
  } catch (e) {
    fieldProblem(input, $("pair-code-problem"), e.message);
    input.focus();
  }
}

function endPairing() {
  pairing = null;
  $("pair-details").hidden = true;
  $("pair-code").value = "";
}

$("pair").onsubmit = (e) => {
  e.preventDefault();
  lookUp($("pair-code").value);
};

$("pair-code").addEventListener("input", () => fieldProblem($("pair-code"), $("pair-code-problem"), null));
$("pair-cancel").onclick = () => { endPairing(); say(""); };

$("pair-details").onsubmit = (e) => {
  e.preventDefault();
  const nameInput = $("radio-name");
  const name = nameInput.value.trim();
  const nameProblemText = radioNameProblem(name);
  fieldProblem(nameInput, $("radio-name-problem"), nameProblemText);
  const ticked = new Set([...$("radio-channels").querySelectorAll("input:checked")].map((i) => i.value));
  const chosen = tickedInOrder(channels, ticked);
  const channelsProblem = chosen.length ? null : "Tick at least one Channel.";
  $("radio-channels-problem").textContent = channelsProblem ?? "";
  $("radio-channels-problem").hidden = !channelsProblem;
  if (nameProblemText) return nameInput.focus();
  if (channelsProblem) return;
  const code = pairing;
  act(async () => {
    await api.addRadio(code, name, chosen);
    endPairing();
  }, `Added ${name}. It goes to its first Channel within a few seconds.`);
};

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

// The Account switcher (#337).

/** The browser's saved choice, if it lets the page keep one. */
const saved = {
  get: () => { try { return localStorage.getItem(ACCOUNT_KEY); } catch { return null; } },
  set: (id) => { try { localStorage.setItem(ACCOUNT_KEY, id); } catch { /* not kept: the first Account next time */ } },
};

/** Shows the chosen Account: its Channels for an Owner or Admin, or a note for a Person with no role. */
function openAccount() {
  const i = accounts.findIndex((a) => a.account === current);
  const a = accounts[i];
  $("account-bar").hidden = !a;
  $("manage").hidden = true;
  $("no-role").hidden = true;
  channels = [];
  loaded = false;
  radios = [];
  radiosLoaded = false;
  members = new Map();
  editing = null;
  changesLimit = CHANGES_FIRST;
  draw();
  $("changes").replaceChildren();
  if (!a) return say("You aren't in an Account yet. Ask an Owner or Admin of one to add you.");
  saved.set(a.account);
  $("account-only").textContent = accountLabel(a, i);
  $("role").textContent = roleText(a.role);
  $("role").dataset.role = a.role;
  if (!canManage(a.role)) {
    $("no-role").textContent = noRoleNote(accountLabel(a, i));
    $("no-role").hidden = false;
    return say("");
  }
  $("manage").hidden = false;
  return act(() => api.list());
}

$("account").onchange = (e) => {
  current = e.target.value;
  say("");
  openAccount();
};

async function start() {
  try {
    accounts = (await api.accounts()).list;
  } catch (e) {
    return say(e.message, true);
  }
  current = chooseAccount(accounts, saved.get());
  const several = accounts.length > 1;
  $("account").hidden = !several;
  $("account-only").hidden = several;
  $("account-label").htmlFor = several ? "account" : "";
  $("account").replaceChildren(...switcherOptions(accounts).map((o) => el("option", { value: o.value, textContent: o.text, selected: o.value === current })));
  await openAccount();
  if (fromQr) lookUp(fromQr);
}

// The QR code on a Radio's screen opens /portal/add?code=…, which comes here with the code.
const fromQr = new URLSearchParams(location.search).get("code");
if (fromQr) {
  history.replaceState(null, "", `${location.pathname}#radios`);
  showTab("radios");
  $("pair-code").value = fromQr;
}
start();
