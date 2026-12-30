/**
 * The regression proof (#1478): runs a bug fix's new and changed tests against
 * the source from before the fix, then against the fix, and says whether the
 * tests catch the bug. `/smoke` pastes the result into the smoke doc for the
 * person confirming smoke. Evidence for a reviewer, not a CI gate.
 *
 * Git is touched only through the working tree: the index never changes, and
 * nothing is stashed or committed. Before the source is reverted, the paths
 * are recorded in `.git/regression-proof.json`, so a killed run can be put
 * back with `--restore`; a new run refuses while that file exists.
 *
 * Design: docs/SMOKE_REGRESSION_PROOF.condensed.md (#1478).
 */

import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { parseEnv } from "node:util";

export const EXIT = {
  PROVEN: 0,
  NO_PROOF: 1,
  USAGE: 2,
  PRECONDITION: 3,
  RESTORE_FAILED: 4,
  INTERRUPTED: 130,
};

export const STATE_FILE = "regression-proof.json";

/** Lines of a pasted failure message kept before it's cut. */
const MAX_MESSAGE_LINES = 20;

export class ProofError extends Error {
  constructor(message, exitCode = EXIT.PRECONDITION) {
    super(message);
    this.exitCode = exitCode;
  }
}

// ── Paths ───────────────────────────────────────────────────────────────────

/** `apps/<x>` or `packages/<x>`, or null for a path outside every package. */
function packageOf(file) {
  const m = /^((?:apps|packages)\/[^/]+)\//.exec(file);
  return m ? m[1] : null;
}

const SUPPORT = [
  /\/__tests__\//,
  /\/__mocks__\//,
  /\.stories\.tsx?$/,
  /\.spec\.tsx?$/, // Playwright specs (packages/e2e), not jest
  /^(?:apps|packages)\/[^/]+\/jest[^/]*\.(?:c|m)?js$/,
];

/**
 * What a changed path is to the proof:
 *   test     — run it (`suite` is the npm script);
 *   support  — test harness, kept at the branch's version;
 *   manifest — package.json / lockfile, kept, with a caveat;
 *   outside  — not package code (docs, scripts, markdown), kept;
 *   source   — reverted to the merge base for the old-source run.
 */
export function classifyPath(file) {
  const pkg = packageOf(file);
  if (
    path.posix.basename(file) === "package-lock.json" ||
    (pkg && file === `${pkg}/package.json`)
  ) {
    return { kind: "manifest", pkg };
  }
  if (!pkg || file.endsWith(".md")) return { kind: "outside", pkg };

  // The packages' jest globs: `__tests__/**/*.test.ts(x)` everywhere, api
  // integration under `__integration__`, and web's `*.(spec|test).ts(x)`.
  if (/\/__tests__\/__integration__\/.*\.integration\.test\.ts$/.test(file)) {
    return pkg === "apps/api"
      ? { kind: "test", pkg, suite: "test:integration" }
      : { kind: "support", pkg };
  }
  if (/\/__tests__\/.*\.test\.tsx?$/.test(file))
    return { kind: "test", pkg, suite: "test:unit" };
  if (pkg === "apps/web" && /\.(?:spec|test)\.tsx?$/.test(file)) {
    return { kind: "test", pkg, suite: "test:unit" };
  }
  if (SUPPORT.some((re) => re.test(file))) return { kind: "support", pkg };
  return { kind: "source", pkg };
}

/** `git diff --name-status --no-renames` output, a type change read as M. */
export function parseNameStatus(text) {
  return text
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const [code, file] = line.split("\t");
      return { status: code[0] === "T" ? "M" : code[0], file };
    });
}

/**
 * Sorts a branch's changes. `libraries` are the package dirs whose consumers
 * read their `dist/`, so a reverted source change there needs a rebuild.
 */
export function planChanges(changes, { libraries }) {
  const plan = {
    tests: [],
    revert: { modified: [], added: [], deleted: [] },
    rebuild: [],
    manifests: [],
    migration: false,
  };
  for (const { status, file } of changes) {
    const c = classifyPath(file);
    if (c.kind === "test") {
      if (status !== "D") plan.tests.push({ file, pkg: c.pkg, suite: c.suite });
    } else if (c.kind === "manifest") {
      plan.manifests.push(file);
    } else if (c.kind === "source") {
      const bucket = { M: "modified", A: "added", D: "deleted" }[status];
      if (!bucket)
        throw new ProofError(`unexpected change "${status}" for ${file}`);
      plan.revert[bucket].push(file);
      if (libraries.has(c.pkg) && !plan.rebuild.includes(c.pkg))
        plan.rebuild.push(c.pkg);
      if (file.startsWith("apps/api/drizzle/")) plan.migration = true;
    }
  }
  return plan;
}

// ── Runs ────────────────────────────────────────────────────────────────────

const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Jest's `--testPathPattern` for these files. Never empty: "" matches every suite. */
export function testPathPattern(files) {
  if (!files.length)
    throw new ProofError(
      "no test files: refusing to build an empty --testPathPattern"
    );
  return files.map(escapeRegex).join("|");
}

/** One run per package and suite. */
export function testRuns(tests) {
  const runs = [];
  for (const t of tests) {
    let run = runs.find((r) => r.pkg === t.pkg && r.suite === t.suite);
    if (!run) runs.push((run = { pkg: t.pkg, suite: t.suite, files: [] }));
    run.files.push(t.file);
  }
  return runs.map((r) => ({ ...r, pattern: testPathPattern(r.files) }));
}

// eslint-disable-next-line no-control-regex
const ANSI = /\u001b\[[0-9;?]*[A-Za-z]/g;

export const stripAnsi = (s) => s.replace(ANSI, "");

/** A failure message fit to paste: no colour codes, at most 20 lines. */
export function trimMessage(message, max = MAX_MESSAGE_LINES) {
  const lines = stripAnsi(message).trimEnd().split("\n");
  if (lines.length <= max) return lines.join("\n");
  return [...lines.slice(0, max), `… (${lines.length - max} more lines)`].join(
    "\n"
  );
}

/** Drops stack frames inside node_modules: they never locate the failure. */
const dropLibraryFrames = (text) =>
  text
    .split("\n")
    .filter((l) => !/^\s+at .*node_modules\//.test(l))
    .join("\n");

/**
 * A case's failure messages fit to paste: the assertion failures first (the
 * evidence for "caught"), then the rest, without node_modules frames.
 */
function pasteable(messages = [], details = [], root) {
  const caughtFirst = messages
    .map((m, i) => ({ m, caught: isCaughtFailure([details[i]], m) }))
    .sort((a, b) => Number(b.caught) - Number(a.caught))
    .map((x) => x.m);
  return trimMessage(
    dropLibraryFrames(relativize(caughtFirst.join("\n"), root))
  );
}

/** A reason fit to paste: at most 20 lines, each cut at 300 characters. */
function boundReason(text) {
  return trimMessage(
    text
      .split("\n")
      .map((l) => (l.length > 300 ? `${l.slice(0, 300)}…` : l))
      .join("\n")
  );
}

/**
 * Text fit for a public doc: the repo root, jest's temp report file and the
 * home directory become relative (`apps/…`, `<jest report>`, `~/…`).
 */
export function relativize(text, root) {
  let out = text
    .replace(
      /(?:[^\s()'"`]*\/)?regression-proof-\d+-\d+\.json/g,
      "<jest report>"
    )
    .split(`${root}/`)
    .join("")
    .replace(new RegExp(`${escapeRegex(root)}(?![\\w/.-])`, "g"), ".");
  const home = os.homedir();
  if (home && home !== "/") {
    out = out
      .split(`${home}/`)
      .join("~/")
      .replace(new RegExp(`${escapeRegex(home)}(?![\\w/.-])`, "g"), "~");
  }
  return out;
}

/**
 * One runner result → `{ infra, files }`. `infra` is a reason when the run
 * says nothing about the code (timeout, no report, nothing matched). `files`
 * maps a repo-relative path to `{ loadError }` or `{ cases: Map<name, …> }`.
 */
export function readRun(root, { exitCode, timedOut, report, stderr = "" }) {
  if (timedOut) return { infra: "the run timed out", files: new Map() };
  if (!report) {
    const tail = relativize(stripAnsi(stderr), root)
      .trim()
      .split("\n")
      .slice(-3)
      .join(" ");
    return {
      infra: `no jest report (exit ${exitCode})${tail ? `: ${tail}` : ""}`,
      files: new Map(),
    };
  }
  if (!report.numTotalTestSuites)
    return { infra: "no test file matched", files: new Map() };
  const files = new Map();
  for (const r of report.testResults) {
    const file = path.relative(root, r.name).split(path.sep).join("/");
    if (r.status === "failed" && !r.assertionResults?.length) {
      files.set(file, {
        loadError: trimMessage(
          dropLibraryFrames(
            relativize(r.message || "the suite failed to run", root)
          )
        ),
      });
    } else {
      const cases = new Map();
      for (const a of r.assertionResults ?? []) {
        cases.set(a.fullName, {
          status: a.status,
          caught: isCaughtFailure(
            a.failureDetails,
            (a.failureMessages ?? []).join("\n")
          ),
          message: pasteable(a.failureMessages, a.failureDetails, root),
        });
      }
      files.set(file, { cases });
    }
  }
  return { infra: null, files };
}

/** supertest's own assertion messages (status, body, header), from its source. */
// Matched against the whole message: util.inspect spreads a long body or
// header value over many lines.
const SUPERTEST_ASSERTIONS = [
  /^expected \d{3} "[^"]*", got \d{3} "/,
  /^expected one of "[^"]*", got \d{3} "/,
  /^expected .* response body, got /s,
  /^expected body .* to match \//s,
  /^expected "[^"]+" (?:matching .*, got "|of ".*", got "|header field$)/ms,
];

/**
 * Whether a failed case failed on an assertion, as jest 29's JSON reports it:
 *   - a jest expectation: `expect(…)` sets `matcherResult`; `rejects`,
 *     `resolves` and `expect.assertions` leave an `expect…` message;
 *   - Testing Library's element queries (getBy, findBy, waitFor) throw a
 *     TestingLibraryElementError;
 *   - supertest's `.expect(status | body | header)`.
 * Anything else (TypeError, ReferenceError, SyntaxError, Cannot find module,
 * ENOENT, a thrown Error) is a crash: "errored on old source".
 */
function isCaughtFailure(details, message) {
  const fromDetails = (details ?? []).some(
    (d) =>
      d &&
      typeof d === "object" &&
      ("matcherResult" in d ||
        d.name === "TestingLibraryElementError" ||
        /^expect[.(]/.test(stripAnsi(String(d.message ?? "")).trim()))
  );
  const text = stripAnsi(message ?? "").trim();
  const line = firstLine(text);
  // The first line names the error: a crash (TypeError: …) never counts,
  // whatever its later lines say.
  const supertest =
    /^(?:Error: )?expected /.test(line) &&
    SUPERTEST_ASSERTIONS.some((re) => re.test(text.replace(/^Error: /, "")));
  return fromDetails || /^TestingLibraryElementError:/.test(line) || supertest;
}

const firstLine = (s) =>
  s
    .split("\n")
    .find((l) => l.trim())
    ?.trim() ?? "";

/**
 * The verdict over every test file. `old` and `fix` are `readRun` results for
 * the old-source and fix runs; on a branch with a migration, integration
 * catches count as evidence only (the test database holds the new schema).
 */
export function classify({ tests, old, fix, migration }) {
  const caveats = migration
    ? [
        "This branch adds a migration and the test database wasn't reset: the old-source integration run used the fix's schema, so its results are evidence only.",
      ]
    : [];
  if (!tests.length) {
    return {
      verdict: "no proof",
      exitCode: EXIT.NO_PROOF,
      reasons: [
        "The branch has no new or changed tests. Record why no automated test can reproduce the bug.",
      ],
      rows: [],
      caveats,
    };
  }

  const infra = [...old, ...fix].map((r) => r.infra).filter(Boolean);
  const lookup = (runs, file) =>
    runs.map((r) => r.files.get(file)).find(Boolean);
  const rows = [];

  for (const { file, suite } of tests) {
    const before = lookup(old, file);
    const after = lookup(fix, file);
    if (!before || !after) {
      infra.push(`${file} was not run on the ${before ? "fix" : "old source"}`);
      continue;
    }
    if (after.loadError) {
      rows.push({
        file,
        name: "(suite)",
        label: "red on the fix",
        message: after.loadError,
      });
      continue;
    }
    for (const [name, a] of after.cases) {
      const b = before.loadError ? null : before.cases.get(name);
      let label;
      let message = "";
      if (a.status === "failed") {
        label = "red on the fix";
        message = a.message;
      } else if (a.status !== "passed") {
        continue; // skipped or todo on the fix: says nothing
      } else if (before.loadError) {
        label = "could not load on old source";
        message = before.loadError;
      } else if (b?.status === "failed" && !b.caught) {
        label = "errored on old source";
        message = b.message;
      } else if (b?.status === "failed") {
        label =
          migration && suite === "test:integration"
            ? "caught (evidence only: schema caveat)"
            : "caught";
        message = b.message;
      } else if (b?.status === "passed") {
        label = "not caught";
      } else {
        label = "new on the fix";
      }
      rows.push({ file, name, label, message });
    }
  }

  const named = (label) => [
    ...new Set(
      rows.filter((r) => r.label === label).map((r) => `${r.file} › ${r.name}`)
    ),
  ];

  if (infra.length) {
    return {
      verdict: "infrastructure",
      exitCode: EXIT.PRECONDITION,
      reasons: [...new Set(infra)].map(
        (r) =>
          `Infrastructure, not proof: ${boundReason(r)}. Fix it and re-run.`
      ),
      rows,
      caveats,
    };
  }
  if (rows.some((r) => r.label === "red on the fix")) {
    return {
      verdict: "red on the fix",
      exitCode: EXIT.NO_PROOF,
      reasons: [`Failing on the fix: ${named("red on the fix").join(", ")}.`],
      rows,
      caveats,
    };
  }
  if (rows.some((r) => r.label === "caught")) {
    return {
      verdict: "proven",
      exitCode: EXIT.PROVEN,
      reasons: [],
      rows,
      caveats,
    };
  }
  const reasons = [];
  const evidence = named("caught (evidence only: schema caveat)");
  if (evidence.length)
    reasons.push(
      `Caught only by integration tests on a migration branch (evidence, not proof): ${evidence.join(", ")}.`
    );
  const unloaded = [
    ...new Set(
      rows
        .filter((r) => r.label === "could not load on old source")
        .map((r) => `${r.file} (${firstLine(r.message)})`)
    ),
  ];
  if (unloaded.length)
    reasons.push(`Could not load on the old source: ${unloaded.join(", ")}.`);
  const errored = named("errored on old source");
  if (errored.length)
    reasons.push(
      `Errored on the old source, a crash rather than a failed assertion (not proof): ${errored.join(", ")}. Make the test assert the behaviour the bug breaks, so the old source fails an assertion.`
    );
  const passing = named("not caught");
  if (passing.length)
    reasons.push(
      `Pass on the old source too: ${passing.join(", ")}. Improve the test, or record why no automated test can reproduce the bug.`
    );
  if (!reasons.length)
    reasons.push("No test case ran on both the old source and the fix.");
  return {
    verdict: "no proof",
    exitCode: EXIT.NO_PROOF,
    reasons,
    rows,
    caveats,
  };
}

/** The section `/smoke` pastes into the smoke doc. Its box stays unchecked. */
export function renderMarkdown({
  headingLevel = 2,
  baseRef,
  mergeBase,
  command,
  result,
  manifests = [],
}) {
  const out = [
    `${"#".repeat(headingLevel)} Regression proof`,
    "",
    "- [ ] Proof reviewed — backend",
    "",
    `**Verdict: ${result.verdict}.** Base \`${baseRef}\`, merge base \`${mergeBase.slice(0, 8)}\`. Command: \`${command}\``,
  ];
  for (const r of result.reasons) out.push("", r);
  const caveats = [...result.caveats];
  if (manifests.length)
    caveats.push(
      `The old source ran with the branch's dependencies (${manifests.join(", ")} kept).`
    );
  for (const c of caveats) out.push("", `Caveat: ${c}`);
  // Infrastructure says nothing about the code: the cases are only counted.
  if (result.verdict === "infrastructure") {
    const counts = new Map();
    for (const r of result.rows)
      counts.set(r.label, (counts.get(r.label) ?? 0) + 1);
    if (counts.size)
      out.push(
        "",
        `Cases that did run: ${[...counts].map(([label, n]) => `${n} ${label}`).join(", ")}. None of it counts until the run is complete.`
      );
    return out.join("\n") + "\n";
  }
  // A proven section shows what caught the bug; the cases that pass on both
  // sources are only counted. With nothing caught, they're all named.
  const shown =
    result.verdict === "proven"
      ? result.rows.filter((r) => r.label !== "not caught")
      : result.rows;
  const passedBoth = result.rows.length - shown.length;
  if (shown.length) {
    out.push("", "| Test | Result |", "|---|---|");
    for (const r of shown)
      out.push(
        `| \`${r.file}\` › ${r.name.replace(/\|/g, "\\|")} | ${r.label} |`
      );
  }
  if (passedBoth) {
    out.push(
      "",
      `${passedBoth} other case${passedBoth === 1 ? "" : "s"} in these files passed on both sources.`
    );
  }
  for (const r of result.rows.filter(
    (row) => row.message && row.label !== "not caught"
  )) {
    const where =
      r.label === "red on the fix" ? "on the fix" : "on the old source";
    out.push(
      "",
      `\`${r.file}\` › ${r.name}, ${where}:`,
      "",
      "```text",
      r.message,
      "```"
    );
  }
  return out.join("\n") + "\n";
}

// ── Git ─────────────────────────────────────────────────────────────────────

function git(root, args) {
  return execFileSync("git", ["-C", root, ...args], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

function tryGit(root, args) {
  try {
    return git(root, args);
  } catch {
    return null;
  }
}

const statePath = (root) =>
  path.join(git(root, ["rev-parse", "--absolute-git-dir"]), STATE_FILE);

/**
 * The PR's base and the merge base with it. `override` (a PR's
 * `origin/<baseRefName>`) wins; otherwise the candidate among origin/main
 * and origin/epic/* with the fewest commits from its merge base to HEAD,
 * main on a tie. Fails closed when there is no merge base.
 */
export function resolveBase(root, { override, fetch = true } = {}) {
  if (fetch) {
    tryGit(root, [
      "fetch",
      "-q",
      "origin",
      "main",
      "+refs/heads/epic/*:refs/remotes/origin/epic/*",
    ]);
  }
  const refs = override
    ? [override]
    : [
        "origin/main",
        ...git(root, [
          "for-each-ref",
          "--format=%(refname:short)",
          "refs/remotes/origin/epic/",
        ])
          .split("\n")
          .filter(Boolean),
      ];
  let best = null;
  for (const ref of refs) {
    const mergeBase = tryGit(root, ["merge-base", "HEAD", ref]);
    if (!mergeBase) continue;
    const distance = Number(
      git(root, ["rev-list", "--count", `${mergeBase}..HEAD`])
    );
    if (!best || distance < best.distance) best = { ref, mergeBase, distance };
  }
  if (!best) {
    throw new ProofError(
      `no merge base with ${refs.join(", ")}. Fetch the base branch (git fetch origin main) or pass --base <ref>.`
    );
  }
  const reason = override
    ? "given with --base"
    : `${best.distance} commit(s) from its merge base to HEAD, the fewest of ${refs.length} candidate(s)`;
  return { ref: best.ref, mergeBase: best.mergeBase, reason };
}

function changesSince(root, mergeBase) {
  return parseNameStatus(
    git(root, ["diff", "--name-status", "--no-renames", mergeBase, "HEAD"])
  );
}

function assertNoState(root) {
  if (fs.existsSync(statePath(root))) {
    throw new ProofError(
      `an earlier run didn't put the source back (${STATE_FILE} is in the git directory). ` +
        "Run `npm run regression-proof -- --restore` first."
    );
  }
}

/** `git status --porcelain` lines, every untracked file listed. */
function porcelainAll(root) {
  return git(root, ["status", "--porcelain", "--untracked-files=all"])
    .split("\n")
    .filter(Boolean);
}

function assertClean(root) {
  const dirty = git(root, ["status", "--porcelain"]);
  if (dirty) {
    throw new ProofError(
      `the working tree isn't clean; commit or remove these first:\n${dirty}`
    );
  }
}

const revertedPaths = (revert) => [
  ...revert.modified,
  ...revert.added,
  ...revert.deleted,
];

/**
 * Refuses when a path the swap writes or removes is on disk as an untracked
 * or ignored file (or sits under one), which the swap would clobber.
 */
function assertNothingInTheWay(root, revert) {
  const paths = revertedPaths(revert);
  const ancestors = new Set();
  for (const file of paths) {
    for (
      let dir = path.posix.dirname(file);
      dir !== ".";
      dir = path.posix.dirname(dir)
    ) {
      const stat = statOf(root, dir);
      if (stat && !stat.isDirectory()) ancestors.add(dir);
    }
  }
  const candidates = [...paths, ...ancestors];
  if (!candidates.length) return;
  const found = git(root, [
    "status",
    "--porcelain",
    "--untracked-files=all",
    "--ignored=matching",
    "--",
    ...candidates,
  ])
    .split("\n")
    .filter((l) => l.startsWith("??") || l.startsWith("!!"))
    .map((l) => l.slice(3));
  if (found.length) {
    throw new ProofError(
      `untracked or ignored files sit where the old source goes; move them first: ${found.join(", ")}`
    );
  }
}

/**
 * What a commit holds at `file` as `<mode> <blob>` (100644, 100755 or 120000
 * for a symlink), or null (absent, or a folder there).
 */
function blobAt(root, rev, file) {
  const m = /^(\d+) blob ([0-9a-f]+)\t/.exec(
    git(root, ["ls-tree", rev, "--", file])
  );
  return m ? `${m[1]} ${m[2]}` : null;
}

/** `lstat`, or null when nothing is there (including under a file). */
function statOf(root, file) {
  try {
    return fs.lstatSync(path.join(root, file));
  } catch {
    return null;
  }
}

/**
 * What the working tree holds at `file`, in `blobAt`'s form, or null (absent,
 * or a folder). A symlink, dangling or not, is its target, as git stores it.
 */
function blobOnDisk(root, file) {
  const stat = statOf(root, file);
  if (!stat || stat.isDirectory()) return null;
  const { fileMode } = gitModes(root);
  if (stat.isSymbolicLink()) {
    const target = fs.readlinkSync(path.join(root, file));
    const blob = execFileSync("git", ["-C", root, "hash-object", "--stdin"], {
      encoding: "utf8",
      input: target,
    }).trim();
    return `120000 ${blob}`;
  }
  const mode = fileMode && stat.mode & 0o100 ? "100755" : "100644";
  return `${mode} ${git(root, ["hash-object", "--", file])}`;
}

/**
 * Whether git tracks the exec bit and writes links as links here. With
 * core.fileMode false git compares content only; with core.symlinks false
 * it writes a link entry as a plain file holding the target.
 */
function gitModes(root) {
  const flag = (name) => {
    try {
      return git(root, ["config", "--type=bool", name]) !== "false";
    } catch {
      return true; // unset: git's default
    }
  };
  return { fileMode: flag("core.fileMode"), symlinks: flag("core.symlinks") };
}

/**
 * Whether the file on disk is this tree entry ("<mode> <blob>" or null), the
 * way git sees it under core.fileMode and core.symlinks.
 */
function onDiskIs(root, current, entry) {
  if (current === entry) return true;
  if (current === null || entry === null) return false;
  const { fileMode, symlinks } = gitModes(root);
  const normal = (value) => {
    let [mode, blob] = value.split(" ");
    if (!symlinks && mode === "120000") mode = "100644";
    if (!fileMode && mode === "100755") mode = "100644";
    return `${mode} ${blob}`;
  };
  return normal(current) === normal(entry);
}

/** Removes a file, then each parent folder the removal left empty. */
function removeFile(root, file) {
  fs.rmSync(path.join(root, file), { force: true });
  for (
    let dir = path.posix.dirname(file);
    dir !== ".";
    dir = path.posix.dirname(dir)
  ) {
    try {
      fs.rmdirSync(path.join(root, dir));
    } catch {
      break; // not empty, or already gone
    }
  }
}

function restorePaths(root, source, files) {
  if (files.length)
    git(root, ["restore", `--source=${source}`, "--worktree", "--", ...files]);
}

/**
 * Puts the reverted source back at its merge-base version, recording each
 * path's merge-base and branch blobs first. Files the branch added go before
 * the merge-base files come back, so a file ↔ folder swap works.
 */
export function revertSource(root, { mergeBase, head, revert }) {
  const entries = revertedPaths(revert).map((file) => ({
    file,
    reverted: blobAt(root, mergeBase, file),
    branch: blobAt(root, head, file),
  }));
  fs.writeFileSync(
    statePath(root),
    JSON.stringify({ mergeBase, head, revert, entries }, null, 2)
  );
  for (const file of revert.added) removeFile(root, file);
  restorePaths(root, mergeBase, [...revert.modified, ...revert.deleted]);
}

function readState(root) {
  const file = statePath(root);
  if (!fs.existsSync(file)) return null;
  try {
    const state = JSON.parse(fs.readFileSync(file, "utf8"));
    if (!Array.isArray(state?.entries)) throw new Error("no entries list");
    return state;
  } catch (error) {
    throw new ProofError(
      `the state file ${file} is corrupt (${firstLine(error.message)}), so the script can't tell what it reverted. ` +
        "Check `git status`: put any reverted source back with `git restore --source=HEAD --worktree -- <path>` " +
        "(and remove files the branch deletes), then delete that file.",
      EXIT.RESTORE_FAILED
    );
  }
}

function writeState(root, state) {
  fs.writeFileSync(statePath(root), JSON.stringify(state, null, 2));
}

/** Library packages whose dist may hold the old source until rebuilt, or null. */
export function pendingRebuild(root) {
  return readState(root)?.rebuildPending ?? null;
}

function markRebuildPending(root, dirs) {
  writeState(root, { ...readState(root), rebuildPending: dirs });
}

/**
 * Clears the marker after a successful rebuild, and with it the state file.
 * While reverted paths remain the marker stays: the build saw old source.
 */
function clearRebuildPending(root) {
  const state = readState(root);
  if (state && !state.entries.length) fs.rmSync(statePath(root));
}

/** Whether reverted paths are still waiting to be put back. */
const entriesRemain = (root) => Boolean(readState(root)?.entries.length);

/**
 * Puts the branch's source back from the state file, touching only the
 * reverted paths. A path edited since the revert is left as it is and named.
 * Returns the state (`revert`, `rebuildPending`), or null when there was
 * nothing to restore. The state file stays while a rebuild is pending.
 */
export function restoreSource(root) {
  const stateFile = statePath(root);
  const state = readState(root);
  if (!state) return null;
  // No paths left: the source is back, so nothing here can be dirty or
  // moved. The caller rebuilds if a rebuild is pending; else nothing's left.
  if (!state.entries.length) {
    if (!state.rebuildPending?.length) fs.rmSync(stateFile);
    return state;
  }
  const now = git(root, ["rev-parse", "HEAD"]);
  if (now !== state.head) {
    throw new ProofError(
      `HEAD moved from ${state.head.slice(0, 8)} to ${now.slice(0, 8)} since the source was reverted. ` +
        `Check out ${state.head.slice(0, 8)}, then run \`npm run regression-proof -- --restore\`.`,
      EXIT.RESTORE_FAILED
    );
  }
  const toRemove = [];
  const toRestore = [];
  const edited = [];
  for (const e of state.entries) {
    const current = blobOnDisk(root, e.file);
    // Already the branch's version: exactly, or as git sees it when that
    // can't be the reverted version too (a mode-only change under
    // core.fileMode=false is always restored, to put the mode back).
    if (
      current === e.branch ||
      (onDiskIs(root, current, e.branch) &&
        !onDiskIs(root, e.reverted, e.branch))
    )
      continue;
    if (!onDiskIs(root, current, e.reverted)) edited.push(e);
    else if (e.branch === null) toRemove.push(e.file);
    else toRestore.push(e.file);
  }
  try {
    for (const file of toRemove) removeFile(root, file);
    restorePaths(root, "HEAD", toRestore);
    for (const e of state.entries) {
      if (toRestore.includes(e.file)) setExecBit(root, e.file, e.branch);
    }
  } catch (error) {
    throw new ProofError(
      `couldn't restore the branch's source: ${firstLine(error.message)}`,
      EXIT.RESTORE_FAILED
    );
  }
  if (edited.length) {
    fs.writeFileSync(
      stateFile,
      JSON.stringify({ ...state, entries: edited }, null, 2)
    );
    const how = edited
      .map((e) =>
        e.branch === null
          ? `${e.file} (the branch deletes it: remove it)`
          : `${e.file} (take the branch's version: git restore --source=HEAD --worktree -- ${e.file})`
      )
      .join("; ");
    throw new ProofError(
      `these reverted paths were edited while the proof ran, so they were left as they are: ${how}. ` +
        "Keep a copy of your edit, do that, then run `npm run regression-proof -- --restore`.",
      EXIT.RESTORE_FAILED
    );
  }
  const dirty = git(root, [
    "status",
    "--porcelain",
    "--",
    ...state.entries.map((e) => e.file),
  ]);
  if (dirty) {
    throw new ProofError(
      `the reverted paths aren't clean after the restore:\n${dirty}`,
      EXIT.RESTORE_FAILED
    );
  }
  if (state.rebuildPending?.length) writeState(root, { ...state, entries: [] });
  else fs.rmSync(stateFile);
  return state;
}

/**
 * Sets a restored regular file's exec bits to its tree entry's mode, as a
 * fresh checkout would: git may leave the old mode when core.fileMode=false.
 */
function setExecBit(root, file, entry) {
  const mode = entry?.split(" ")[0];
  if (mode !== "100755" && mode !== "100644") return;
  const full = path.join(root, file);
  const stat = fs.lstatSync(full);
  if (!stat.isFile()) return;
  const current = stat.mode & 0o777;
  const wanted =
    mode === "100755" ? current | ((current & 0o444) >> 2) : current & ~0o111;
  if (wanted !== current) fs.chmodSync(full, wanted);
}

/**
 * `--restore`: puts the source back, then rebuilds while a rebuild is
 * pending, even when the source was already back. Resolves to `{ ok }`, or
 * `{ ok: false, command }` with the build command to run by hand.
 */
export async function restoreAll(root, builder, libraries) {
  let state;
  try {
    state = restoreSource(root);
  } catch (error) {
    if (error instanceof ProofError) throw error;
    throw new ProofError(
      `couldn't restore the branch's source: ${firstLine(error.message ?? String(error))}`,
      EXIT.RESTORE_FAILED
    );
  }
  if (!state) return { ok: true, nothing: true };
  let dirs = state.rebuildPending ?? [];
  if (libraries && dirs.length) {
    const unknown = dirs.filter((d) => !libraries.has(d));
    const now = git(root, ["rev-parse", "HEAD"]);
    if (unknown.length && now !== state.head) {
      throw new ProofError(
        `${unknown.join(", ")} isn't a library package at ${now.slice(0, 8)}, and HEAD moved from ${state.head.slice(0, 8)} since the run. ` +
          `Check out ${state.head.slice(0, 8)}, then run \`npm run regression-proof -- --restore\`.`,
        EXIT.RESTORE_FAILED
      );
    }
    // Not a library in this checkout: nothing of it to rebuild.
    dirs = dirs.filter((d) => libraries.has(d));
    if (!dirs.length) {
      fs.rmSync(statePath(root));
      return { ok: true, rebuilt: [] };
    }
    writeState(root, { ...state, entries: [], rebuildPending: dirs });
  }
  if (dirs.length && !entriesRemain(root)) {
    const built = await builder(dirs);
    if (!built.ok)
      return { ok: false, command: built.command, error: built.error };
    clearRebuildPending(root);
  }
  return { ok: true, rebuilt: dirs };
}

/** The turbo build for these library dirs (`names`: dir → package name). */
export function buildArgs(dirs, names) {
  const unknown = dirs.filter((d) => !names.get(d));
  if (unknown.length) {
    throw new ProofError(
      `${unknown.join(", ")} isn't a library package in this checkout, so there's nothing to build`,
      EXIT.RESTORE_FAILED
    );
  }
  return [
    "turbo",
    "run",
    "build",
    ...dirs.map((d) => `--filter=${names.get(d)}`),
    "--output-logs=errors-only",
  ];
}

export const buildCommand = (dirs, names) =>
  ["npx", ...buildArgs(dirs, names)].join(" ");

/** The npm arguments for one jest run. `--ci` keeps jest from writing snapshots. */
export function jestArgs(run, outputFile) {
  return [
    "run",
    run.suite,
    "--workspace",
    run.pkg,
    "--",
    "--ci",
    "--testPathPattern",
    run.pattern,
    "--json",
    "--outputFile",
    outputFile,
  ];
}

/**
 * Runs `fn` with the source reverted, restoring it however `fn` ends. A
 * revert that fails partway is put back before the error is raised.
 */
export async function withRevertedSource(root, args, fn) {
  assertNoState(root);
  assertClean(root);
  assertNothingInTheWay(root, args.revert);
  try {
    revertSource(root, args);
  } catch (error) {
    restoreOrFail(root);
    throw new ProofError(
      `the revert failed partway (${firstLine(error.message)}); the branch's source is back`
    );
  }
  try {
    return await fn();
  } finally {
    restoreOrFail(root);
  }
}

/** restoreSource, with anything it throws reported as RESTORE_FAILED. */
function restoreOrFail(root) {
  try {
    restoreSource(root);
  } catch (error) {
    if (error instanceof ProofError) throw error;
    throw new ProofError(
      `couldn't restore the branch's source: ${firstLine(error.message ?? String(error))}`,
      EXIT.RESTORE_FAILED
    );
  }
}

// ── Processes ───────────────────────────────────────────────────────────────

const ACTIVE_GROUPS = new Set();

/** Kills every process group `spawnGroup` still has running. */
export function killActiveGroups(sig = "SIGKILL") {
  for (const pid of ACTIVE_GROUPS) {
    try {
      process.kill(-pid, sig);
    } catch {
      // already gone
    }
  }
}

/**
 * Runs a command in its own process group and resolves when it exits, not
 * when its pipes close (a leftover grandchild can hold those open). A
 * timeout or an abort sends the group SIGTERM, then SIGKILL after `graceMs`;
 * whatever the command leaves behind is killed when it exits.
 */
export function spawnGroup(
  cmd,
  args,
  { cwd, timeoutMs, graceMs = 5000, signal, echo = false } = {}
) {
  return new Promise((resolve) => {
    let output = "";
    let timedOut = false;
    let aborted = false;
    let settled = false;
    let graceTimer = null;
    let drainTimer = null;
    const child = spawn(cmd, args, {
      cwd,
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    if (child.pid) ACTIVE_GROUPS.add(child.pid);
    const keep = (chunk) => {
      if (echo) process.stderr.write(chunk);
      output = (output + chunk).slice(-8000);
    };
    child.stdout.on("data", keep);
    child.stderr.on("data", keep);
    const killGroup = (sig) => {
      try {
        process.kill(-child.pid, sig);
      } catch {
        // the group is already gone
      }
    };
    const stop = () => {
      killGroup("SIGTERM");
      graceTimer = setTimeout(() => killGroup("SIGKILL"), graceMs);
    };
    const timer = timeoutMs
      ? setTimeout(() => {
          timedOut = true;
          stop();
        }, timeoutMs)
      : null;
    const onAbort = () => {
      aborted = true;
      stop();
    };
    if (signal?.aborted) onAbort();
    else signal?.addEventListener("abort", onAbort, { once: true });
    let exitCode = null;
    const finish = () => {
      if (settled) return;
      settled = true;
      ACTIVE_GROUPS.delete(child.pid);
      clearTimeout(timer);
      clearTimeout(graceTimer);
      clearTimeout(drainTimer);
      signal?.removeEventListener("abort", onAbort);
      killGroup("SIGKILL");
      child.stdout.destroy();
      child.stderr.destroy();
      resolve({ exitCode, timedOut, aborted, output });
    };
    child.on("exit", (code) => {
      exitCode = code;
      drainTimer = setTimeout(finish, 250); // let buffered output arrive
    });
    child.on("close", finish);
    child.on("error", (error) => {
      output += error.message;
      finish();
    });
  });
}

/**
 * The ports this checkout's API may be on. First the one `npm run dev` uses:
 * `PORT` in apps/api/.env read the way dotenv reads it (quotes, comments,
 * `export`, last assignment wins), else 3001. Turbo's strict env mode keeps
 * an exported `PORT` from the dev task, but a workspace started on its own
 * sees it, so an exported `PORT` that differs is probed too.
 */
export function apiPorts(root, env = process.env) {
  const file = path.join(root, "apps/api/.env");
  const fromFile = fs.existsSync(file)
    ? parseEnv(fs.readFileSync(file, "utf8")).PORT
    : undefined;
  const port = (value) =>
    value && /^\d+$/.test(value.trim()) ? Number(value.trim()) : null;
  const ports = [port(fromFile) ?? 3001];
  const exported = port(env.PORT);
  if (exported !== null && exported !== ports[0]) ports.push(exported);
  return ports;
}

const listening = (port) =>
  new Promise((resolve) => {
    const socket = net.connect({ host: "127.0.0.1", port });
    const done = (result) => {
      socket.destroy();
      resolve(result);
    };
    socket.setTimeout(500, () => done(false));
    socket.once("connect", () => done(true));
    socket.once("error", () => done(false));
  });

/**
 * Refuses while this checkout's API port answers: a running dev stack would
 * reload onto the reverted source mid-run.
 */
export async function assertNoRunningStack(
  root,
  { allow = false, env = process.env } = {}
) {
  if (allow) return;
  for (const port of apiPorts(root, env)) {
    if (!(await listening(port))) continue;
    throw new ProofError(
      `something is listening on port ${port}, this checkout's API port. A running dev stack reloads onto the reverted source mid-run. ` +
        "Stop it and re-run (the smoke walk comes after the proof), or pass --allow-running-stack."
    );
  }
}

// ── The whole proof ─────────────────────────────────────────────────────────

/**
 * Runs the proof. `runner(run)` runs one `testRuns` entry and resolves to
 * `{ exitCode, timedOut, aborted, report, stderr }`; `builder(pkgDirs)`
 * rebuilds library packages and resolves to `{ ok, error, command }`. Both
 * are injected so the self-test never starts jest or a build. An aborted
 * `signal` stops at the next step: the source is restored and the libraries
 * rebuilt before the interruption is reported.
 */
export async function runProof({
  root,
  baseRef,
  mergeBase,
  libraries,
  runner,
  builder,
  signal,
  headingLevel = 2,
  command = "npm run regression-proof",
}) {
  assertNoState(root);
  assertClean(root);
  const before = new Set(porcelainAll(root));
  const head = git(root, ["rev-parse", "HEAD"]);
  const plan = planChanges(changesSince(root, mergeBase), { libraries });
  const runs = plan.tests.length ? testRuns(plan.tests) : [];
  const interrupted = () => new ProofError("interrupted", EXIT.INTERRUPTED);

  const rebuild = async () => {
    if (!plan.rebuild.length) return { ok: true };
    if (entriesRemain(root)) {
      throw new ProofError(
        "reverted paths are still waiting to be restored, so nothing was rebuilt. Run `npm run regression-proof -- --restore`",
        EXIT.RESTORE_FAILED
      );
    }
    const built = await builder(plan.rebuild);
    if (built.ok) clearRebuildPending(root);
    return built;
  };
  const rebuildFailed = (built, prefix) =>
    new ProofError(
      `${prefix}: the branch's source is back, but rebuilding ${plan.rebuild.join(", ")} failed (${firstLine(built.error ?? "")}). Run: ${built.command ?? "npx turbo run build"}, or npm run regression-proof -- --restore, which retries it`,
      EXIT.RESTORE_FAILED
    );

  const runAll = async () => {
    const results = [];
    for (const run of runs) {
      if (signal?.aborted) throw interrupted();
      const out = await runner(run);
      if (out.aborted || signal?.aborted) throw interrupted();
      results.push(readRun(root, out));
    }
    return results;
  };

  let old = [];
  let fix = [];
  if (runs.length) {
    let builtOld = false;
    try {
      old = await withRevertedSource(
        root,
        { mergeBase, head, revert: plan.revert },
        async () => {
          if (signal?.aborted) throw interrupted();
          if (plan.rebuild.length) {
            builtOld = true;
            markRebuildPending(root, plan.rebuild);
            const built = await builder(plan.rebuild);
            if (signal?.aborted) throw interrupted();
            if (!built.ok) {
              return [
                {
                  infra: `the old-source build failed: ${firstLine(built.error ?? "")}`,
                  files: new Map(),
                },
              ];
            }
          }
          return runAll();
        }
      );
    } catch (error) {
      if (error.exitCode === EXIT.RESTORE_FAILED || !builtOld) {
        if (error.exitCode === EXIT.INTERRUPTED) {
          throw new ProofError(
            "interrupted: the branch's source is back (no builds to redo)",
            EXIT.INTERRUPTED
          );
        }
        throw error;
      }
      const built = await rebuild();
      const prefix =
        error.exitCode === EXIT.INTERRUPTED ? "interrupted" : error.message;
      if (!built.ok) throw rebuildFailed(built, prefix);
      if (error.exitCode === EXIT.INTERRUPTED) {
        throw new ProofError(
          "interrupted: the branch's source and builds are back",
          EXIT.INTERRUPTED
        );
      }
      throw error;
    }
    const built = await rebuild();
    if (signal?.aborted) {
      if (!built.ok) throw rebuildFailed(built, "interrupted");
      throw new ProofError(
        "interrupted: the branch's source and builds are back",
        EXIT.INTERRUPTED
      );
    }
    fix = built.ok
      ? await runAll().catch((error) => {
          if (error.exitCode === EXIT.INTERRUPTED) {
            throw new ProofError(
              "interrupted: the branch's source and builds are back",
              EXIT.INTERRUPTED
            );
          }
          throw error;
        })
      : [
          {
            infra: `the fix build failed: ${firstLine(built.error ?? "")}; run ${built.command ?? "npx turbo run build"}, or npm run regression-proof -- --restore, which retries it`,
            files: new Map(),
          },
        ];
  }
  const result = classify({
    tests: plan.tests,
    old,
    fix,
    migration: plan.migration,
  });
  // Anything the runs left outside the reverted paths (a written snapshot,
  // a cache file): reported, so "clean" is only ever said when it's true.
  const reverted = new Set(revertedPaths(plan.revert));
  const strayChanges = porcelainAll(root).filter(
    (line) => !before.has(line) && !reverted.has(line.slice(3))
  );
  if (strayChanges.length) {
    result.caveats.push(
      `The run left changes outside the reverted paths; check them before committing: ${strayChanges.join(", ")}.`
    );
  }
  const markdown = relativize(
    renderMarkdown({
      headingLevel,
      baseRef,
      mergeBase,
      command,
      result,
      manifests: plan.manifests,
    }),
    root
  );
  return { plan, result, markdown, strayChanges };
}
