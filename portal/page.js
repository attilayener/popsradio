// The Portal page (#205): draws the Account's Channels and wires the Admin's actions to
// the admin API. The logic is in portal.js, where the tests can reach it.
import { portalApi, asName, nameProblem, talkLink, inOrder, moved, deleteWarning } from "./portal.js?v=337-roles";
import { changeParts, adminText, whenText, moreLimit, CHANGES_FIRST } from "./portal.js?v=337-roles";
import { TABS, tabFromHash, tabAfterKey, archivedLabel } from "./portal.js?v=337-roles";
import { ACCOUNT_KEY, chooseAccount, switcherOptions, accountLabel, roleText, canManage, noRoleNote } from "./portal.js?v=337-roles";

let accounts = []; // the Person's Accounts, with their role in each (#337)
let current = null; // the chosen Account's id, which every call names
const api = portalApi(undefined, () => current);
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
    return p.person !== undefined ? el("span", { className: "person", textContent: p.person }) : el("span", { className: "name", textContent: p.name });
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
  act(() => api.list());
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
  openAccount();
}
start();
