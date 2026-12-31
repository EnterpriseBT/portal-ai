/**
 * Release notes (#1128): the per-PR entry format, the branch check, and the
 * compile/preflight steps a release runs. Driven by `scripts/release-notes.mjs`.
 *
 * Node builtins only, on purpose: `deploy-prod`'s preflight job runs this
 * without `npm ci`.
 *
 * An entry is `release-notes/unreleased/<name>.md`:
 *
 *     ---
 *     kind: feature        # feature | update | fix | none
 *     ---
 *     You can now pin a chart to a station from its portal.
 *
 * `none` records "no user-facing change"; its body is a reason for reviewers
 * and is never compiled. Every other kind is one paragraph of plain text in
 * the user's terms, which `COPY_RULES` hold to.
 */

import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";

export const KINDS = ["feature", "update", "fix", "none"];

export const UNRELEASED_DIR = "release-notes/unreleased";

/** The compiled notes, bundled into the web app and read by the API. */
export const DATA_FILE = "packages/core/src/content/release-notes.data.ts";

/**
 * The newest release's version and date alone, written with the data file.
 * The web's release notice reads only this, so the notes' text stays out of
 * the entry chunk and loads with Help (#1502).
 */
export const LATEST_FILE = "packages/core/src/content/release-notes-latest.data.ts";

export const MAX_BODY_LENGTH = 300;

/** The shipped source roots: a change under one of these needs an entry. */
const SHIPPED_ROOTS = [
  "apps/web/src/",
  "apps/api/src/",
  "packages/core/src/",
  "packages/spreadsheet-parsing/src/",
];

const NOT_SHIPPED = [
  /\/__tests__\//,
  /\.test\.tsx?$/,
  /\.stories\.tsx?$/,
  /\/stories\//,
];

/**
 * What a user-facing note may not say. Org and customer names can't be caught
 * by a pattern: the release-prep PR's review is the check for those.
 */
export const COPY_RULES = [
  { pattern: /#\d+/, reason: "names an issue or PR number" },
  { pattern: /`/, reason: "contains a backtick (code formatting)" },
  {
    // `dir/file.ext`, a repo root (`apps/…`), or a source extension. Plain
    // "and/or" or "read/write" is ordinary copy and passes.
    pattern:
      /[\w-]+\/[\w./-]*\.[a-z]{1,4}\b|\b(?:apps|packages|src|docs|scripts|infra)\/|\.(?:tsx?|mjs|md|sql|ya?ml|json)\b/,
    reason: "names a file path",
  },
  {
    pattern: /\b(?:owners?|admins?|administrators?)\b/i,
    reason: "names a role; say what access is needed instead (#711)",
  },
  { pattern: /https?:\/\//i, reason: "contains a URL" },
  { pattern: /\]\(/, reason: "contains a Markdown link" },
];

export class EntryError extends Error {
  constructor(fileName, reason) {
    super(`${fileName}: ${reason}`);
    this.fileName = fileName;
  }
}

/** Parse one entry's text. Throws `EntryError` on a malformed one. */
export function parseEntry(text, fileName) {
  // A leading UTF-8 BOM (some Windows editors add one) isn't part of the note.
  const normalized = text.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");
  const match = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/.exec(normalized);
  if (!match) {
    throw new EntryError(fileName, "missing the `---` frontmatter block");
  }
  const fields = {};
  for (const raw of match[1].split("\n")) {
    const line = raw.replace(/\s+#.*$/, "").trim();
    if (!line) continue;
    const kv = /^([a-z]+):\s*(.*)$/.exec(line);
    if (!kv) throw new EntryError(fileName, `unreadable frontmatter line "${raw}"`);
    if (kv[1] in fields) {
      throw new EntryError(fileName, `frontmatter sets "${kv[1]}" more than once`);
    }
    fields[kv[1]] = kv[2].trim();
  }
  const unknown = Object.keys(fields).filter((k) => k !== "kind");
  if (unknown.length) {
    throw new EntryError(fileName, `unknown frontmatter key(s): ${unknown.join(", ")}`);
  }
  if (!fields.kind) throw new EntryError(fileName, "frontmatter has no `kind`");
  if (!KINDS.includes(fields.kind)) {
    throw new EntryError(
      fileName,
      `kind "${fields.kind}" is not one of ${KINDS.join(", ")}`
    );
  }
  return { kind: fields.kind, body: match[2].trim() };
}

/** Violations of an entry's body; empty when it's fine. */
export function validateEntry(entry) {
  if (entry.kind === "none") return [];
  const problems = [];
  const body = entry.body;
  if (!body) return ["has no text; a user-facing note needs one"];
  if (/\n\s*\n/.test(body)) problems.push("has more than one paragraph");
  if (/^\s*(?:[-*+]|#{1,6}|\d+\.)\s/m.test(body)) {
    problems.push("uses a list or heading; write plain text");
  }
  const flat = flatten(body);
  if (flat.length > MAX_BODY_LENGTH) {
    problems.push(`is ${flat.length} characters; the limit is ${MAX_BODY_LENGTH}`);
  }
  for (const rule of COPY_RULES) {
    if (rule.pattern.test(body)) problems.push(rule.reason);
  }
  return problems;
}

/** One line of text, as it's compiled and shown. */
export function flatten(body) {
  return body.replace(/\s+/g, " ").trim();
}

export function isShippedSource(file) {
  return (
    SHIPPED_ROOTS.some((root) => file.startsWith(root)) &&
    !NOT_SHIPPED.some((re) => re.test(file))
  );
}

/**
 * Whether a branch's changed paths need a release-note entry. The compiled
 * files are exempt, so the release-prep PR (the generated files + deleted
 * entries) doesn't need a note about itself.
 */
export function requiresEntry(changedPaths) {
  return changedPaths.some(isNoteWorthy);
}

/** Shipped source other than the files `compile` generates. */
function isNoteWorthy(file) {
  return file !== DATA_FILE && file !== LATEST_FILE && isShippedSource(file);
}

export function isEntryPath(file) {
  return (
    file.startsWith(`${UNRELEASED_DIR}/`) &&
    file.endsWith(".md") &&
    !file.slice(UNRELEASED_DIR.length + 1).includes("/") &&
    path.basename(file) !== "README.md"
  );
}

/**
 * Parse `git diff --name-status` output into `{ status, path }` rows, taking
 * a rename's or copy's new path.
 */
export function parseNameStatus(output) {
  return output
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const parts = line.split("\t");
      return { status: parts[0][0], path: parts[parts.length - 1] };
    });
}

/**
 * The branch check, pure. `changes` is the parsed name-status diff from the
 * merge base; `entries` is every entry in the tree, `{ file, text }`.
 * Returns the failure messages; empty means pass.
 */
export function checkBranch({ changes, entries }) {
  const failures = [];
  for (const { file, text } of entries) {
    let entry;
    try {
      entry = parseEntry(text, file);
    } catch (err) {
      failures.push(err.message);
      continue;
    }
    for (const problem of validateEntry(entry)) failures.push(`${file}: ${problem}`);
  }

  const changed = changes.map((c) => c.path);
  // Only a note this branch adds is its own. Editing, renaming or copying a
  // note already on main (another PR's) doesn't stand in for one; a note the
  // branch added and later renamed still diffs as added from the merge base.
  const addedEntry = changes.some(
    (c) => c.status === "A" && isEntryPath(c.path)
  );
  if (requiresEntry(changed) && !addedEntry) {
    const shipped = changed.filter(isNoteWorthy);
    failures.push(
      [
        `This branch changes shipped source (${shipped.length} file(s), e.g. ${shipped[0]})`,
        `but adds no release note. Add ${UNRELEASED_DIR}/<issue>-<slug>.md with`,
        "`kind: feature | update | fix` and a sentence in the user's terms, or",
        "`kind: none` if nothing changes for users. See",
        `${UNRELEASED_DIR}/README.md.`,
      ].join(" ")
    );
  }
  return failures;
}

// ── Versions ────────────────────────────────────────────────────────────────

/** "v1.4.0" or "1.4.0" → [1, 4, 0]; anything else → null. */
export function parseVersion(v) {
  const m = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(v ?? "");
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

export function compareVersions(a, b) {
  const pa = parseVersion(a);
  const pb = parseVersion(b);
  if (!pa || !pb) throw new Error(`not a version: ${pa ? b : a}`);
  for (let i = 0; i < 3; i++) if (pa[i] !== pb[i]) return pa[i] - pb[i];
  return 0;
}

// ── Compile ─────────────────────────────────────────────────────────────────

/** "2026-12-10" → true; "2026-13-45" or "2026-02-30" → false. */
export function isCalendarDate(date) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date ?? "")) return false;
  const parsed = new Date(`${date}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date;
}

/**
 * One version's record from its entries, or null when none is user-visible.
 * `entries` are parsed entries; order within a group follows the input.
 */
export function compileRecord(entries, version, date) {
  const groups = { feature: [], update: [], fix: [] };
  for (const e of entries) {
    if (e.kind !== "none") groups[e.kind].push(flatten(e.body));
  }
  if (!groups.feature.length && !groups.update.length && !groups.fix.length) {
    return null;
  }
  return {
    version: version.replace(/^v/, ""),
    date,
    features: groups.feature,
    updates: groups.update,
    fixes: groups.fix,
  };
}

const DATA_HEADER = `/**
 * Compiled release notes (#1128), newest first.
 *
 * GENERATED by \`npm run release-notes:compile\` from release-notes/unreleased/.
 * Don't edit by hand; fix the copy in the release-prep PR's entries instead.
 */
import type { ReleaseNoteRecord } from "./release-notes.util.js";

export const RELEASE_NOTES: readonly ReleaseNoteRecord[] = `;

/** The data file's source for these records (prettier formats it after). */
export function renderDataFile(records) {
  return `${DATA_HEADER}${JSON.stringify(records, null, 2)};\n`;
}

const LATEST_HEADER = `/**
 * The newest compiled release's version and date (#1502): all the release
 * notice needs, kept apart from the notes so their text stays out of the web
 * entry chunk.
 *
 * GENERATED by \`npm run release-notes:compile\` with release-notes.data.ts.
 * Don't edit by hand.
 */
import type { ReleaseNoteSummary } from "./release-notes.util.js";

export const LATEST_RELEASE_NOTE: ReleaseNoteSummary | undefined = `;

/** The newest-release module's source for these records, newest first. */
export function renderLatestFile(records) {
  const newest = records[0];
  const value = newest
    ? JSON.stringify({ version: newest.version, date: newest.date }, null, 2)
    : "undefined";
  return `${LATEST_HEADER}${value};\n`;
}

/** Write both generated files for these records. */
function writeRecords(root, records) {
  fs.writeFileSync(path.join(root, DATA_FILE), renderDataFile(records));
  fs.writeFileSync(path.join(root, LATEST_FILE), renderLatestFile(records));
}

/**
 * Read the records back out of a data file's source. The file is generated
 * and reviewed, so its array literal is evaluated in an empty context.
 */
export function readDataFile(source) {
  const marker = "export const RELEASE_NOTES: readonly ReleaseNoteRecord[] =";
  const at = source.indexOf(marker);
  if (at === -1) throw new Error(`${DATA_FILE} has no RELEASE_NOTES declaration`);
  const literal = source.slice(at + marker.length).trim().replace(/;\s*$/, "");
  return vm.runInNewContext(`(${literal})`, Object.create(null), { timeout: 1000 });
}

function readEntries(root) {
  const dir = path.join(root, UNRELEASED_DIR);
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .map((name) => `${UNRELEASED_DIR}/${name}`)
    .filter(isEntryPath)
    .sort()
    .map((file) => ({ file, text: fs.readFileSync(path.join(root, file), "utf8") }));
}

export { readEntries };

/**
 * Compile the unreleased entries into `version`'s record at the head of the
 * data file, then delete the entries. Returns `{ record, removed }`; `record`
 * is null when every entry was `none` (nothing is written to the data file).
 *
 * `amend`: fold the entries into the newest record, which must already be
 * `version`. That's for a note that merged after the release-prep PR but
 * before the tag. Only valid while `version` is untagged: once it ships, its
 * notes are what its users read.
 */
export function compile({ root, version, date, amend = false }) {
  if (!parseVersion(version) || !version.startsWith("v")) {
    throw new Error(`--version must be a tag like v1.4.0, got "${version}"`);
  }
  if (!isCalendarDate(date)) {
    throw new Error(`--date must be a real YYYY-MM-DD date, got "${date}"`);
  }
  const files = readEntries(root);
  const parsed = [];
  const problems = [];
  for (const { file, text } of files) {
    try {
      const entry = parseEntry(text, file);
      for (const p of validateEntry(entry)) problems.push(`${file}: ${p}`);
      parsed.push(entry);
    } catch (err) {
      problems.push(err.message);
    }
  }
  if (problems.length) {
    throw new Error(`fix these entries first:\n  ${problems.join("\n  ")}`);
  }

  const dataPath = path.join(root, DATA_FILE);
  const existing = readDataFile(fs.readFileSync(dataPath, "utf8"));
  const newest = existing[0];
  const sameAsNewest = newest && compareVersions(version, newest.version) === 0;
  if (amend && !sameAsNewest) {
    throw new Error(
      `--amend adds to the newest compiled release, but that is ${newest ? newest.version : "none"}, not ${version}`
    );
  }
  if (!amend && newest && compareVersions(version, newest.version) <= 0) {
    throw new Error(
      `${version} is not newer than the newest compiled release, ${newest.version}` +
        (sameAsNewest
          ? `. If ${version} isn't tagged yet and a note merged after its release-prep PR, add it with --amend.`
          : "")
    );
  }

  const added = compileRecord(parsed, version, date);
  let record = added;
  if (amend && added) {
    record = {
      ...newest,
      features: [...newest.features, ...added.features],
      updates: [...newest.updates, ...added.updates],
      fixes: [...newest.fixes, ...added.fixes],
    };
    writeRecords(root, [record, ...existing.slice(1)]);
  } else if (added) {
    writeRecords(root, [added, ...existing]);
  }
  for (const { file } of files) fs.rmSync(path.join(root, file));
  return { record, removed: files.map((f) => f.file) };
}

/**
 * The deploy-time check: a tag whose tree still holds user-visible
 * unreleased entries was cut before its release-prep PR merged. Returns the
 * failure messages; empty means pass.
 */
export function preflight({ version, entries, records = [] }) {
  if (!/^v\d+\.\d+\.\d+$/.test(version ?? "")) {
    return [`release tag "${version}" is not vMAJOR.MINOR.PATCH`];
  }
  const failures = [];
  // Notes compiled for a newer version than the tag would announce a release
  // these users aren't on (a typo in --version, or the wrong tag).
  const newest = records[0];
  if (newest && compareVersions(newest.version, version) > 0) {
    failures.push(
      `the newest compiled release notes are for ${newest.version}, newer than the tag ${version}. ` +
        "Compile with the version you're tagging, or tag the version you compiled."
    );
  }
  const pending = [];
  for (const { file, text } of entries) {
    try {
      if (parseEntry(text, file).kind !== "none") pending.push(file);
    } catch (err) {
      failures.push(err.message);
    }
  }
  if (pending.length) {
    failures.push(
      `${version} still has ${pending.length} uncompiled release note(s): ${pending.join(", ")}. ` +
        `Merge the release-prep PR (npm run release-notes:compile -- --version ${version}) ` +
        "before tagging, then re-publish the release. If the prep PR already merged and " +
        "these notes came after it, add them with --amend in a second prep PR."
    );
  }
  return failures;
}
