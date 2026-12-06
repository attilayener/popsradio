// The Portal page (#205): draws the Account's Channels and wires the Admin's actions to
// the admin API. The logic is in portal.js, where the tests can reach it.
import { portalApi, asName, nameProblem, talkLink, inOrder, moved, deleteWarning } from "./portal.js?v=491-sign-in";
import { changeParts, adminText, whenText, moreLimit, CHANGES_FIRST } from "./portal.js?v=491-sign-in";
import { TABS, tabFromHash, tabAfterKey, archivedTitle, opensArchived } from "./portal.js?v=491-sign-in";
import { ACCOUNT_KEY, chooseAccount, switcherOptions, accountLabel, roleText, canManage, noRoleNote } from "./portal.js?v=491-sign-in";
import { asCode, codeProblem, radioNameProblem, foundText, tickedInOrder, radioChannelsText, removeWarning } from "./portal.js?v=491-sign-in";
import { notMembers, membersText, channelsEditorNote } from "./portal.js?v=491-sign-in";
import { rolesToGive, roleChoice, emailProblem, channelsText, peopleInOrder, inviteMadeText, expiresText, revokeWarning } from "./portal.js?v=491-sign-in";
import { inviteFromUrl, withoutInvite, acceptedText, roleSetText, newAccountInvite } from "./portal.js?v=491-sign-in";
import { mayRemove, removePersonWarning, myAccounts, myChannelsNote, myRadiosNote, signOutWarning } from "./portal.js?v=491-sign-in";
import { linkExtra, linkedText, editsOwnChannels, linkChoices, linkConfirmText } from "./portal.js?v=491-sign-in";
import { quotaText, deletionConfirmLabel, deletionProblem, deleteAccountWarning, deletingText } from "./portal.js?v=491-sign-in";
import { signInState, signInTrouble, stillSettingUp, addedText } from "./portal.js?v=491-sign-in";
import { defaultRegion, accountNameProblem, startedText } from "./start.js?v=491-sign-in";
import { regionChoices, regionNote, regionLine, regionChangeNote, regionChangedText } from "./region.js?v=491-sign-in";
import { regionText, channelRegionLine, newChannelChoices, newChannelRegionNote, moveChoices, moveWarning } from "./region.js?v=491-sign-in";

let accounts = []; // the Person's Accounts, with their role in each (#337)
let current = null; // the chosen Account's id, which every call names
const api = portalApi(undefined, () => current);
const $ = (id) => document.getElementById(id);
let channels = [];
let radios = []; // the paired Radios (#206)
let radiosLoaded = false;
let pairing = null; // the code being added, once looked up
let members = new Map(); // each live Channel's ref -> its Members, each {ref, name, model, person, on} (#280, #340)
let editing = null; // the Radio whose Channels are being changed: {ref, ticked: Set of refs} (#280)
let linking = null; // a link waiting for the Admin to confirm the Channels it gives: {ref, who, extra} (#340)
let editingPerson = null; // the Person whose Channels are being changed: {who, ticked: Set of refs} (#340)
let busy = false;
let loaded = false;
let changesLimit = CHANGES_FIRST; // how many recent changes to show (#253)
let changesGot = 0;
let people = []; // the Account's Persons (#338)
let invitedToStart = false; // the page was opened by an Invite to start a new Account (#333)
let invites = []; // its pending Invites
let signIn = null; // whether they can sign in yet (#491): {on, failed, waiting}, or null while not known
let signInLater = null; // the timer that looks again while someone waits (#491)
let who = ""; // the signed-in Person's email
let accountRegion = null; // the open Account's region (#344): new Channels' default (#414)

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
  const where = channelRegionLine(c.region); // where its Channel object was made (#414)
  const li = el("li", {},
    head,
    ...(where ? [el("p", { className: "small muted channel-region", textContent: where })] : []),
    el("a", { className: "link", href: link, textContent: link }),
    el("div", { className: "actions" },
      Object.assign(button("↑", () => act(() => api.reorder(moved(channels, c.ref, -1)), `Moved ${c.name} up.`), "btn small icon-only", `Move ${c.name} up`), { disabled: busy || i === 0 }),
      Object.assign(button("↓", () => act(() => api.reorder(moved(channels, c.ref, +1)), `Moved ${c.name} down.`), "btn small icon-only", `Move ${c.name} down`), { disabled: busy || i === count - 1 }),
      button("Rename", () => startRename(li, c)),
      ...(c.region ? [button("Move…", () => startMove(li, c), "btn small", `Move ${c.name} to another region`)] : []),
      button("Archive", () => act(() => api.archive(c.ref, true), `Archived ${c.name}. It's off every Radio and keeps its Transcripts.`))),
    membersBlock(c));
  return li;
}

/** Moving a Channel to another region (#415): pick the region, then confirm, since it goes off the air for a moment. */
function startMove(li, c) {
  say("");
  const select = el("select", {}, ...optionsOf(moveChoices(c.region, accountRegion)));
  select.setAttribute("aria-label", `Region to move ${c.name} to`);
  const form = el("form", { className: "row move" },
    select,
    el("button", { type: "submit", className: "btn small primary", textContent: "Move…" }),
    button("Cancel", () => { say(""); draw(); }));
  form.onsubmit = (e) => {
    e.preventDefault();
    const to = select.value;
    confirm(moveWarning(c.name, c.region, to), "Move", () =>
      act(() => api.move(c.ref, to), `Moved ${c.name} to ${regionText(to)}. Its Radios are back on it within a few seconds.`));
  };
  li.querySelector(".actions").replaceWith(form);
  select.focus();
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
        // A linked Radio (#340) has its Person's Channels: changed on the People tab, not here.
        m.person
          ? el("span", { className: "small muted", textContent: `Follows ${m.person}'s Channels` })
          : button("Take off", () => act(() => api.takeOff(c.ref, m.ref), `Took ${m.name} off ${c.name}. It hears about it at once.`), "btn small", `Take ${m.name} off ${c.name}`))));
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

/** Asks before something that can't be undone; `then` runs if the Person says yes. */
function confirm(text, yes, then) {
  say("");
  const d = $("confirm");
  $("confirm-text").textContent = text;
  $("confirm-yes").textContent = yes;
  d.returnValue = "";
  d.onclose = () => {
    if (d.returnValue === "delete") then();
  };
  d.showModal();
}

function confirmDelete(c) {
  confirm(deleteWarning(c.name), "Delete", () => act(() => api.remove(c.ref), `Deleted ${c.name} and its Transcripts.`));
}

// The People tab (#338).

/** The chosen Account's role for the signed-in Person. */
const myRole = () => accounts.find((a) => a.account === current)?.role ?? "none";

/** The Account's Persons and pending Invites, from the service. */
async function loadPeople() {
  const asked = current;
  try {
    // The sign-in status (#491) is a nicety: without it, the list just doesn't say.
    const [p, i, s] = await Promise.all([api.people(), api.invites(), api.signIn().catch(() => null)]);
    if (asked !== current) return;
    [people, invites, signIn] = [p, i, s];
  } catch (e) {
    if (asked !== current) return;
    say(`Couldn't load the Account's people. ${e.message}`, true);
  }
  draw(); // the People tab, and the Persons a Radio can be linked to (#340)
  watchSignIn();
}

/** While someone's sign-in is being set up (#491), looks again every 10 s, and redraws the People tab. */
function watchSignIn() {
  clearTimeout(signInLater);
  signInLater = null;
  if (!stillSettingUp(signIn)) return;
  const asked = current;
  const timer = setTimeout(async () => {
    const s = await api.signIn().catch(() => signIn); // a blip keeps what was known
    if (asked !== current || signInLater !== timer) return; // another Account, or looked again meanwhile
    signIn = s;
    if (!busy) drawPeople();
    watchSignIn();
  }, 10_000);
  signInLater = timer;
}

/** A Person's or an Invite's sign-in, as a line (#491), or nothing while it isn't known. */
function signInLine(email) {
  const state = signInState(email, signIn);
  if (!state) return [];
  const line = el("div", { className: "sign-in small", textContent: state.text });
  line.dataset.state = state.key;
  return [line];
}

/** After a failed sync that someone here waits on (#491): says so, with an Owner's "Try again". */
function drawSignInTrouble() {
  const trouble = signInTrouble(signIn, myRole());
  $("sign-in-trouble").hidden = !trouble;
  if (!trouble) return;
  $("sign-in-trouble-text").textContent = trouble.text;
  $("sign-in-retry").hidden = !trouble.retry;
  $("sign-in-retry").disabled = busy;
}

$("sign-in-retry").onclick = () => actPeople(async () => {
  signIn = await api.retrySignIn();
}, "Trying again now. It can take a minute.");

/** Runs one change to the Account's people, then draws what the service now says. */
async function actPeople(change, done) {
  if (busy) return;
  busy = true;
  draw();
  try {
    await change();
    say(done ?? "");
  } catch (e) {
    say(e.message, true);
  } finally {
    busy = false;
    await loadPeople();
    draw();
    loadChanges();
  }
}

/** The role chosen in the form; with one to give, that one. */
function chosenRole() {
  return $("person-roles").querySelector("input:checked")?.value ?? "none";
}

/** The form's role choices and Channel boxes, keeping what's already ticked. */
function drawBring() {
  const roles = rolesToGive(myRole());
  const was = chosenRole();
  $("person-roles").replaceChildren(...roles.map((r) => {
    const input = el("input", { type: "radio", name: "role", value: r, checked: r === (roles.includes(was) ? was : "none"), disabled: busy });
    input.onchange = drawBring;
    return el("label", { className: "choice" }, input, ` ${roleChoice(r)}`);
  }));
  $("person-role").hidden = roles.length < 2; // an Admin gives no role only: nothing to choose
  const ticked = new Set([...$("person-channel-list").querySelectorAll("input:checked")].map((i) => i.value));
  const live = inOrder(channels).live;
  $("person-channel-list").replaceChildren(...live.map((c) =>
    el("label", { className: "choice" }, el("input", { type: "checkbox", value: c.ref, checked: ticked.has(c.ref), disabled: busy }), " ", el("span", { className: "name", textContent: c.name }))));
  $("person-no-channels").hidden = live.length > 0;
  $("person-channels").hidden = chosenRole() !== "none"; // Owners and Admins have every Channel
  for (const b of $("bring").querySelectorAll("button")) b.disabled = busy;
}

function roleBadge(role) {
  const badge = el("span", { className: "role", textContent: roleText(role) });
  badge.dataset.role = role;
  return badge;
}

function personItem(p) {
  const mine = p.who === who;
  // "(you)" sits beside the email, so a long email's ellipsis (#420) doesn't hide it.
  const head = el("div", { className: "head" }, el("span", { className: "email", textContent: p.who, title: p.who }),
    ...(mine ? [el("span", { className: "you", textContent: "(you)" })] : []));
  if (myRole() === "owner") {
    const select = el("select", { disabled: busy }, ...["owner", "admin", "none"].map((r) => el("option", { value: r, textContent: roleText(r), selected: r === p.role })));
    select.setAttribute("aria-label", `Role for ${p.who}`);
    select.onchange = () => actPeople(() => api.setRole(p.who, select.value), roleSetText(p.who, select.value));
    head.append(select);
  } else {
    head.append(roleBadge(p.role));
  }
  const li = el("li", {}, head, ...signInLine(p.who), el("div", { className: "small muted", textContent: channelsText(p.role, p.channels ?? [], channels) }));
  if (editingPerson?.who === p.who) {
    li.append(personChannelsEditor(p));
    return li;
  }
  const actions = el("div", { className: "actions" });
  // A Person with no role's Channels (#340): their linked Radios follow.
  if (p.role === "none") {
    actions.append(button("Channels…", () => { say(""); editingPerson = { who: p.who, ticked: new Set(p.channels ?? []) }; draw(); }, "btn small", `Change ${p.who}'s Channels`));
  }
  // Removing someone (#339): an Owner anyone else, an Admin a Person with no role.
  if (mayRemove(myRole(), p, who)) {
    actions.append(button("Remove…", () => confirm(removePersonWarning(p.who), "Remove", () => actPeople(() => api.removePerson(p.who), `Removed ${p.who}, and their Radios in this Account.`)), "btn small danger", `Remove ${p.who}`));
  }
  if (actions.children.length) li.append(actions);
  return li;
}

/** A Person with no role's Channels, ticked (#340). Saving changes their linked Radios' lists too. */
function personChannelsEditor(p) {
  const ticks = el("div", { className: "ticks" },
    ...inOrder(channels).live.map((c) => {
      const box = el("input", { type: "checkbox", value: c.ref, checked: editingPerson.ticked.has(c.ref) });
      box.onchange = () => (box.checked ? editingPerson.ticked.add(c.ref) : editingPerson.ticked.delete(c.ref));
      return el("label", {}, box, c.name);
    }));
  const form = el("form", { className: "channels-editor" },
    el("fieldset", {}, el("legend", { textContent: `${p.who}'s Channels` }), ticks),
    el("p", { className: "small muted", textContent: "Radios linked to them follow these Channels at once." }),
    el("div", { className: "row" },
      el("button", { type: "submit", className: "btn small primary", textContent: "Save", disabled: busy }),
      button("Cancel", () => { editingPerson = null; say(""); draw(); })));
  form.onsubmit = (e) => {
    e.preventDefault();
    const chosen = tickedInOrder(channels, editingPerson.ticked);
    editingPerson = null;
    actPeople(() => api.setPersonChannels(p.who, chosen), `Saved ${p.who}'s Channels. Their Radios hear about it at once.`).then(loadRadios);
  };
  return form;
}

function inviteItem(i) {
  const head = el("div", { className: "head" }, el("span", { className: "email", textContent: i.email, title: i.email }));
  head.append(roleBadge(i.role));
  const mayRevoke = rolesToGive(myRole()).includes(i.role);
  const revoke = button("Revoke…", () => confirm(revokeWarning(i.email), "Revoke", () => actPeople(() => api.revoke(i.id), `Revoked the Invite for ${i.email}.`)), "btn small danger");
  revoke.disabled = busy || !mayRevoke;
  return el("li", {}, head, ...signInLine(i.email),
    el("div", { className: "small muted", textContent: `${channelsText(i.role, i.channels, channels)}. ${expiresText(i.expires)}. From ${adminText(i.by)}.` }),
    el("div", { className: "actions" }, revoke));
}

function drawPeople() {
  drawBring();
  drawSignInTrouble();
  $("people-list").replaceChildren(...peopleInOrder(people).map(personItem));
  $("invite-list").replaceChildren(...invites.map(inviteItem));
  $("no-invites").hidden = invites.length > 0;
}

$("bring").onsubmit = (e) => {
  e.preventDefault();
  const input = $("person-email");
  const problem = emailProblem(input.value);
  fieldProblem(input, $("person-email-problem"), problem);
  if (problem) return input.focus();
  const email = input.value.trim().toLowerCase();
  const role = chosenRole();
  const refs = role === "none" ? [...$("person-channel-list").querySelectorAll("input:checked")].map((i) => i.value) : [];
  const clear = () => {
    input.value = "";
    for (const box of $("person-channel-list").querySelectorAll("input")) box.checked = false;
  };
  $("invite-made").hidden = true;
  if (e.submitter?.value === "invite") {
    actPeople(async () => {
      const made = await api.invite(email, role, refs);
      $("invite-made-text").textContent = inviteMadeText(made);
      $("invite-link").value = made.link;
      $("invite-made").hidden = false;
      clear();
    }, "");
  } else {
    let added = null;
    actPeople(async () => {
      added = await api.addPerson(email, role, refs);
      clear();
    }).then(() => added && say(addedText(email, `${location.origin}/portal/`, added.emailed)));
  }
};

$("copy-link").onclick = async () => {
  const link = $("invite-link");
  try {
    await navigator.clipboard.writeText(link.value);
    say("Copied the Invite's link.");
  } catch {
    link.select(); // the browser wouldn't copy: selected, for the Person to copy
    say("Select the link and copy it.");
  }
};

function draw() {
  const { live, archived } = inOrder(channels);
  $("live").replaceChildren(...live.map((c, i) => liveItem(c, i, live.length)));
  $("archived").replaceChildren(...archived.map(archivedItem));
  $("none").hidden = !loaded || live.length > 0;
  const title = archivedTitle(archived.length); // the Archived Channels section (#417): left out with none
  $("archived-section").hidden = !title;
  $("archived-title").textContent = title ?? "";
  for (const b of $("add").querySelectorAll("button")) b.disabled = busy;
  drawPeople();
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
    el("p", { className: "on" }, el("span", { className: "muted", textContent: `${linkedText(r) ?? "Channels"}: ` }), radioChannelsText(r)),
    el("p", { className: "small muted" }, "Added by ", adminText(r.addedBy), ", ", when));
  if (editing?.ref === r.ref) {
    li.append(channelsEditor(r));
    return li;
  }
  // A linked Radio (#340) follows its Person's Channels, so they aren't edited here.
  li.append(el("div", { className: "actions" },
    ...(editsOwnChannels(r) ? [button("Channels…", () => { say(""); editing = { ref: r.ref, ticked: new Set(r.channels.map((c) => c.ref)) }; draw(); }, "btn small", `Change ${r.name}'s Channels`)] : []),
    button("Rename", () => startRadioRename(li, r), "btn small", `Rename ${r.name}`),
    ...(r.person ? [button("Unlink", () => act(() => api.unlinkRadio(r.ref), `Unlinked ${r.name} from ${r.person}. It keeps the Channels it has.`), "btn small", `Unlink ${r.name} from ${r.person}`)] : []),
    button("Remove…", () => confirmRemove(r), "btn small danger", `Remove ${r.name}`)));
  li.append(linking?.ref === r.ref ? linkConfirm(r) : linkRow(r));
  return li;
}

/** Linking the Radio to a Person (#340): pick one, then Link. */
function linkRow(r) {
  const choices = linkChoices(people, r);
  if (!choices.length) return el("span");
  const select = el("select", { disabled: busy }, ...choices.map((p) => el("option", { value: p.who, textContent: p.who })));
  select.setAttribute("aria-label", `Person to link ${r.name} to`);
  return el("div", { className: "row link-person" },
    el("span", { className: "small muted", textContent: r.person ? "Link to someone else:" : "Link to a Person:" }), select,
    button("Link", () => linkTo(r, select.value), "btn small", `Link ${r.name}`));
}

/** Links the Radio; a link that gives the Person Channels asks first. */
async function linkTo(r, person, confirmed = false) {
  if (busy) return;
  let extra = null;
  let linked = false;
  await act(async () => {
    try {
      await api.linkRadio(r.ref, person, confirmed);
      linking = null;
      linked = true;
    } catch (e) {
      extra = linkExtra(e);
      if (!extra) throw e;
    }
  });
  if (extra) {
    linking = { ref: r.ref, who: person, extra };
    draw();
  } else if (linked) {
    say(`Linked ${r.name} to ${person}. It has their Channels now, and hears about it at once.`);
    loadPeople(); // the Person may have been given Channels
  }
}

/** The confirm a link that gives the Person Channels waits on. */
function linkConfirm(r) {
  return el("div", { className: "note link-confirm" },
    el("p", { textContent: linkConfirmText(r.name, linking.who, linking.extra) }),
    el("div", { className: "row" },
      button("Give them and link", () => linkTo(r, linking.who, true), "btn small primary"),
      button("Cancel", () => { linking = null; say(""); draw(); })));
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
  confirm(removeWarning(r.name), "Remove", () => act(() => api.removeRadio(r.ref), `Removed ${r.name}. It's back on its pairing screen.`));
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
  // Its region (#414): the one the form shows, so a change of the Account's meanwhile doesn't move it.
  const chosen = accountRegion ? $("new-region").value : undefined;
  act(async () => {
    await api.create(name, chosen);
    input.value = "";
    drawNewRegion();
  }, chosen && chosen !== accountRegion ? `Added ${name}, in ${regionText(chosen)}.` : `Added ${name}.`);
};

/** Making a Channel (#414): its region menu, the Account's chosen, and what the choice means. */
function drawNewRegion() {
  $("new-region-field").hidden = !accountRegion;
  if (!accountRegion) return;
  const select = $("new-region");
  select.replaceChildren(...optionsOf(newChannelChoices(accountRegion)));
  const note = () => {
    const text = newChannelRegionNote(accountRegion, select.value);
    $("new-region-note").textContent = text ?? "";
    $("new-region-note").hidden = !text;
  };
  select.onchange = note;
  note();
}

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
/** Shows the tab a hash names; an old #archived link (#417) opens Channels with its Archived section open. */
function showHash(hash) {
  if (opensArchived(hash)) $("archived-section").open = true;
  showTab(tabFromHash(hash));
}
addEventListener("hashchange", () => showHash(location.hash));
showHash(location.hash);

nameField($("new-name"), $("new-name-problem"));

// The Account switcher (#337).

/** The browser's saved choice, if it lets the page keep one. */
const saved = {
  get: () => { try { return localStorage.getItem(ACCOUNT_KEY); } catch { return null; } },
  set: (id) => { try { localStorage.setItem(ACCOUNT_KEY, id); } catch { /* not kept: the first Account next time */ } },
};

// My Channels (#339): a Person with no role sees their Accounts, their Channels and their
// Radios, and signs one of their Radios out.

let mine = null; // GET /portal/api/me for the open Account

async function loadMine() {
  const asked = current;
  try {
    const got = await api.me();
    if (asked !== current) return;
    mine = got;
  } catch (e) {
    if (asked !== current) return;
    say(`Couldn't load your Channels. ${e.message}`, true);
  }
  drawMine();
}

function drawMine() {
  $("my-accounts").replaceChildren(...myAccounts(accounts, current).map((a) => {
    const li = el("li", {}, el("span", { className: "account-name", textContent: a.label }), " ", roleBadge(a.role));
    if (a.open) li.append(el("span", { className: "small muted", textContent: " (open)" }));
    else li.append(" ", button("Open", () => { current = a.account; $("account").value = a.account; say(""); openAccount(); }, "btn small", `Open ${a.label}`));
    return li;
  }));
  const chans = mine?.channels ?? [];
  $("my-channels").replaceChildren(...chans.map((c) => {
    const link = talkLink(c.name);
    return el("li", {}, el("div", { className: "head" }, el("span", { className: "name", textContent: c.name })), el("a", { className: "link", href: link, textContent: link }));
  }));
  setNote("my-channels-note", mine ? myChannelsNote(chans) : "");
  const rads = mine?.radios ?? [];
  $("my-radios").replaceChildren(...rads.map((r) => el("li", {},
    el("div", { className: "head" }, el("span", { className: "radio-name", textContent: r.name }), el("span", { className: "model", textContent: r.model ?? "" })),
    el("p", { className: "on" }, el("span", { className: "muted", textContent: "Channels: " }), radioChannelsText(r)),
    el("div", { className: "actions" },
      button("Sign out…", () => confirm(signOutWarning(r.name), "Sign out", () => actMine(() => api.signOut(r.ref), `Signed out ${r.name}. It's back on its pairing screen.`)), "btn small danger", `Sign out ${r.name}`)))));
  setNote("my-radios-note", mine ? myRadiosNote(rads) : "");
}

/** Sets a note's words, hidden when there are none. */
function setNote(id, text) {
  $(id).textContent = text;
  $(id).hidden = !text;
}

async function actMine(change, done) {
  if (busy) return;
  busy = true;
  drawMine();
  try {
    await change();
    say(done ?? "");
  } catch (e) {
    say(e.message, true);
  } finally {
    busy = false;
    await loadMine();
  }
}

/** Shows the chosen Account: its Channels for an Owner or Admin, or My Channels for a Person with no role. */
function openAccount() {
  const i = accounts.findIndex((a) => a.account === current);
  const a = accounts[i];
  $("account-bar").hidden = !a;
  $("manage").hidden = true;
  $("no-role").hidden = true;
  $("quota").hidden = true;
  $("region-bar").hidden = true;
  $("region-form").hidden = true;
  accountRegion = null;
  drawNewRegion();
  $("mine").hidden = true;
  $("deleting").hidden = true;
  $("delete-account").hidden = true;
  mine = null;
  channels = [];
  people = [];
  invites = [];
  signIn = null;
  clearTimeout(signInLater);
  signInLater = null;
  $("invite-made").hidden = true;
  loaded = false;
  radios = [];
  radiosLoaded = false;
  members = new Map();
  editing = null;
  linking = null;
  editingPerson = null;
  changesLimit = CHANGES_FIRST;
  draw();
  $("changes").replaceChildren();
  // Someone invited to start an Account (#333) has none yet, and the Invite says what's next.
  if (!a) return say(invitedToStart ? "" : "You aren't in an Account yet. Ask an Owner or Admin of one to add you.");
  saved.set(a.account);
  $("account-only").textContent = accountLabel(a, i);
  $("role").textContent = roleText(a.role);
  $("role").dataset.role = a.role;
  // Being deleted (#345): when it goes, for everyone; an Owner can cancel. Nothing else in it opens.
  if (a.deleting) {
    $("deleting-text").textContent = deletingText(a.deleting, a.role, navigator.language || "en-NZ");
    $("cancel-deletion").hidden = a.role !== "owner";
    $("cancel-deletion").disabled = false;
    $("deleting").hidden = false;
    return say("");
  }
  if (a.role === "owner") {
    $("delete-account-warning").textContent = deleteAccountWarning(accountLabel(a, i));
    $("delete-confirm-label").textContent = deletionConfirmLabel(a);
    $("delete-confirm").value = "";
    fieldProblem($("delete-confirm"), $("delete-confirm-problem"), null);
    $("delete-account").hidden = false;
  }
  if (!canManage(a.role)) {
    $("no-role").textContent = noRoleNote(accountLabel(a, i));
    $("no-role").hidden = false;
    $("mine").hidden = false;
    drawMine();
    say("");
    return loadMine();
  }
  $("manage").hidden = false;
  loadPeople();
  loadQuota();
  loadRegion(a.role);
  return act(() => api.list());
}

/** Today's use of the quota (#342): one small line, or none if it couldn't be had. */
async function loadQuota() {
  const shown = current;
  try {
    const q = await api.quota();
    if (current !== shown) return;
    $("quota").textContent = quotaText(q);
    $("quota").hidden = false;
  } catch {
    // Only a line: the rest of the page says what's wrong, if anything.
  }
}

// Deleting the Account (#345): the Owner types its name (or id), and it closes for 30 days.
$("delete-account-form").onsubmit = async (e) => {
  e.preventDefault();
  const a = accounts.find((x) => x.account === current);
  const input = $("delete-confirm");
  const problem = deletionProblem(input.value, a);
  fieldProblem(input, $("delete-confirm-problem"), problem);
  if (problem) return input.focus();
  try {
    await api.startDeletion(input.value.trim());
  } catch (err) {
    return fieldProblem(input, $("delete-confirm-problem"), err.message);
  }
  await start(current);
};

$("cancel-deletion").onclick = async () => {
  $("cancel-deletion").disabled = true;
  try {
    await api.cancelDeletion();
  } catch (err) {
    $("cancel-deletion").disabled = false;
    return say(err.message, true);
  }
  await start(current);
  say("Cancelled. The Account is open again, as it was.");
};
/**
 * The Account's region (#344): one line, and for an Owner a way to change it. The line
 * says where the region is really served from, when that differs; so does the change.
 */
async function loadRegion(role) {
  const shown = current;
  try {
    const region = await api.region();
    if (current !== shown || !region) return; // every Account has one; an Account without shows no line
    showRegion(region, role === "owner");
  } catch {
    // Only a line, as the quota's is.
  }
}

/** The region menu's options, `chosen` selected: starting an Account (#336) and changing its region (#344). */
const regionOptions = (chosen) => optionsOf(regionChoices(chosen));
/** A menu's options from region choices ({value, text, selected}): these and making a Channel's (#414). */
function optionsOf(choices) {
  return choices.map((r) => el("option", { value: r.value, textContent: r.text, selected: r.selected }));
}

function showRegion(region, owner) {
  accountRegion = region;
  drawNewRegion(); // the Make a Channel form's default follows it (#414)
  $("region-line").textContent = regionLine(region);
  $("region-bar").hidden = false;
  $("region-change").hidden = !owner;
  $("region-form").hidden = true;
  const select = $("region-select");
  const note = () => ($("region-note").textContent = regionChangeNote(region, select.value));
  const close = () => {
    $("region-form").hidden = true;
    $("region-change").hidden = false;
    $("region-change").focus();
  };
  $("region-change").onclick = () => {
    select.replaceChildren(...regionOptions(region));
    note();
    $("region-problem").hidden = true;
    $("region-change").hidden = true;
    $("region-form").hidden = false;
    select.focus();
  };
  select.onchange = note;
  $("region-cancel").onclick = close;
  $("region-form").onsubmit = async (e) => {
    e.preventDefault();
    if (select.value === region) return close();
    $("region-save").disabled = true;
    try {
      const got = await api.setRegion(select.value);
      showRegion(got.region, owner);
      say(regionChangedText(got.region));
      loadChanges(); // its `region changed` entry
    } catch (err) {
      $("region-problem").textContent = err.message;
      $("region-problem").hidden = false;
    } finally {
      $("region-save").disabled = false;
    }
  };
}

$("account").onchange = (e) => {
  current = e.target.value;
  say("");
  openAccount();
};

/**
 * An Invite's link opened the page (#338): asks what it is (#333). One into an Account is
 * offered to accept, once; one to start a new Account, from the beta, says what comes
 * next; one that's no use says why.
 */
async function offerInvite(token) {
  // The token comes off the address at once, so it isn't left in the history; the page keeps it.
  history.replaceState(null, "", withoutInvite(location.href));
  let inv;
  try {
    inv = await api.openInvite(token);
  } catch (e) {
    $("invite-problem").textContent = e.message;
    $("invite-problem").hidden = false;
    return;
  }
  if (inv.newAccount) {
    invitedToStart = true;
    const v = newAccountInvite(inv, navigator.language || "en-NZ");
    $("new-invite-title").textContent = v.title;
    $("new-invite-lead").textContent = v.lead;
    $("new-invite-steps").replaceChildren(...v.steps.map((s) => el("li", { textContent: s })));
    $("new-invite-until").textContent = v.until;
    $("new-invite").hidden = false;
    offerStart(token, inv);
    return;
  }
  $("invited").hidden = false;
  const done = () => {
    $("invited").hidden = true;
  };
  $("decline").onclick = done;
  $("accept").onclick = async () => {
    $("accept").disabled = true;
    try {
      const got = await api.accept(token);
      done();
      await start(got.account);
      const i = accounts.findIndex((a) => a.account === got.account);
      say(acceptedText(i >= 0 ? accountLabel(accounts[i], i) : "the Account", got.role));
    } catch (e) {
      done();
      say(e.message, true);
    }
  };
}

/**
 * An Invite to start a new Account (#336): accepting it shows a short step, to name the
 * Account and confirm its region (the service's guess, or the browser's time zone's).
 * Starting it makes the Account, which then opens in the switcher.
 */
function offerStart(token, inv) {
  const region = $("start-region");
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  region.replaceChildren(...regionOptions(defaultRegion(inv.region, timeZone)));
  const noteRegion = () => {
    const note = regionNote(region.value);
    $("start-region-note").textContent = note ?? "";
    $("start-region-note").hidden = !note;
  };
  region.onchange = noteRegion;
  noteRegion();
  $("start-name").oninput = () => fieldProblem($("start-name"), $("start-name-problem"), null);
  $("start-accept").onclick = () => {
    $("start-offer").hidden = true;
    $("start-form").hidden = false;
    $("start-name").focus();
  };
  $("start-form").onsubmit = async (e) => {
    e.preventDefault();
    const problem = accountNameProblem($("start-name").value);
    fieldProblem($("start-name"), $("start-name-problem"), problem);
    if (problem) return $("start-name").focus();
    $("start-problem").hidden = true;
    $("start-go").disabled = true;
    try {
      const got = await api.accept(token, { name: $("start-name").value.trim(), region: region.value });
      invitedToStart = false;
      $("new-invite").hidden = true;
      await start(got.account);
      say(startedText(got.name, got.region));
    } catch (err) {
      $("start-problem").textContent = err.message;
      $("start-problem").hidden = false;
    } finally {
      $("start-go").disabled = false;
    }
  };
}

async function start(choose = null) {
  try {
    const mine = await api.accounts();
    accounts = mine.list;
    who = mine.who;
    $("beta-link").hidden = mine.steward !== true; // the Beta area, for Stewards only (#331)
  } catch (e) {
    return say(e.message, true);
  }
  current = chooseAccount(accounts, choose ?? saved.get());
  const several = accounts.length > 1;
  $("account").hidden = !several;
  $("account-only").hidden = several;
  $("account-label").htmlFor = several ? "account" : "";
  $("account").replaceChildren(...switcherOptions(accounts).map((o) => el("option", { value: o.value, textContent: o.text, selected: o.value === current })));
  await openAccount();
  if (fromQr && choose === null) lookUp(fromQr);
}

// The QR code on a Radio's screen opens /portal/add?code=…, which comes here with the code.
const fromQr = new URLSearchParams(location.search).get("code");
if (fromQr) {
  history.replaceState(null, "", `${location.pathname}#radios`);
  showTab("radios");
  $("pair-code").value = fromQr;
}
const invited = inviteFromUrl(location.search);
if (invited) await offerInvite(invited);
start();
