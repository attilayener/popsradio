// Does this change alter the architecture without docs/architecture.md changing too?
// Run by .github/workflows/architecture.yml on every pull request, as
//   node .github/architecture-check.mjs <base sha> <head sha>
// It fails (exit 1), naming what changed, when the diff between the two:
//   - changes service/wrangler.jsonc's routes, Durable Objects, migrations or bindings
//   - adds a top-level folder
//   - adds an `export class … extends DurableObject`
// and docs/architecture.md is not changed. AGENTS.md says when to update that page; the
// `architecture-unchanged` label skips this check (the workflow doesn't run it then).

import { execFileSync } from "node:child_process";

const [base, head] = process.argv.slice(2);
if (!base || !head) {
  console.error("Usage: node .github/architecture-check.mjs <base sha> <head sha>");
  process.exit(2);
}

const git = (...args) => execFileSync("git", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
const show = (rev, path) => {
  try {
    return git("show", `${rev}:${path}`);
  } catch {
    return null; // not there at that commit
  }
};

/** JSONC (comments and trailing commas) to a value, minding strings. */
export function parseJsonc(text) {
  let out = "";
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"') {
      let j = i + 1;
      while (j < text.length && text[j] !== '"') j += text[j] === "\\" ? 2 : 1;
      out += text.slice(i, j + 1);
      i = j;
    } else if (c === "/" && text[i + 1] === "/") {
      while (i < text.length && text[i] !== "\n") i++;
      out += "\n";
    } else if (c === "/" && text[i + 1] === "*") {
      i = text.indexOf("*/", i + 2);
      if (i === -1) break;
      i++;
    } else out += c;
  }
  return JSON.parse(out.replace(/,(\s*[}\]])/g, "$1"));
}

/** The parts of wrangler.jsonc that are architecture. */
const WRANGLER_KEYS = [
  "routes", "route", "durable_objects", "migrations", "ai", "d1_databases", "kv_namespaces",
  "r2_buckets", "queues", "services", "vectorize", "hyperdrive", "workflows", "send_email",
  "analytics_engine_datasets", "browser",
];

const changed = [];
const files = git("diff", "--name-only", `${base}...${head}`).split("\n").filter(Boolean);

const WRANGLER = "service/wrangler.jsonc";
if (files.includes(WRANGLER)) {
  const before = show(base, WRANGLER);
  const after = show(head, WRANGLER);
  const a = before ? parseJsonc(before) : {};
  const b = after ? parseJsonc(after) : {};
  for (const key of WRANGLER_KEYS) {
    if (JSON.stringify(a[key]) !== JSON.stringify(b[key])) changed.push(`${WRANGLER}: \`${key}\``);
  }
}

const folders = (rev) => new Set(git("ls-tree", "-d", "--name-only", rev).split("\n").filter(Boolean));
const oldFolders = folders(base);
for (const f of folders(head)) if (!oldFolders.has(f)) changed.push(`a new top-level folder, \`${f}/\``);

const diff = git("diff", "-U0", `${base}...${head}`, "--", "*.ts", "*.js", "*.mjs");
let file = "";
for (const line of diff.split("\n")) {
  if (line.startsWith("+++ ")) file = line.slice(6);
  const m = /^\+(?!\+\+).*export\s+class\s+(\w+)\s+extends\s+DurableObject\b/.exec(line);
  if (m) changed.push(`a new Durable Object class, \`${m[1]}\` in ${file}`);
}

if (changed.length === 0) {
  console.log("Nothing here changes the architecture.");
} else if (files.includes("docs/architecture.md")) {
  console.log("The architecture changes, and docs/architecture.md changes with it:");
  for (const c of changed) console.log(`- ${c}`);
} else {
  const message = [
    "This pull request changes the architecture, but not docs/architecture.md:",
    ...changed.map((c) => `- ${c}`),
    "",
    "Update docs/architecture.md and its diagrams in this pull request (AGENTS.md, \"When a change alters the architecture\").",
    "If the page truly needs no change, add the label `architecture-unchanged`.",
  ].join("\n");
  console.log(message);
  for (const c of changed) console.log(`::error title=docs/architecture.md not updated::${c}`);
  process.exit(1);
}
