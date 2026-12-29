#!/usr/bin/env node
/**
 * Tests for scripts/regression-proof.lib.mjs (#1478). Git runs for real, in
 * temporary repositories; the test runner and the package builder are fakes,
 * so no jest suite and no build ever starts from here.
 *
 * Usage: npm run lint:regression-proof
 */

import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import {
  EXIT,
  ProofError,
  STATE_FILE,
  classify,
  classifyPath,
  parseNameStatus,
  planChanges,
  readRun,
  relativize,
  renderMarkdown,
  resolveBase,
  restoreSource,
  revertSource,
  runProof,
  stripAnsi,
  testPathPattern,
  testRuns,
  trimMessage,
  withRevertedSource,
} from "./regression-proof.lib.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const LIB = pathToFileURL(path.join(HERE, "regression-proof.lib.mjs")).href;
const CLI = path.join(HERE, "regression-proof.mjs");

const cli = (root, ...args) =>
  spawnSync(process.execPath, [CLI, ...args], {
    cwd: root,
    env: GIT_ENV,
    encoding: "utf8",
  });

// ── Temp-repo helpers ───────────────────────────────────────────────────────

const GIT_ENV = {
  ...process.env,
  GIT_AUTHOR_NAME: "t",
  GIT_AUTHOR_EMAIL: "t@example.com",
  GIT_COMMITTER_NAME: "t",
  GIT_COMMITTER_EMAIL: "t@example.com",
};

const tmpRoots = [];

function git(root, ...args) {
  return execFileSync("git", ["-C", root, ...args], {
    encoding: "utf8",
    env: GIT_ENV,
  }).trim();
}

function write(root, file, text) {
  fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  fs.writeFileSync(path.join(root, file), text);
}

const read = (root, file) => fs.readFileSync(path.join(root, file), "utf8");
const exists = (root, file) => fs.existsSync(path.join(root, file));

function commitAll(root, message) {
  git(root, "add", "-A");
  git(root, "commit", "-q", "--allow-empty", "-m", message);
  return git(root, "rev-parse", "HEAD");
}

/**
 * A repo whose merge base holds the buggy source and whose HEAD (a fix
 * branch) modifies, adds and deletes source, and adds a test.
 */
function fixRepo({ migration = false } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "regression-proof-"));
  tmpRoots.push(root);
  git(root, "init", "-q", "-b", "main");
  write(
    root,
    "apps/web/src/sum.ts",
    "export const sum = (a, b) => a - b; // bug\n"
  );
  write(root, "apps/web/src/gone.ts", "export const gone = 1;\n");
  write(root, "README.md", "readme\n");
  const mergeBase = commitAll(root, "base");
  git(root, "update-ref", "refs/remotes/origin/main", mergeBase);
  git(root, "checkout", "-q", "-b", "fix/1-sum");
  write(
    root,
    "apps/web/src/sum.ts",
    "export const sum = (a, b) => a + b; // fixed\n"
  );
  write(root, "apps/web/src/added.ts", "export const added = 1;\n");
  fs.rmSync(path.join(root, "apps/web/src/gone.ts"));
  write(
    root,
    "apps/web/src/__tests__/sum.test.ts",
    "test('adds', () => {});\n"
  );
  write(root, "docs/X.condensed.md", "doc\n");
  if (migration) write(root, "apps/api/drizzle/0001_x.sql", "select 1;\n");
  if (migration) {
    write(
      root,
      "apps/api/src/__tests__/__integration__/x.integration.test.ts",
      "test('x', () => {});\n"
    );
  }
  const head = commitAll(root, "fix");
  return { root, mergeBase, head };
}

const status = (root) => git(root, "status", "--porcelain");
const stateExists = (root) =>
  fs.existsSync(
    path.join(git(root, "rev-parse", "--absolute-git-dir"), STATE_FILE)
  );

// ── Fake jest reports ───────────────────────────────────────────────────────

const abs = (root, file) => path.join(root, file);

function report(root, files) {
  return {
    numTotalTestSuites: files.length,
    testResults: files.map(({ file, cases = [], loadError }) =>
      loadError
        ? {
            name: abs(root, file),
            status: "failed",
            message: loadError,
            assertionResults: [],
          }
        : {
            name: abs(root, file),
            status: cases.some((c) => c.status === "failed")
              ? "failed"
              : "passed",
            message: "",
            assertionResults: cases.map((c) => ({
              fullName: c.name,
              status: c.status,
              failureMessages: c.message ? [c.message] : [],
            })),
          }
    ),
  };
}

const okRun = (root, files) => ({
  exitCode: 0,
  timedOut: false,
  report: report(root, files),
});

// ── Cases ───────────────────────────────────────────────────────────────────

const CASES = [];
const test = (name, fn) => CASES.push({ name, fn });

// Path sorting

test("a __tests__ *.test.ts is a unit test of its package", () => {
  assert.deepEqual(classifyPath("apps/api/src/__tests__/a/b.test.ts"), {
    kind: "test",
    pkg: "apps/api",
    suite: "test:unit",
  });
});

test("an api *.integration.test.ts under __integration__ runs in test:integration", () => {
  assert.deepEqual(
    classifyPath(
      "apps/api/src/__tests__/__integration__/routes/x.integration.test.ts"
    ),
    { kind: "test", pkg: "apps/api", suite: "test:integration" }
  );
});

test("integration setup files are test support, not tests", () => {
  assert.equal(
    classifyPath("apps/api/src/__tests__/__integration__/setup.ts").kind,
    "support"
  );
});

test("apps/web runs *.spec.tsx and *.test.tsx outside __tests__ too", () => {
  assert.equal(classifyPath("apps/web/src/components/X.spec.tsx").kind, "test");
  assert.equal(classifyPath("apps/web/src/components/X.test.tsx").kind, "test");
  assert.equal(
    classifyPath("packages/e2e/src/specs/login.spec.ts").kind,
    "support"
  );
});

test("fixtures, mocks, test-utils, stories and jest config are kept at the branch version", () => {
  for (const file of [
    "apps/web/src/__tests__/test-utils.tsx",
    "packages/spreadsheet-parsing/src/__tests__/fixtures/a.json",
    "apps/web/src/__tests__/__mocks__/styleMock.js",
    "apps/web/src/components/X.stories.tsx",
    "apps/api/jest.integration.config.js",
    "apps/web/jest.unit.sequencer.mjs",
  ]) {
    assert.equal(classifyPath(file).kind, "support", file);
  }
});

test("files outside apps/ and packages/, and markdown, are kept", () => {
  for (const file of [
    "docs/A.md",
    "scripts/x.mjs",
    ".claude/skills/smoke/SKILL.md",
    "apps/api/CLAUDE.md",
  ]) {
    assert.equal(classifyPath(file).kind, "outside", file);
  }
});

test("package manifests are kept with a caveat", () => {
  assert.equal(classifyPath("apps/api/package.json").kind, "manifest");
  assert.equal(classifyPath("package-lock.json").kind, "manifest");
});

test("shipped source, migrations and package fixtures are reverted", () => {
  for (const file of [
    "apps/web/src/views/Settings.view.tsx",
    "apps/api/drizzle/0174_x.sql",
    "apps/api/fixtures/demo/a.csv",
    "packages/core/src/ui/a.ts",
  ]) {
    assert.equal(classifyPath(file).kind, "source", file);
  }
});

test("parseNameStatus reads A/M/D and treats a type change as modified", () => {
  assert.deepEqual(parseNameStatus("A\ta.ts\nM\tb.ts\nD\tc.ts\nT\td.ts\n"), [
    { status: "A", file: "a.ts" },
    { status: "M", file: "b.ts" },
    { status: "D", file: "c.ts" },
    { status: "M", file: "d.ts" },
  ]);
});

test("planChanges sorts a diff into tests, reverts, rebuilds and caveats", () => {
  const plan = planChanges(
    parseNameStatus(
      [
        "M\tpackages/core/src/a.ts",
        "A\tpackages/core/src/new.ts",
        "D\tapps/web/src/old.ts",
        "A\tapps/web/src/__tests__/a.test.tsx",
        "M\tpackages/core/src/__tests__/b.test.ts",
        "D\tapps/web/src/__tests__/gone.test.tsx",
        "A\tapps/api/drizzle/0001_x.sql",
        "M\tapps/api/package.json",
        "A\tdocs/X.condensed.md",
      ].join("\n")
    ),
    { libraries: new Set(["packages/core"]) }
  );
  assert.deepEqual(plan.tests, [
    {
      file: "apps/web/src/__tests__/a.test.tsx",
      pkg: "apps/web",
      suite: "test:unit",
    },
    {
      file: "packages/core/src/__tests__/b.test.ts",
      pkg: "packages/core",
      suite: "test:unit",
    },
  ]);
  assert.deepEqual(plan.revert, {
    modified: ["packages/core/src/a.ts"],
    added: ["packages/core/src/new.ts", "apps/api/drizzle/0001_x.sql"],
    deleted: ["apps/web/src/old.ts"],
  });
  assert.deepEqual(plan.rebuild, ["packages/core"]);
  assert.deepEqual(plan.manifests, ["apps/api/package.json"]);
  assert.equal(plan.migration, true);
});

// Patterns and runs

test("an empty test list never builds a pattern (an empty one matches every suite)", () => {
  assert.throws(() => testPathPattern([]), ProofError);
});

test("the pattern is an escaped alternation of the files", () => {
  const pattern = testPathPattern([
    "apps/web/src/__tests__/a.test.tsx",
    "apps/web/src/b(1).test.ts",
  ]);
  const re = new RegExp(pattern);
  assert.ok(re.test("/repo/apps/web/src/__tests__/a.test.tsx"));
  assert.ok(re.test("/repo/apps/web/src/b(1).test.ts"));
  assert.ok(!re.test("/repo/apps/web/src/__tests__/aXtest.tsx"));
});

test("testRuns groups by package and suite", () => {
  const runs = testRuns([
    {
      file: "apps/api/src/__tests__/a.test.ts",
      pkg: "apps/api",
      suite: "test:unit",
    },
    {
      file: "apps/api/src/__tests__/__integration__/b.integration.test.ts",
      pkg: "apps/api",
      suite: "test:integration",
    },
    {
      file: "apps/api/src/__tests__/c.test.ts",
      pkg: "apps/api",
      suite: "test:unit",
    },
  ]);
  assert.deepEqual(
    runs.map((r) => [r.pkg, r.suite, r.files.length]),
    [
      ["apps/api", "test:unit", 2],
      ["apps/api", "test:integration", 1],
    ]
  );
});

test("pasted messages lose ANSI codes and stop at 20 lines", () => {
  assert.equal(stripAnsi("\u001b[31mred\u001b[39m"), "red");
  const long = Array.from({ length: 30 }, (_, i) => `line ${i}`).join("\n");
  const trimmed = trimMessage(long).split("\n");
  assert.equal(trimmed.length, 21);
  assert.match(trimmed[20], /10 more lines/);
});

// Outcome classification

const T = "apps/web/src/__tests__/a.test.tsx";
const ITEST = "apps/api/src/__tests__/__integration__/b.integration.test.ts";
const unitTest = { file: T, pkg: "apps/web", suite: "test:unit" };
const intTest = { file: ITEST, pkg: "apps/api", suite: "test:integration" };

function verdictOf({ tests = [unitTest], old, fix, migration = false }) {
  return classify({ tests, old, fix, migration });
}

test("caught: fails on the old source with an assertion, passes on the fix", () => {
  const root = "/r";
  const result = verdictOf({
    old: [
      readRun(
        root,
        okRun(root, [
          {
            file: T,
            cases: [
              { name: "adds", status: "failed", message: "expected 3, got -1" },
            ],
          },
        ])
      ),
    ],
    fix: [
      readRun(
        root,
        okRun(root, [{ file: T, cases: [{ name: "adds", status: "passed" }] }])
      ),
    ],
  });
  assert.equal(result.verdict, "proven");
  assert.equal(result.exitCode, EXIT.PROVEN);
  assert.equal(result.rows[0].label, "caught");
  assert.match(result.rows[0].message, /expected 3, got -1/);
});

test("could not load: a suite that fails to load on the old source is labelled, not proof", () => {
  const root = "/r";
  const result = verdictOf({
    old: [
      readRun(
        root,
        okRun(root, [
          { file: T, loadError: "Cannot find module '../added'\n  at x" },
        ])
      ),
    ],
    fix: [
      readRun(
        root,
        okRun(root, [{ file: T, cases: [{ name: "adds", status: "passed" }] }])
      ),
    ],
  });
  assert.equal(result.verdict, "no proof");
  assert.equal(result.exitCode, EXIT.NO_PROOF);
  assert.equal(result.rows[0].label, "could not load on old source");
  assert.match(result.rows[0].message, /Cannot find module/);
});

test("not caught: passing on both is named and is not proof", () => {
  const root = "/r";
  const pass = okRun(root, [
    { file: T, cases: [{ name: "adds", status: "passed" }] },
  ]);
  const result = verdictOf({
    old: [readRun(root, pass)],
    fix: [readRun(root, pass)],
  });
  assert.equal(result.verdict, "no proof");
  assert.equal(result.rows[0].label, "not caught");
  assert.match(result.reasons.join(" "), /a\.test\.tsx/);
});

test("red on the fix: a case failing on the fix stops the proof", () => {
  const root = "/r";
  const fail = okRun(root, [
    { file: T, cases: [{ name: "adds", status: "failed", message: "boom" }] },
  ]);
  const result = verdictOf({
    old: [readRun(root, fail)],
    fix: [readRun(root, fail)],
  });
  assert.equal(result.verdict, "red on the fix");
  assert.equal(result.exitCode, EXIT.NO_PROOF);
  assert.equal(result.rows[0].label, "red on the fix");
});

test("infrastructure: no report, a timeout or an unmatched file is never proof", () => {
  const root = "/r";
  const caughtFix = readRun(
    root,
    okRun(root, [{ file: T, cases: [{ name: "adds", status: "passed" }] }])
  );
  for (const run of [
    {
      exitCode: 1,
      timedOut: false,
      report: null,
      stderr: "ECONNREFUSED 127.0.0.1:5433",
    },
    { exitCode: null, timedOut: true, report: null },
    okRun(root, []),
  ]) {
    const result = verdictOf({ old: [readRun(root, run)], fix: [caughtFix] });
    assert.equal(result.verdict, "infrastructure");
    assert.equal(result.exitCode, EXIT.PRECONDITION);
  }
});

test("migration: an integration case caught on the old source is evidence only", () => {
  const root = "/r";
  const old = readRun(
    root,
    okRun(root, [
      {
        file: ITEST,
        cases: [{ name: "x", status: "failed", message: "422 != 200" }],
      },
    ])
  );
  const fix = readRun(
    root,
    okRun(root, [{ file: ITEST, cases: [{ name: "x", status: "passed" }] }])
  );
  const result = verdictOf({
    tests: [intTest],
    old: [old],
    fix: [fix],
    migration: true,
  });
  assert.equal(result.verdict, "no proof");
  assert.equal(result.rows[0].label, "caught (evidence only: schema caveat)");
  assert.match(result.caveats.join(" "), /schema/);
});

test("migration: a caught unit case still proves the fix", () => {
  const root = "/r";
  const old = readRun(
    root,
    okRun(root, [
      { file: T, cases: [{ name: "adds", status: "failed", message: "x" }] },
    ])
  );
  const fix = readRun(
    root,
    okRun(root, [{ file: T, cases: [{ name: "adds", status: "passed" }] }])
  );
  const result = verdictOf({ old: [old], fix: [fix], migration: true });
  assert.equal(result.verdict, "proven");
});

test("no tests: a fix with no new or changed tests says so", () => {
  const result = classify({ tests: [], old: [], fix: [], migration: false });
  assert.equal(result.verdict, "no proof");
  assert.match(result.reasons[0], /no new or changed tests/);
});

test("the markdown keeps the box unchecked and tagged backend", () => {
  const md = renderMarkdown({
    headingLevel: 3,
    baseRef: "origin/main",
    mergeBase: "abcdef1234567890",
    command: "npm run regression-proof",
    result: classify({ tests: [], old: [], fix: [], migration: false }),
  });
  assert.match(md, /^### Regression proof$/m);
  assert.match(md, /^- \[ \] Proof reviewed — backend$/m);
  assert.doesNotMatch(md, /\[x\]/i);
});

// Output shape

function provenWithPassers(passers) {
  const root = "/r";
  const cases = [
    { name: "catches the bug", status: "failed", message: "expected 3" },
    ...Array.from({ length: passers }, (_, i) => ({
      name: `old case ${i}`,
      status: "passed",
    })),
  ];
  const fixCases = cases.map((c) => ({ name: c.name, status: "passed" }));
  return classify({
    tests: [unitTest],
    old: [readRun(root, okRun(root, [{ file: T, cases }]))],
    fix: [readRun(root, okRun(root, [{ file: T, cases: fixCases }]))],
    migration: false,
  });
}

const md = (result) =>
  renderMarkdown({
    baseRef: "origin/main",
    mergeBase: "abcdef1234567890",
    command: "c",
    result,
  });

test("proven: the table lists the caught case and counts the cases that passed on both", () => {
  const out = md(provenWithPassers(10));
  assert.match(out, /catches the bug \| caught \|/);
  assert.doesNotMatch(out, /not caught/);
  assert.doesNotMatch(out, /old case 3/);
  assert.match(out, /10 other cases in these files passed on both sources\./);
  assert.match(
    md(provenWithPassers(1)),
    /1 other case in these files passed on both sources\./
  );
});

test("nothing caught: every not-caught case is listed by name", () => {
  const root = "/r";
  const cases = [
    { name: "first", status: "passed" },
    { name: "second", status: "passed" },
  ];
  const out = md(
    classify({
      tests: [unitTest],
      old: [readRun(root, okRun(root, [{ file: T, cases }]))],
      fix: [readRun(root, okRun(root, [{ file: T, cases }]))],
      migration: false,
    })
  );
  assert.match(out, /first \| not caught \|/);
  assert.match(out, /second \| not caught \|/);
  assert.doesNotMatch(out, /other case/);
});

test("paths are relative: the repo root, the temp report and the home dir are stripped", () => {
  const root = "/work/trees/scratch";
  const home = os.homedir();
  const report = path.join(os.tmpdir(), "regression-proof-123-456.json");
  const text = [
    `at Object.<anonymous> (${root}/apps/web/src/__tests__/a.test.tsx:324:41)`,
    `cwd ${root}`,
    `Test results written to: ${report}`,
    "Test results written to: ../../../../tmp/regression-proof-9-9.json",
    `config ${home}/.npmrc`,
  ].join("\n");
  const out = relativize(text, root);
  assert.match(out, /\(apps\/web\/src\/__tests__\/a\.test\.tsx:324:41\)/);
  assert.match(out, /^cwd \.$/m);
  assert.doesNotMatch(out, /regression-proof-\d+-\d+\.json/);
  assert.match(out, /<jest report>/);
  assert.match(out, /~\/\.npmrc/);
  assert.ok(!out.includes(root) && !out.includes(`${home}/`), out);
});

test("readRun relativizes failure messages, load errors and infrastructure reasons", () => {
  const root = "/work/trees/scratch";
  const caught = readRun(
    root,
    okRun(root, [
      {
        file: T,
        cases: [
          { name: "x", status: "failed", message: `at (${root}/${T}:1:2)` },
        ],
      },
    ])
  );
  assert.equal(caught.files.get(T).cases.get("x").message, `at (${T}:1:2)`);
  const unloaded = readRun(
    root,
    okRun(root, [
      { file: T, loadError: `Cannot find module (${root}/apps/web/src/x.ts)` },
    ])
  );
  assert.equal(
    unloaded.files.get(T).loadError,
    "Cannot find module (apps/web/src/x.ts)"
  );
  const infra = readRun(root, {
    exitCode: 1,
    timedOut: false,
    report: null,
    stderr: `boom in ${root}/apps/api`,
  });
  assert.ok(!infra.infra.includes(root), infra.infra);
});

// Base selection (real git)

test("base: a branch off main picks origin/main", () => {
  const { root, mergeBase } = fixRepo();
  git(root, "update-ref", "refs/remotes/origin/epic/other", mergeBase);
  const base = resolveBase(root, { fetch: false });
  assert.equal(base.ref, "origin/main");
  assert.equal(base.mergeBase, mergeBase);
});

test("base: an epic child picks its epic", () => {
  const { root, mergeBase } = fixRepo();
  git(root, "checkout", "-q", "-b", "epic/e", mergeBase);
  write(root, "apps/web/src/epic.ts", "export const e = 1;\n");
  const epicHead = commitAll(root, "epic work");
  git(root, "update-ref", "refs/remotes/origin/epic/e", epicHead);
  git(root, "checkout", "-q", "-b", "feat/2-child");
  write(root, "apps/web/src/child.ts", "export const c = 1;\n");
  commitAll(root, "child");
  const base = resolveBase(root, { fetch: false });
  assert.equal(base.ref, "origin/epic/e");
  assert.equal(base.mergeBase, epicHead);
});

test("base: an epic level with main ties, and main wins", () => {
  const { root, mergeBase } = fixRepo();
  git(root, "update-ref", "refs/remotes/origin/epic/e", mergeBase);
  assert.equal(resolveBase(root, { fetch: false }).ref, "origin/main");
});

test("base: --base wins, and a ref with no merge base fails closed", () => {
  const { root, mergeBase } = fixRepo();
  git(root, "update-ref", "refs/remotes/origin/epic/e", mergeBase);
  assert.equal(
    resolveBase(root, { fetch: false, override: "origin/epic/e" }).ref,
    "origin/epic/e"
  );
  const orphan = git(
    root,
    "commit-tree",
    git(root, "hash-object", "-t", "tree", "/dev/null"),
    "-m",
    "orphan"
  );
  git(root, "update-ref", "refs/remotes/origin/main", orphan);
  git(root, "update-ref", "-d", "refs/remotes/origin/epic/e");
  assert.throws(
    () => resolveBase(root, { fetch: false }),
    (e) => e instanceof ProofError && e.exitCode === EXIT.PRECONDITION
  );
});

// Revert and restore (real git)

function plannedRevert(root, mergeBase) {
  return planChanges(
    parseNameStatus(
      git(root, "diff", "--name-status", "--no-renames", mergeBase, "HEAD")
    ),
    {
      libraries: new Set(),
    }
  );
}

test("revert puts modified, added and deleted source back; restore leaves a clean tree", () => {
  const { root, mergeBase, head } = fixRepo();
  const plan = plannedRevert(root, mergeBase);
  revertSource(root, { mergeBase, head, revert: plan.revert });
  assert.match(read(root, "apps/web/src/sum.ts"), /bug/);
  assert.ok(!exists(root, "apps/web/src/added.ts"));
  assert.ok(exists(root, "apps/web/src/gone.ts"));
  assert.ok(exists(root, "apps/web/src/__tests__/sum.test.ts"), "tests stay");
  assert.ok(exists(root, "docs/X.condensed.md"), "docs stay");
  assert.ok(stateExists(root));
  restoreSource(root);
  assert.equal(status(root), "");
  assert.match(read(root, "apps/web/src/sum.ts"), /fixed/);
  assert.ok(!stateExists(root));
});

test("a throw during the run still restores the tree", async () => {
  const { root, mergeBase, head } = fixRepo();
  const plan = plannedRevert(root, mergeBase);
  await assert.rejects(
    withRevertedSource(
      root,
      { mergeBase, head, revert: plan.revert },
      async () => {
        throw new Error("jest exploded");
      }
    ),
    /jest exploded/
  );
  assert.equal(status(root), "");
  assert.ok(!stateExists(root));
});

test("after a SIGKILL mid-run, the state file blocks a new run and --restore recovers", async () => {
  const { root, mergeBase, head } = fixRepo();
  const plan = plannedRevert(root, mergeBase);
  const child = spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `const m = await import(${JSON.stringify(LIB)});
       m.revertSource(${JSON.stringify(root)}, ${JSON.stringify({ mergeBase, head, revert: plan.revert })});
       process.kill(process.pid, "SIGKILL");`,
    ],
    { env: GIT_ENV }
  );
  assert.equal(child.signal, "SIGKILL");
  assert.notEqual(status(root), "");
  await assert.rejects(
    withRevertedSource(
      root,
      { mergeBase, head, revert: plan.revert },
      async () => {}
    ),
    (e) => e instanceof ProofError && /--restore/.test(e.message)
  );
  restoreSource(root);
  assert.equal(status(root), "");
  assert.ok(!stateExists(root));
});

test("restore refuses when HEAD has moved since the revert", () => {
  const { root, mergeBase, head } = fixRepo();
  const plan = plannedRevert(root, mergeBase);
  revertSource(root, { mergeBase, head, revert: plan.revert });
  git(root, "commit", "-q", "--allow-empty", "-m", "moved"); // the index is untouched, so the tree stays reverted
  assert.throws(
    () => restoreSource(root),
    (e) => e instanceof ProofError && e.exitCode === EXIT.RESTORE_FAILED
  );
});

test("a dirty tree is refused before anything is reverted", async () => {
  const { root, mergeBase, head } = fixRepo();
  write(root, "apps/web/src/wip.ts", "wip\n");
  await assert.rejects(
    withRevertedSource(
      root,
      { mergeBase, head, revert: { modified: [], added: [], deleted: [] } },
      async () => {}
    ),
    (e) => e instanceof ProofError && e.exitCode === EXIT.PRECONDITION
  );
  assert.ok(!stateExists(root));
});

// The CLI (real process, real git)

test("CLI: --restore puts the source back after a kill, and says so when there's nothing to do", () => {
  const { root, mergeBase, head } = fixRepo();
  revertSource(root, {
    mergeBase,
    head,
    revert: plannedRevert(root, mergeBase).revert,
  });
  const first = cli(root, "--restore");
  assert.equal(first.status, EXIT.PROVEN, first.stderr);
  assert.equal(status(root), "");
  assert.ok(!stateExists(root));
  const second = cli(root, "--restore");
  assert.equal(second.status, EXIT.PROVEN);
  assert.match(second.stderr, /nothing to restore/);
});

test("CLI: a run refuses while a state file exists, and an unknown flag is a usage error", () => {
  const { root, mergeBase, head } = fixRepo();
  revertSource(root, {
    mergeBase,
    head,
    revert: plannedRevert(root, mergeBase).revert,
  });
  const blocked = cli(root, "--no-fetch", "--base", "origin/main");
  assert.equal(blocked.status, EXIT.PRECONDITION);
  assert.match(blocked.stderr, /--restore/);
  assert.equal(cli(root, "--bogus").status, EXIT.USAGE);
  restoreSource(root);
});

// End to end over a fake runner (real git)

/** A fake jest: the test "passes" only when sum.ts holds the fix. */
function fakeRunner(root, calls) {
  return (run) => {
    calls.push(run);
    assert.ok(run.pattern && run.pattern.length > 0, "never an empty pattern");
    const fixed = /fixed/.test(read(root, "apps/web/src/sum.ts"));
    return okRun(root, [
      {
        file: run.files[0],
        cases: [
          {
            name: "adds",
            status: fixed ? "passed" : "failed",
            message: fixed
              ? ""
              : `\u001b[31mexpected 3\u001b[39m, got -1\n    at (${root}/${run.files[0]}:1:1)`,
          },
        ],
      },
    ]);
  };
}

test("runProof: old source fails, fix passes, tree clean, builds bracket each run", async () => {
  const { root, mergeBase } = fixRepo();
  const calls = [];
  const builds = [];
  const out = await runProof({
    root,
    baseRef: "origin/main",
    mergeBase,
    libraries: new Set(["apps/web"]),
    runner: fakeRunner(root, calls),
    builder: (pkgs) => {
      builds.push([...pkgs]);
      return { ok: true };
    },
  });
  assert.equal(out.result.verdict, "proven");
  assert.equal(calls.length, 2);
  assert.deepEqual(builds, [["apps/web"], ["apps/web"]]);
  assert.equal(status(root), "");
  assert.match(out.markdown, /expected 3, got -1/);
  assert.doesNotMatch(out.markdown, /\u001b/);
  assert.ok(
    !out.markdown.includes(root),
    "no absolute repo path in the section"
  );
  assert.match(
    out.markdown,
    /at \(apps\/web\/src\/__tests__\/sum\.test\.ts:1:1\)/
  );
});

test("runProof: with no changed tests it runs nothing", async () => {
  const { root } = fixRepo();
  const mergeBase = git(root, "rev-parse", "HEAD~0");
  write(
    root,
    "apps/web/src/sum.ts",
    "export const sum = (a, b) => a + b; // fixed again\n"
  );
  commitAll(root, "source only");
  const calls = [];
  const out = await runProof({
    root,
    baseRef: "origin/main",
    mergeBase,
    libraries: new Set(),
    runner: fakeRunner(root, calls),
    builder: () => ({ ok: true }),
  });
  assert.equal(calls.length, 0);
  assert.equal(out.result.verdict, "no proof");
  assert.match(out.markdown, /no new or changed tests/);
});

test("runProof: a failed build is infrastructure, and the tree is still restored", async () => {
  const { root, mergeBase } = fixRepo();
  const calls = [];
  const out = await runProof({
    root,
    baseRef: "origin/main",
    mergeBase,
    libraries: new Set(["apps/web"]),
    runner: fakeRunner(root, calls),
    builder: () => ({ ok: false, error: "tsc failed" }),
  });
  assert.equal(out.result.verdict, "infrastructure");
  assert.equal(calls.length, 0);
  assert.equal(status(root), "");
});

// ── Harness ─────────────────────────────────────────────────────────────────

let failed = 0;
for (const { name, fn } of CASES) {
  try {
    await fn();
    console.log(`  ✓ ${name}`);
  } catch (error) {
    failed++;
    console.error(
      `  ✗ ${name}\n      ${String(error?.stack ?? error)
        .split("\n")
        .slice(0, 6)
        .join("\n      ")}`
    );
  }
}
for (const root of tmpRoots) fs.rmSync(root, { recursive: true, force: true });

if (failed) {
  console.error(
    `\n${failed} of ${CASES.length} regression-proof self-test case(s) failed`
  );
  process.exit(1);
}
console.log(`\n✓ regression-proof self-test: ${CASES.length} cases`);
