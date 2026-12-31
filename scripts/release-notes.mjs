#!/usr/bin/env node
/**
 * Release notes (#1128). The logic lives in `release-notes.lib.mjs`.
 *
 * Usage:
 *   node scripts/release-notes.mjs --self-test
 *   node scripts/release-notes.mjs check
 *       A branch that changes shipped source must add a release-note entry
 *       (`kind: none` when nothing changes for users), and every entry in the
 *       tree must be valid. Diffs from the merge base with origin/main.
 *       (`npm run lint:release-notes` runs the self-test, then this.)
 *   node scripts/release-notes.mjs compile --version vX.Y.Z [--date YYYY-MM-DD] [--amend]
 *       The release-prep step (`npm run release-notes:compile -- --version …`):
 *       writes the version's record into the core data file and deletes the
 *       entries. Merge that PR, then cut the tag. --amend folds notes that
 *       merged after the prep PR into the same, still-untagged version.
 *   node scripts/release-notes.mjs preflight --version <tag>
 *       deploy-prod: refuse a tag whose tree still has user-visible entries.
 */

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  DATA_FILE,
  LATEST_FILE,
  UNRELEASED_DIR,
  checkBranch,
  compareVersions,
  compile,
  compileRecord,
  isEntryPath,
  isShippedSource,
  parseEntry,
  parseNameStatus,
  preflight,
  readDataFile,
  readEntries,
  renderDataFile,
  renderLatestFile,
  requiresEntry,
  validateEntry,
} from "./release-notes.lib.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function git(args) {
  return execFileSync("git", args, { cwd: ROOT, encoding: "utf8" }).trim();
}

function flag(args, name) {
  const at = args.indexOf(name);
  return at === -1 ? undefined : args[at + 1];
}

function fail(messages) {
  for (const m of messages) console.error(`✗ ${m}`);
  process.exit(1);
}

// ── Commands ────────────────────────────────────────────────────────────────

function runCheck() {
  let base;
  try {
    base = git(["merge-base", "HEAD", "origin/main"]);
  } catch {
    // Fail closed: without a base the check can't tell what the branch changed.
    fail([
      "can't find the merge base with origin/main. Fetch it (git fetch origin main); " +
        "in CI, check out with fetch-depth: 0.",
    ]);
  }
  const changes = parseNameStatus(git(["diff", "--name-status", "-M", base, "HEAD"]));
  const failures = checkBranch({ changes, entries: readEntries(ROOT) });
  if (failures.length) fail(failures);
  const n = readEntries(ROOT).length;
  console.log(
    `✓ release notes: ${changes.length} changed file(s) since ${base.slice(0, 8)}; ` +
      `${n} unreleased entr${n === 1 ? "y" : "ies"} valid`
  );
}

function runCompile(args) {
  const version = flag(args, "--version");
  const date = flag(args, "--date") ?? new Date().toISOString().slice(0, 10);
  const amend = args.includes("--amend");
  let result;
  try {
    result = compile({ root: ROOT, version, date, amend });
  } catch (err) {
    fail([err.message]);
  }
  if (result.record) {
    // The repo's own prettier, so `format:check` passes on the generated file.
    execFileSync(path.join(ROOT, "node_modules/.bin/prettier"), ["--write", DATA_FILE, LATEST_FILE], {
      cwd: ROOT,
      stdio: "inherit",
    });
    const r = result.record;
    console.log(
      `✓ ${version}: ${r.features.length} feature(s), ${r.updates.length} update(s), ` +
        `${r.fixes.length} fix(es) written to ${DATA_FILE} and ${LATEST_FILE}`
    );
  } else {
    console.log(`✓ no user-visible changes in ${version}; no notes written`);
  }
  console.log(`  removed ${result.removed.length} entr${result.removed.length === 1 ? "y" : "ies"}`);
  console.log("  Review the copy, open the release-prep PR, merge it, then cut the tag.");
}

function runPreflight(args) {
  const version = flag(args, "--version");
  const records = readDataFile(fs.readFileSync(path.join(ROOT, DATA_FILE), "utf8"));
  const failures = preflight({ version, entries: readEntries(ROOT), records });
  if (failures.length) fail(failures);
  const newest = records[0];
  console.log(`✓ ${version}: no uncompiled release notes`);
  if (!newest || compareVersions(newest.version, version) < 0) {
    // Expected when every entry since the last release was `kind: none`.
    console.log(
      `  Note: ${version} has no release notes of its own (newest: ${newest ? newest.version : "none"}), so users see no notice for it.`
    );
  }
}

// ── Self-test ───────────────────────────────────────────────────────────────

const entry = (kind, body = "") => `---\nkind: ${kind}\n---\n${body}\n`;
const GOOD = "You can now pin a chart to a station from its portal.";

function tmpRepo(entries, records = []) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "release-notes-"));
  fs.mkdirSync(path.join(root, UNRELEASED_DIR), { recursive: true });
  fs.writeFileSync(path.join(root, UNRELEASED_DIR, "README.md"), "# Entries\n");
  for (const [name, text] of Object.entries(entries)) {
    fs.writeFileSync(path.join(root, UNRELEASED_DIR, name), text);
  }
  fs.mkdirSync(path.dirname(path.join(root, DATA_FILE)), { recursive: true });
  fs.writeFileSync(path.join(root, DATA_FILE), renderDataFile(records));
  fs.writeFileSync(path.join(root, LATEST_FILE), renderLatestFile(records));
  return root;
}

/** The newest-release module's value, read the way the data file is. */
const readLatest = (root) => {
  const src = fs.readFileSync(path.join(root, LATEST_FILE), "utf8");
  const literal = src.slice(src.lastIndexOf("= ") + 2).trim().replace(/;\s*$/, "");
  return literal === "undefined" ? undefined : JSON.parse(literal);
};

const throws = (fn) => {
  try {
    fn();
    return false;
  } catch {
    return true;
  }
};

const RECORD_140 = { version: "1.4.0", date: "2026-12-10", features: [GOOD], updates: [], fixes: [] };

const CASES = [
  // parseEntry
  ["parse: valid entry", () => {
    const e = parseEntry(entry("fix", "Charts load again."), "a.md");
    return e.kind === "fix" && e.body === "Charts load again.";
  }],
  ["parse: frontmatter comment is ignored", () =>
    parseEntry("---\nkind: update   # feature | update | fix | none\n---\nX.\n", "a.md").kind === "update"],
  ["parse: missing frontmatter throws", () => throws(() => parseEntry("Just text.\n", "a.md"))],
  ["parse: unknown kind throws", () => throws(() => parseEntry(entry("chore", "X."), "a.md"))],
  ["parse: unknown key throws", () => throws(() => parseEntry("---\nkind: fix\nissue: 12\n---\nX.\n", "a.md"))],
  ["parse: a duplicate frontmatter key throws", () =>
    throws(() => parseEntry("---\nkind: feature\nkind: fix\n---\nX.\n", "a.md"))],
  ["parse: a leading UTF-8 BOM is ignored", () =>
    parseEntry("\uFEFF" + entry("fix", "Maps load again."), "a.md").kind === "fix"],
  ["parse: CRLF line endings work", () =>
    parseEntry("---\r\nkind: fix\r\n---\r\nMaps load.\r\n", "a.md").body === "Maps load."],
  ["parse: none with an empty body", () => {
    const e = parseEntry(entry("none"), "a.md");
    return e.kind === "none" && e.body === "" && validateEntry(e).length === 0;
  }],
  // validateEntry / COPY_RULES
  ["copy: a clean note passes", () => validateEntry({ kind: "feature", body: GOOD }).length === 0],
  ["copy: 'and/or' is ordinary copy", () =>
    validateEntry({ kind: "update", body: "Share a view for read and/or write access." }).length === 0],
  ["copy: issue number", () => validateEntry({ kind: "fix", body: "Fixed the crash from #1128." }).length === 1],
  ["copy: backtick", () => validateEntry({ kind: "fix", body: "The `sync` button works." }).length === 1],
  ["copy: path", () => validateEntry({ kind: "fix", body: "Fixed apps/web/src/Help.view.tsx." }).length >= 1],
  ["copy: source extension", () => validateEntry({ kind: "fix", body: "Fixed the migration.sql step." }).length === 1],
  ["copy: role name", () => validateEntry({ kind: "update", body: "Admins can now rename stations." }).length === 1],
  ["copy: URL", () => validateEntry({ kind: "update", body: "See https://example.com for more." }).length === 1],
  ["copy: no text", () => validateEntry({ kind: "feature", body: "" }).length === 1],
  ["copy: over the length limit", () => validateEntry({ kind: "feature", body: "a".repeat(301) }).length === 1],
  ["copy: two paragraphs", () => validateEntry({ kind: "feature", body: "One.\n\nTwo." }).length === 1],
  ["copy: a list", () => validateEntry({ kind: "feature", body: "- One\n- Two" }).length >= 1],
  // isShippedSource / requiresEntry
  ["paths: each shipped root requires an entry", () =>
    ["apps/web/src/a.tsx", "apps/api/src/a.ts", "packages/core/src/a.ts", "packages/spreadsheet-parsing/src/a.ts"]
      .every((f) => requiresEntry([f]))],
  ["paths: tests and stories don't", () =>
    !requiresEntry([
      "apps/web/src/__tests__/a.test.tsx",
      "apps/api/src/services/a.test.ts",
      "apps/web/src/workflows/X/stories/X.stories.tsx",
      "packages/core/src/ui/Thing.stories.tsx",
    ])],
  ["paths: docs, CI, scripts and infra don't", () =>
    !requiresEntry(["docs/X.md", ".github/workflows/a.yml", "scripts/a.mjs", "infra/cloudformation/a.yml", "CLAUDE.md"])],
  ["paths: the release-prep PR (generated files + deleted entries) doesn't", () =>
    !requiresEntry([DATA_FILE, LATEST_FILE, `${UNRELEASED_DIR}/1-a.md`])],
  ["check: the release-prep PR passes with no entry of its own", () =>
    checkBranch({
      changes: [
        { status: "M", path: DATA_FILE },
        { status: "M", path: LATEST_FILE },
        { status: "D", path: `${UNRELEASED_DIR}/1-a.md` },
      ],
      entries: [],
    }).length === 0],
  ["paths: an empty diff doesn't", () => !requiresEntry([])],
  ["paths: isShippedSource excludes a lookalike root", () => !isShippedSource("apps/website/src/a.ts")],
  // checkBranch
  ["check: shipped change with no entry fails", () =>
    checkBranch({ changes: [{ status: "M", path: "apps/web/src/a.tsx" }], entries: [] }).length === 1],
  ["check: shipped change with an added entry passes", () =>
    checkBranch({
      changes: [{ status: "M", path: "apps/web/src/a.tsx" }, { status: "A", path: `${UNRELEASED_DIR}/1-a.md` }],
      entries: [{ file: `${UNRELEASED_DIR}/1-a.md`, text: entry("feature", GOOD) }],
    }).length === 0],
  ["check: a `none` entry satisfies it", () =>
    checkBranch({
      changes: [{ status: "M", path: "apps/api/src/a.ts" }, { status: "A", path: `${UNRELEASED_DIR}/2-b.md` }],
      entries: [{ file: `${UNRELEASED_DIR}/2-b.md`, text: entry("none", "Internal refactor.") }],
    }).length === 0],
  ["check: renaming another PR's entry doesn't count", () =>
    checkBranch({
      changes: [{ status: "M", path: "apps/api/src/a.ts" }, { status: "R", path: `${UNRELEASED_DIR}/9999-mine.md` }],
      entries: [{ file: `${UNRELEASED_DIR}/9999-mine.md`, text: entry("update", GOOD) }],
    }).length === 1],
  ["check: copying another PR's entry doesn't count", () =>
    checkBranch({
      changes: [{ status: "M", path: "apps/api/src/a.ts" }, { status: "C", path: `${UNRELEASED_DIR}/9999-copy.md` }],
      entries: [{ file: `${UNRELEASED_DIR}/9999-copy.md`, text: entry("update", GOOD) }],
    }).length === 1],
  ["check: editing another PR's existing entry doesn't count", () =>
    checkBranch({
      changes: [{ status: "M", path: "apps/api/src/a.ts" }, { status: "M", path: `${UNRELEASED_DIR}/1127-x.md` }],
      entries: [{ file: `${UNRELEASED_DIR}/1127-x.md`, text: entry("update", GOOD) }],
    }).length === 1],
  ["check: a deleted entry doesn't count", () =>
    checkBranch({
      changes: [{ status: "M", path: "apps/api/src/a.ts" }, { status: "D", path: `${UNRELEASED_DIR}/2-b.md` }],
      entries: [],
    }).length === 1],
  ["check: README.md isn't an entry", () =>
    !isEntryPath(`${UNRELEASED_DIR}/README.md`) &&
    checkBranch({
      changes: [{ status: "M", path: "apps/api/src/a.ts" }, { status: "M", path: `${UNRELEASED_DIR}/README.md` }],
      entries: [],
    }).length === 1],
  ["check: an invalid entry in the tree fails even with no code change", () =>
    checkBranch({ changes: [], entries: [{ file: `${UNRELEASED_DIR}/3-c.md`, text: entry("fix", "See #12.") }] })
      .length === 1],
  ["check: parseNameStatus takes a rename's new path", () => {
    const rows = parseNameStatus("M\tapps/web/src/a.tsx\nR100\told.md\trelease-notes/unreleased/new.md\n");
    return rows.length === 2 && rows[1].status === "R" && rows[1].path === "release-notes/unreleased/new.md";
  }],
  // versions
  ["versions: numeric, not textual", () =>
    compareVersions("1.10.0", "1.9.0") > 0 && compareVersions("v1.4.0", "1.4.0") === 0],
  // compileRecord / render
  ["compile: groups by kind and drops none", () => {
    const r = compileRecord(
      [{ kind: "feature", body: "A." }, { kind: "fix", body: "B\n  continued." }, { kind: "none", body: "x" }, { kind: "update", body: "C." }],
      "v1.4.0",
      "2026-12-10"
    );
    return r.version === "1.4.0" && r.features[0] === "A." && r.fixes[0] === "B continued." && r.updates[0] === "C.";
  }],
  ["compile: all none → null", () => compileRecord([{ kind: "none", body: "" }], "v1.4.0", "2026-12-10") === null],
  ["render: the data file reads back to its records", () => {
    const records = [RECORD_140, { version: "1.3.1", date: "2026-11-25", features: [], updates: ["U."], fixes: ["F."] }];
    return JSON.stringify(readDataFile(renderDataFile(records))) === JSON.stringify(records);
  }],
  ["render: an empty data file reads back as []", () => readDataFile(renderDataFile([])).length === 0],
  // compile (fs)
  ["compile: writes the record first and deletes entries, keeping README", () => {
    const root = tmpRepo({ "1-a.md": entry("feature", GOOD), "2-b.md": entry("none") }, [
      { version: "1.3.1", date: "2026-11-25", features: [], updates: [], fixes: ["F."] },
    ]);
    const { record, removed } = compile({ root, version: "v1.4.0", date: "2026-12-10" });
    const data = readDataFile(fs.readFileSync(path.join(root, DATA_FILE), "utf8"));
    const left = fs.readdirSync(path.join(root, UNRELEASED_DIR));
    const latest = readLatest(root);
    return record.version === "1.4.0" && removed.length === 2 &&
      data.map((d) => d.version).join() === "1.4.0,1.3.1" && left.join() === "README.md" &&
      latest.version === "1.4.0" && latest.date === "2026-12-10" &&
      Object.keys(latest).join() === "version,date";
  }],
  ["compile: all-none writes no record but still clears entries", () => {
    const root = tmpRepo({ "1-a.md": entry("none") });
    const { record } = compile({ root, version: "v1.4.0", date: "2026-12-10" });
    const data = readDataFile(fs.readFileSync(path.join(root, DATA_FILE), "utf8"));
    return record === null && data.length === 0 && readLatest(root) === undefined &&
      fs.readdirSync(path.join(root, UNRELEASED_DIR)).join() === "README.md";
  }],
  ["compile: refuses a version not newer than the newest", () => {
    const root = tmpRepo({ "1-a.md": entry("feature", GOOD) }, [RECORD_140]);
    return throws(() => compile({ root, version: "v1.4.0", date: "2026-12-11" })) &&
      throws(() => compile({ root, version: "v1.3.9", date: "2026-12-11" })) &&
      fs.existsSync(path.join(root, UNRELEASED_DIR, "1-a.md"));
  }],
  ["compile: refuses invalid entries and changes nothing", () => {
    const root = tmpRepo({ "1-a.md": entry("fix", "Fixed #12.") });
    return throws(() => compile({ root, version: "v1.4.0", date: "2026-12-10" })) &&
      fs.existsSync(path.join(root, UNRELEASED_DIR, "1-a.md"));
  }],
  ["compile: --amend folds late notes into the same untagged version", () => {
    const root = tmpRepo({ "9-late.md": entry("fix", "Maps load again.") }, [RECORD_140]);
    const { record } = compile({ root, version: "v1.4.0", date: "2026-12-12", amend: true });
    const data = readDataFile(fs.readFileSync(path.join(root, DATA_FILE), "utf8"));
    const latest = readLatest(root);
    return record.date === "2026-12-10" && data.length === 1 &&
      latest.version === "1.4.0" && latest.date === "2026-12-10" &&
      data[0].features.join() === GOOD && data[0].fixes.join() === "Maps load again." &&
      fs.readdirSync(path.join(root, UNRELEASED_DIR)).join() === "README.md";
  }],
  ["compile: --amend refuses a version that isn't the newest compiled one", () => {
    const root = tmpRepo({ "9-late.md": entry("fix", "Maps load again.") }, [RECORD_140]);
    return throws(() => compile({ root, version: "v1.5.0", date: "2026-12-12", amend: true })) &&
      throws(() => compile({ root: tmpRepo({}), version: "v1.4.0", date: "2026-12-12", amend: true }));
  }],
  ["compile: refuses a date that isn't on the calendar", () => {
    const root = tmpRepo({ "1-a.md": entry("feature", GOOD) });
    return throws(() => compile({ root, version: "v1.4.0", date: "2026-13-45" })) &&
      throws(() => compile({ root, version: "v1.4.0", date: "2026-02-30" })) &&
      fs.existsSync(path.join(root, UNRELEASED_DIR, "1-a.md"));
  }],
  ["compile: refuses a version without the v prefix", () =>
    throws(() => compile({ root: tmpRepo({}), version: "1.4.0", date: "2026-12-10" }))],
  // preflight
  ["preflight: a leftover user-visible entry fails", () =>
    preflight({ version: "v1.4.0", entries: [{ file: "x/1-a.md", text: entry("fix", "Charts load.") }] }).length === 1],
  ["preflight: only none entries pass", () =>
    preflight({ version: "v1.4.0", entries: [{ file: "x/1-a.md", text: entry("none") }] }).length === 0],
  ["preflight: an empty dir passes", () => preflight({ version: "v1.4.0", entries: [] }).length === 0],
  ["preflight: a bad tag fails", () => preflight({ version: "1.4", entries: [] }).length === 1],
  ["preflight: notes compiled for a newer version than the tag fail", () =>
    preflight({ version: "v1.4.0", entries: [], records: [{ ...RECORD_140, version: "1.5.0" }] }).length === 1],
  ["preflight: notes for the tag, or older ones, pass", () =>
    preflight({ version: "v1.4.0", entries: [], records: [RECORD_140] }).length === 0 &&
    preflight({ version: "v1.4.1", entries: [], records: [RECORD_140] }).length === 0],
];

function selfTest() {
  let failed = 0;
  for (const [name, fn] of CASES) {
    let ok;
    try {
      ok = fn() === true;
    } catch (err) {
      ok = false;
      console.error(`  threw: ${err.message}`);
    }
    if (!ok) failed++;
    console.log(`${ok ? "✓" : "✗"} ${name}`);
  }
  if (failed) {
    console.error(`\n${failed} of ${CASES.length} release-notes self-test case(s) failed`);
    process.exit(1);
  }
  console.log(`\n✓ release-notes self-test: ${CASES.length} cases`);
}

// ── Main ────────────────────────────────────────────────────────────────────

const [command, ...rest] = process.argv.slice(2);
switch (command) {
  case "--self-test":
    selfTest();
    break;
  case "check":
    runCheck();
    break;
  case "compile":
    runCompile(rest);
    break;
  case "preflight":
    runPreflight(rest);
    break;
  default:
    fail([`unknown command "${command ?? ""}"; use --self-test, check, compile or preflight`]);
}
