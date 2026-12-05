// The Portal's Beta area page (#331, #332): draws the Applications, filtered, one in full
// with its notes, and the Steward record, and wires a Steward's notes and decisions. The
// logic is in beta.js, where the tests can reach it.
import { betaApi, statusText, placeText, groupText, emptyText, recordText } from "./beta.js?v=333-invite";
import { filtered, statusChoices, countryChoices, answerRows, decisions, decisionText, decidedText, noteProblem, idFromHash } from "./beta.js?v=333-invite";
import { inviteActions, inviteActionText, inviteStateText, invitedText, revokedText, revokeInviteWarning, INVITED_NOTE } from "./beta.js?v=333-invite";
import { whenText } from "./portal.js?v=333-invite";

const api = betaApi();
const $ = (id) => document.getElementById(id);
const locale = navigator.language || "en-NZ";
let all = []; // every Application, newest first
let open = null; // the Application open in full, with its notes
let busy = false;
let sent = null; // the Invite just sent or resent (#333): {id, text, link}, its Application's, shown while that's open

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

const badge = (status) => {
  const b = el("span", { className: "role", textContent: statusText(status) });
  b.dataset.status = status;
  return b;
};

function applicationItem(a) {
  return el("li", {},
    el("div", { className: "head" },
      el("a", { className: "radio-name", href: `#${a.id}`, textContent: a.name }),
      badge(a.status)),
    el("p", { className: "email" }, a.email),
    el("p", {}, `${groupText(a)}, in ${placeText(a, locale)}`),
    el("p", { className: "small muted" }, "Applied ", time(a.made)));
}

function recordItem(e, names) {
  return el("li", {},
    el("div", { className: "meta" }, time(e.at)),
    el("div", { className: "what", textContent: recordText(e, names) }));
}

/** Fills a filter's choices, keeping what was chosen if it's still there. */
function fill(select, choices) {
  const was = select.value;
  select.replaceChildren(...choices.map((c) => el("option", { value: c.value, textContent: c.text })));
  select.value = choices.some((c) => c.value === was) ? was : "";
}

function drawList() {
  fill($("filter-status"), statusChoices(all));
  fill($("filter-country"), countryChoices(all, locale));
  const shown = filtered(all, { status: $("filter-status").value, country: $("filter-country").value });
  $("applications").replaceChildren(...shown.map(applicationItem));
  setNote("none", emptyText(all, shown));
}

async function loadRecord() {
  const names = new Map(all.map((a) => [a.id, `${a.name}'s Application`]));
  try {
    const record = await api.record(50);
    $("record").replaceChildren(...record.map((e) => recordItem(e, names)));
    setNote("record-note", record.length ? "" : "Nothing yet.");
  } catch (e) {
    setNote("record-note", `Couldn't load the Steward record. ${e.message}`);
  }
}

function drawDetail() {
  const a = open;
  $("detail-title").textContent = a.name;
  $("detail-status").replaceWith(Object.assign(badge(a.status), { id: "detail-status" }));
  $("detail-when").replaceChildren("Applied ", time(a.made), ...(a.changed !== a.made ? [`. ${statusText(a.status)} `, time(a.changed)] : []));
  $("answers").replaceChildren(...answerRows(a, locale).flatMap(([k, v]) => [el("dt", { textContent: k }), el("dd", { textContent: v })]));
  $("decide").replaceChildren(...decisions(a.status).map((s) => {
    const b = el("button", { type: "button", className: s === "approved" ? "btn primary" : "btn", textContent: decisionText(s), disabled: busy });
    b.onclick = () => act(() => api.decide(a.id, s), decidedText);
    return b;
  }));
  drawInvite();
  $("notes").replaceChildren(...a.notes.map((n) => el("li", {},
    el("div", { className: "meta" }, time(n.at), el("span", { className: "by", textContent: n.by })),
    el("div", { className: "what note-text", textContent: n.text }))));
  $("no-notes").hidden = a.notes.length > 0;
}

/** The Invite controls (#333): where its Invite is; invite, resend or revoke; and a link just sent, to copy. */
function drawInvite() {
  const a = open;
  const actions = inviteActions(a);
  $("invite-box").hidden = !a.invite && actions.length === 0;
  const state = a.invite ? inviteStateText(a.invite) : "Invite them to start their own Account, as its Owner. The Invite is emailed to them, and works once, within 7 days.";
  $("invite-state").textContent = a.status === "invited" && actions.length ? `${state} ${INVITED_NOTE}` : state;
  $("invite-actions").replaceChildren(...actions.map((action) => {
    const b = el("button", { type: "button", className: { invite: "btn primary", resend: "btn", revoke: "btn danger" }[action], textContent: inviteActionText(action), disabled: busy });
    b.onclick = () => {
      if (action === "revoke") {
        if (!confirm(revokeInviteWarning(a))) return;
        sent = null;
        return act(() => api.revokeInvite(a.id), () => revokedText(a));
      }
      act(async () => {
        const got = await (action === "invite" ? api.invite(a.id) : api.resend(a.id));
        sent = { id: a.id, text: invitedText(got, action === "resend"), link: got.link };
      });
    };
    return b;
  }));
  const shown = sent?.id === a.id;
  $("invite-made").hidden = !shown;
  if (shown) {
    $("invite-made-text").textContent = sent.text;
    $("invite-link").value = sent.link;
  }
}

$("copy-link").onclick = async () => {
  const link = $("invite-link");
  try {
    await navigator.clipboard.writeText(link.value);
    say("Copied the Invite's link.");
  } catch {
    link.select(); // the browser wouldn't copy: selected, for the Steward to copy
    say("Select the link and copy it.");
  }
};

/** Runs a Steward's change, then reloads what it touched. `done(app)` gives the words for it. */
async function act(change, done) {
  if (busy || !open) return;
  busy = true;
  drawDetail();
  try {
    const got = await change();
    open = await api.application(open.id);
    say(done ? done(got) : "");
    await loadAll();
  } catch (e) {
    say(e.message, true);
  } finally {
    busy = false;
    if (open) drawDetail();
  }
}

/** Shows the list, or the Application the hash names. */
async function route() {
  const id = idFromHash(location.hash);
  if (!id) {
    open = null;
    $("detail").hidden = true;
    $("list-view").hidden = false;
    return;
  }
  try {
    open = await api.application(id);
  } catch (e) {
    say(e.message, true);
    history.replaceState(null, "", location.pathname + location.search);
    return route();
  }
  $("note-text").value = "";
  $("note-problem").hidden = true;
  drawDetail();
  $("list-view").hidden = true;
  $("detail").hidden = false;
  $("detail").focus();
}

async function loadAll() {
  all = await api.applications();
  drawList();
  await loadRecord();
}

$("filter-status").onchange = drawList;
$("filter-country").onchange = drawList;
$("back").onclick = (e) => {
  e.preventDefault();
  say("");
  history.pushState(null, "", location.pathname + location.search);
  route();
};
addEventListener("hashchange", () => { say(""); route(); });

$("note").onsubmit = (e) => {
  e.preventDefault();
  const text = $("note-text").value;
  const problem = noteProblem(text);
  setNote("note-problem", problem ?? "");
  if (problem) return $("note-text").focus();
  act(async () => {
    await api.note(open.id, text.trim());
    $("note-text").value = "";
  }, () => "Note added.");
};

async function start() {
  try {
    await loadAll();
  } catch (e) {
    return say(e.message, true);
  }
  $("steward").hidden = false;
  await route();
}

start();
