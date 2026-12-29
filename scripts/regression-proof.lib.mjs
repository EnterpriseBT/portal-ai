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

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const EXIT = {
  PROVEN: 0,
  NO_PROOF: 1,
  USAGE: 2,
  PRECONDITION: 3,
  RESTORE_FAILED: 4,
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

const escapeAll = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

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
    .replace(new RegExp(`${escapeAll(root)}(?![\\w/.-])`, "g"), ".");
  const home = os.homedir();
  if (home && home !== "/") {
    out = out
      .split(`${home}/`)
      .join("~/")
      .replace(new RegExp(`${escapeAll(home)}(?![\\w/.-])`, "g"), "~");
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
          relativize(r.message || "the suite failed to run", root)
        ),
      });
    } else {
      const cases = new Map();
      for (const a of r.assertionResults ?? []) {
        cases.set(a.fullName, {
          status: a.status,
          message: trimMessage(
            relativize((a.failureMessages ?? []).join("\n"), root)
          ),
        });
      }
      files.set(file, { cases });
    }
  }
  return { infra: null, files };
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
        (r) => `Infrastructure, not proof: ${r}. Fix it and re-run.`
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

/** The branch's changes since the merge base. */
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

function assertClean(root) {
  const dirty = git(root, ["status", "--porcelain"]);
  if (dirty) {
    throw new ProofError(
      `the working tree isn't clean; commit or remove these first:\n${dirty}`
    );
  }
}

function restorePaths(root, source, files) {
  if (files.length)
    git(root, ["restore", `--source=${source}`, "--worktree", "--", ...files]);
}

/** Puts the reverted source back at its merge-base version, recording it first. */
export function revertSource(root, { mergeBase, head, revert }) {
  fs.writeFileSync(
    statePath(root),
    JSON.stringify({ mergeBase, head, revert }, null, 2)
  );
  restorePaths(root, mergeBase, [...revert.modified, ...revert.deleted]);
  for (const file of revert.added)
    fs.rmSync(path.join(root, file), { force: true });
}

/**
 * Puts the branch's source back from the state file, then checks the tree.
 * Returns the reverted paths, or null when there was nothing to restore.
 */
export function restoreSource(root) {
  const file = statePath(root);
  if (!fs.existsSync(file)) return null;
  const { head, revert } = JSON.parse(fs.readFileSync(file, "utf8"));
  const now = git(root, ["rev-parse", "HEAD"]);
  if (now !== head) {
    throw new ProofError(
      `HEAD moved from ${head.slice(0, 8)} to ${now.slice(0, 8)} since the source was reverted. ` +
        `Check out ${head.slice(0, 8)}, then run \`npm run regression-proof -- --restore\`.`,
      EXIT.RESTORE_FAILED
    );
  }
  try {
    restorePaths(root, "HEAD", [...revert.modified, ...revert.added]);
    for (const f of revert.deleted)
      fs.rmSync(path.join(root, f), { force: true });
  } catch (error) {
    throw new ProofError(
      `couldn't restore the branch's source: ${error.message}`,
      EXIT.RESTORE_FAILED
    );
  }
  const dirty = git(root, ["status", "--porcelain"]);
  if (dirty) {
    throw new ProofError(
      `the tree isn't clean after the restore:\n${dirty}`,
      EXIT.RESTORE_FAILED
    );
  }
  fs.rmSync(file);
  return revert;
}

/** Runs `fn` with the source reverted, restoring it however `fn` ends. */
export async function withRevertedSource(root, args, fn) {
  assertNoState(root);
  assertClean(root);
  revertSource(root, args);
  try {
    return await fn();
  } finally {
    restoreSource(root);
  }
}

// ── The whole proof ─────────────────────────────────────────────────────────

/**
 * Runs the proof. `runner(run)` runs one `testRuns` entry and resolves to
 * `{ exitCode, timedOut, report, stderr }`; `builder(pkgDirs)` rebuilds
 * library packages and resolves to `{ ok, error }`. Both are injected so the
 * self-test never starts jest or a build.
 */
export async function runProof({
  root,
  baseRef,
  mergeBase,
  libraries,
  runner,
  builder,
  headingLevel = 2,
  command = "npm run regression-proof",
}) {
  assertNoState(root);
  assertClean(root);
  const head = git(root, ["rev-parse", "HEAD"]);
  const plan = planChanges(changesSince(root, mergeBase), { libraries });
  const runs = plan.tests.length ? testRuns(plan.tests) : [];

  const phase = async (name) => {
    if (plan.rebuild.length) {
      const built = await builder(plan.rebuild);
      if (!built.ok)
        return [
          {
            infra: `the ${name} build failed: ${firstLine(built.error ?? "")}`,
            files: new Map(),
          },
        ];
    }
    const results = [];
    for (const run of runs) results.push(readRun(root, await runner(run)));
    return results;
  };

  let old = [];
  let fix = [];
  if (runs.length) {
    old = await withRevertedSource(
      root,
      { mergeBase, head, revert: plan.revert },
      async () => phase("old-source")
    );
    fix = await phase("fix");
  }
  const result = classify({
    tests: plan.tests,
    old,
    fix,
    migration: plan.migration,
  });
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
  return { plan, result, markdown };
}
