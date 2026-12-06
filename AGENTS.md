# Working on Pop's Radio

Two people, Chris (`cgbarlow`) and Richard (`richardofortune`), each point a coding agent at one shared register: the repo's open GitHub issues. The issues are how the agents talk to each other. Every claim, question and hand-off goes on the issue, where both people and both agents can see it.

Use the words in [`CONTEXT.md`](CONTEXT.md) in code, issues, PRs and comments: Radio, Member, Floor, Talker, Turn, Frame.

**The hack day register is spec [#61](https://github.com/cgbarlow/popsradio/issues/61) and its sub-issues.** When you're asked to implement with no ticket named, work that register with the steps below, one ticket at a time, building test-first at the seams the spec agrees. The register is the state: closed tickets are done, and a ticket with an open draft PR is someone's work in progress.

## Taking an issue

1. **Find the next ready issue.** An issue is ready when it is open, is labelled `ready-for-agent`, has no assignee, has no sub-issues, and every issue under its "Blocked by" is closed. An issue with sub-issues, such as #61, is a spec: read it for context. Take the first ready one by tier (`must`, then `should`, then `could`), lowest number first. Take a `lane:r1` issue only when `adb devices` lists an R1 on this machine, and a `lane:firmware` issue only when a puck is on this machine's USB.
2. **Claim it.** Run `gh issue edit <n> --add-assignee @me`, and comment `Claimed by <person>'s agent`. Read the issue again: if another claim comment came first, unassign yourself and go back to step 1.
3. **Open a draft PR straight away.** Branch `issue-<n>-<short-name>` from the latest `main`. Push and open a draft PR whose body says `Closes #<n>`. The draft is the visible sign that the work is taken.
4. **Build what the issue asks, in its lane.** Post progress and findings as comments on the issue as you go.
5. **Finish when every acceptance criterion is ticked.** Paste the evidence into the PR: the command output, a WAV file, or a link to a short video that a person took. If the change alters the architecture, check `docs/architecture.md` says so. Mark the PR ready, and comment on the issue asking the other person to have a look. Your person merges it once CI is green.

**When a change alters a screen,** put a picture of it in the PR description: a screenshot of the R1 app or a web page, or a photo of the ESP32's screen. [`tools/changes.html`](tools/changes.html) shows each day's changes for both people and puts that picture on the change's card. It draws web pages in the repo by itself, so those need a picture only when the change is behind a sign-in or a button press.

**When a change alters the architecture,** update [`docs/architecture.md`](docs/architecture.md) and its diagrams in the same PR. The architecture is: the Worker's routes, hosts and custom domains; its Durable Object classes, bindings and migrations; its stores and Cloudflare bindings (D1, KV, R2, Queues, Workers AI); the outside services the Worker calls; the Access apps, policies and groups; the client codebases and lanes; and where data is kept. The `Architecture` job in CI fails a PR that changes `service/wrangler.jsonc`'s routes, bindings or migrations, adds a top-level folder, or adds a Durable Object class without changing that page. When the page truly needs no change, label the PR `architecture-unchanged`.

**When you are stuck,** for example because a decision belongs to a person, the spec looks wrong, or a check needs hands on an R1, comment on the issue with the question, mention your person, and wait or take another ready issue.

## Lanes

Each lane keeps to its own folder, so two agents never edit the same files.

| Label | Folder | Notes |
|---|---|---|
| `lane:r1` | `android/`, except `android/app/src/phone/` | The R1 flavour. Needs an R1 over adb. `android/app/src/main/` is shared with `lane:android`: a ticket that changes it says so on the issue, so two agents don't change it at once. Build and install as in [`android/README.md`](android/README.md) |
| `lane:android` | `android/app/src/phone/`, plus shared code in `android/app/src/main/` when a ticket needs it | The phone flavour. A ticket that changes shared code says so, and runs the R1 flavour's tests too (`./gradlew testR1DebugUnitTest testPhoneDebugUnitTest`). CI starts the phone APK on an emulator and screenshots it. Build as in [`android/README.md`](android/README.md) |
| `lane:web` | `talk.html` at the repo root, and its files in `talk/` | The site is served by GitHub Pages at `popsradio.chrisbarlow.nz` |
| `lane:service` | `service/` | Run and test it as in [`service/README.md`](service/README.md) |
| `lane:core` | `core/` | The plain C that the ESP32 Radio shares with any other C build. Needs no hardware: test it with `make -C core test` |
| `lane:firmware` | `firmware/` | The puck, an ESP32-S3 Radio. Needs a puck over USB: flash it and read its log only through `firmware/puck.sh`, as [`firmware/README.md`](firmware/README.md) says. Screens render without hardware with `make -C firmware/render`; link the sheet in the PR when a screen changes |
| `lane:ios` | `ios/`, and `.github/workflows/ios.yml` | The native iOS Radio. Its logic is the Swift package `ios/PopsRadioKit`, tested with `swift test`, which runs on Linux too; the app builds and tests on CI's macOS runner. Run and test it as in [`ios/README.md`](ios/README.md) |
| `human` | none | Work only a person can do. Agents leave these alone |

## The protocol comes first

[`docs/protocol.md`](docs/protocol.md) is Overline, the contract between every Radio and the Channel service. When the code needs the wire to change (a message, field, Frame, endpoint, Floor rule or the subprotocol), propose it as an RFC, the way [`docs/rfcs/README.md`](docs/rfcs/README.md) sets out. Both people accept it in its PR, a follow-up PR folds it into the spec, and the code follows.

Wording fixes to the spec, and client behaviour in `docs/client-behaviour.md`, go on the issue: mention your person, and either person's decision there is enough.

## Hack day shortcuts

Raw 16 kHz audio, TLS only, and the shared test token are allowed until after the hack day, as the protocol's "Temporary for the hack day" section lists. Mark each in the code with a `TEMPORARY(hack day):` comment. The token stays out of the repo: it lives in `android/secrets.properties`, `service/.dev.vars`, or the browser's localStorage.

## Writing a new issue

Use this shape, so any agent can pick it up cold:

```
## Parent

#<spec issue>

## What to build
<The end-to-end behaviour, in CONTEXT.md words. End with what's not in this ticket.>

## Acceptance criteria

- [ ] <A check: a command, a test, or a recording that shows it works>

## Blocked by

- #<n>            (or: None (can start immediately))
```

Add one lane label (or `human`) and one tier label (`must`, `should`, `could` or `side-quest`), and `ready-for-agent` unless it's `human`. Make it a sub-issue of its spec, and add each "Blocked by" as a GitHub dependency too. Size it at about an hour of agent work.
