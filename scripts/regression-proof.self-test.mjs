#!/usr/bin/env node
/**
 * Tests for scripts/regression-proof.lib.mjs (#1478). Git runs for real, in
 * temporary repositories; the test runner and the package builder are fakes,
 * so no jest suite and no build ever starts from here.
 *
 * Usage: npm run lint:regression-proof
 */

import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import {
  EXIT,
  ProofError,
  apiPorts,
  assertNoRunningStack,
  buildArgs,
  buildCommand,
  STATE_FILE,
  classify,
  classifyPath,
  parseNameStatus,
  planChanges,
  jestArgs,
  pendingRebuild,
  readRun,
  relativize,
  renderMarkdown,
  resolveBase,
  restoreAll,
  restoreSource,
  revertSource,
  runProof,
  spawnGroup,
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
              failureDetails:
                c.status !== "failed"
                  ? []
                  : (c.details ??
                    (c.errored ? [{}] : [{ matcherResult: { pass: false } }])),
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
  assert.deepEqual(out.strayChanges, [], "a clean run reports nothing stray");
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

// Review fixes (#1483): what counts as caught

test("errored on old source: a TypeError or thrown error is labelled, never proof", () => {
  const root = "/r";
  const result = verdictOf({
    old: [
      readRun(
        root,
        okRun(root, [
          {
            file: T,
            cases: [
              {
                name: "adds",
                status: "failed",
                message: "TypeError: sum is not a function",
                errored: true,
              },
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
  assert.equal(result.verdict, "no proof");
  assert.equal(result.rows[0].label, "errored on old source");
  assert.match(result.reasons.join(" "), /errored on the old source/i);
});

test("caught: rejects and expect.assertions failures count as expectations", () => {
  const root = "/r";
  for (const details of [
    [
      {
        message:
          "expect(received).rejects.toThrow()\n\nReceived promise resolved",
      },
    ],
    [{ message: "expect.assertions(1)\n\nExpected one assertion" }],
  ]) {
    const result = verdictOf({
      old: [
        readRun(
          root,
          okRun(root, [
            {
              file: T,
              cases: [
                { name: "adds", status: "failed", message: "x", details },
              ],
            },
          ])
        ),
      ],
      fix: [
        readRun(
          root,
          okRun(root, [
            { file: T, cases: [{ name: "adds", status: "passed" }] },
          ])
        ),
      ],
    });
    assert.equal(result.verdict, "proven", JSON.stringify(details));
  }
});

// Review fixes (#1483): stopping a hung run

const HANGING_CHILD = `
const { spawn } = require("node:child_process");
const g = spawn(process.execPath, ["-e", "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000)"], { stdio: "inherit" });
console.log("GRANDCHILD " + g.pid);
if (process.argv[1] === "exit") setTimeout(() => process.exit(0), 200);
else setInterval(() => {}, 1000);
`;

/** Running, not a zombie: an orphan waits for a PID 1 that may never reap it. */
const alive = (pid) => {
  try {
    process.kill(pid, 0);
  } catch {
    return false;
  }
  try {
    const stat = fs.readFileSync(`/proc/${pid}/stat`, "utf8");
    return stat.slice(stat.lastIndexOf(")") + 2)[0] !== "Z";
  } catch {
    return true;
  }
};

async function gone(pid, ms = 3000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (!alive(pid)) return true;
    await new Promise((r) => setTimeout(r, 50));
  }
  return false;
}

const grandchildOf = (stdout) => Number(/GRANDCHILD (\d+)/.exec(stdout)?.[1]);

test("a timed-out run kills its whole process group, even a grandchild that ignores SIGTERM", async () => {
  const started = Date.now();
  const out = await spawnGroup(
    process.execPath,
    ["-e", HANGING_CHILD, "hang"],
    {
      timeoutMs: 500,
      graceMs: 300,
    }
  );
  assert.equal(out.timedOut, true);
  assert.ok(Date.now() - started < 5000, "resolved promptly");
  const pid = grandchildOf(out.output);
  assert.ok(pid > 0, out.output);
  assert.ok(await gone(pid), "grandchild killed");
});

test("a run resolves when its command exits, even if a grandchild still holds the output pipe", async () => {
  const started = Date.now();
  const out = await spawnGroup(
    process.execPath,
    ["-e", HANGING_CHILD, "exit"],
    {
      timeoutMs: 20000,
      graceMs: 300,
    }
  );
  assert.equal(out.timedOut, false);
  assert.equal(out.exitCode, 0);
  assert.ok(Date.now() - started < 5000, "did not wait for the pipe to close");
  assert.ok(await gone(grandchildOf(out.output)), "leftover grandchild killed");
});

test("an abort kills the running group", async () => {
  const controller = new AbortController();
  setTimeout(() => controller.abort(), 300);
  const out = await spawnGroup(
    process.execPath,
    ["-e", HANGING_CHILD, "hang"],
    {
      timeoutMs: 20000,
      graceMs: 300,
      signal: controller.signal,
    }
  );
  assert.equal(out.aborted, true);
  assert.ok(await gone(grandchildOf(out.output)));
});

test("an interrupt mid-run restores the source, then rebuilds before it says so", async () => {
  const { root, mergeBase } = fixRepo();
  const controller = new AbortController();
  const builds = [];
  await assert.rejects(
    runProof({
      root,
      baseRef: "origin/main",
      mergeBase,
      libraries: new Set(["apps/web"]),
      signal: controller.signal,
      runner: () => {
        controller.abort();
        return { exitCode: null, timedOut: false, aborted: true, report: null };
      },
      builder: () => {
        builds.push(
          /fixed/.test(read(root, "apps/web/src/sum.ts")) ? "fix" : "old"
        );
        return { ok: true };
      },
    }),
    (e) =>
      e instanceof ProofError &&
      e.exitCode === EXIT.INTERRUPTED &&
      /source and builds are back/.test(e.message)
  );
  assert.deepEqual(builds, ["old", "fix"]);
  assert.equal(status(root), "");
  assert.ok(!stateExists(root));
});

test("an interrupt whose rebuild fails prints the exact build command", async () => {
  const { root, mergeBase } = fixRepo();
  const controller = new AbortController();
  let calls = 0;
  await assert.rejects(
    runProof({
      root,
      baseRef: "origin/main",
      mergeBase,
      libraries: new Set(["apps/web"]),
      signal: controller.signal,
      runner: () => {
        controller.abort();
        return { exitCode: null, timedOut: false, aborted: true, report: null };
      },
      builder: () =>
        ++calls === 1
          ? { ok: true }
          : {
              ok: false,
              error: "tsc failed",
              command: "npx turbo run build --filter=@portalai/web",
            },
    }),
    (e) =>
      e instanceof ProofError &&
      e.exitCode === EXIT.RESTORE_FAILED &&
      /npx turbo run build --filter=@portalai\/web/.test(e.message) &&
      !/are back/.test(e.message)
  );
  assert.equal(status(root), "");
});

// Review fixes (#1483): revert and restore edge cases

/** Base holds a file `widget`; the fix replaces it with a folder `widget/`. */
function swapRepo({ toFolder = true } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "regression-proof-"));
  tmpRoots.push(root);
  git(root, "init", "-q", "-b", "main");
  if (toFolder) write(root, "apps/web/src/widget", "base file\n");
  else write(root, "apps/web/src/widget/index.ts", "base folder\n");
  const mergeBase = commitAll(root, "base");
  git(root, "checkout", "-q", "-b", "fix/2-swap");
  fs.rmSync(path.join(root, "apps/web/src/widget"), { recursive: true });
  if (toFolder) write(root, "apps/web/src/widget/index.ts", "fix folder\n");
  else write(root, "apps/web/src/widget", "fix file\n");
  const head = commitAll(root, "fix");
  return { root, mergeBase, head };
}

for (const toFolder of [true, false]) {
  test(`a ${toFolder ? "file → folder" : "folder → file"} swap reverts and restores`, async () => {
    const { root, mergeBase, head } = swapRepo({ toFolder });
    const plan = plannedRevert(root, mergeBase);
    await withRevertedSource(
      root,
      { mergeBase, head, revert: plan.revert },
      async () => {
        const target = toFolder
          ? "apps/web/src/widget"
          : "apps/web/src/widget/index.ts";
        assert.match(read(root, target), /base/);
      }
    );
    assert.equal(status(root), "");
    assert.match(
      read(
        root,
        toFolder ? "apps/web/src/widget/index.ts" : "apps/web/src/widget"
      ),
      /fix/
    );
  });
}

test("a revert that fails partway is put back, and the error says so", async () => {
  const { root, mergeBase, head } = fixRepo();
  const plan = plannedRevert(root, mergeBase);
  const revert = {
    ...plan.revert,
    deleted: [...plan.revert.deleted, "apps/web/src/never-existed.ts"],
  };
  let ran = false;
  await assert.rejects(
    withRevertedSource(root, { mergeBase, head, revert }, async () => {
      ran = true;
    }),
    ProofError
  );
  assert.equal(ran, false);
  assert.equal(status(root), "");
  assert.ok(!stateExists(root));
});

test("an unrelated new file during the run doesn't block the restore", async () => {
  const { root, mergeBase, head } = fixRepo();
  const plan = plannedRevert(root, mergeBase);
  await withRevertedSource(
    root,
    { mergeBase, head, revert: plan.revert },
    async () => {
      write(root, "notes.txt", "mine\n");
    }
  );
  assert.equal(status(root), "?? notes.txt");
  assert.ok(!stateExists(root));
  assert.match(read(root, "apps/web/src/sum.ts"), /fixed/);
});

test("an edit to a reverted path during the run is reported and kept, never overwritten", async () => {
  const { root, mergeBase, head } = fixRepo();
  const plan = plannedRevert(root, mergeBase);
  await assert.rejects(
    withRevertedSource(
      root,
      { mergeBase, head, revert: plan.revert },
      async () => {
        write(root, "apps/web/src/sum.ts", "my edit\n");
      }
    ),
    (e) =>
      e instanceof ProofError &&
      e.exitCode === EXIT.RESTORE_FAILED &&
      /apps\/web\/src\/sum\.ts/.test(e.message)
  );
  assert.equal(read(root, "apps/web/src/sum.ts"), "my edit\n");
  assert.ok(exists(root, "apps/web/src/added.ts"), "the other paths are back");
  assert.ok(stateExists(root));
  // Taking the branch's version by hand lets --restore finish.
  git(
    root,
    "restore",
    "--source=HEAD",
    "--worktree",
    "--",
    "apps/web/src/sum.ts"
  );
  restoreSource(root);
  assert.equal(status(root), "");
  assert.ok(!stateExists(root));
});

test("an ignored or untracked file at a path the swap touches is refused by name", async () => {
  const { root, mergeBase, head } = fixRepo();
  const plan = plannedRevert(root, mergeBase);
  fs.writeFileSync(
    path.join(root, ".git/info/exclude"),
    "apps/web/src/gone.ts\n"
  );
  write(root, "apps/web/src/gone.ts", "ignored local file\n");
  await assert.rejects(
    withRevertedSource(
      root,
      { mergeBase, head, revert: plan.revert },
      async () => {}
    ),
    (e) =>
      e instanceof ProofError &&
      e.exitCode === EXIT.PRECONDITION &&
      /apps\/web\/src\/gone\.ts/.test(e.message)
  );
  assert.equal(read(root, "apps/web/src/gone.ts"), "ignored local file\n");
  assert.match(read(root, "apps/web/src/sum.ts"), /fixed/);
  assert.ok(!stateExists(root));
});

// Review fixes (#1483): a running dev stack

test("a server on the checkout's API port blocks the run unless --allow-running-stack", async () => {
  const { root } = fixRepo();
  const server = net.createServer().listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  const { port } = server.address();
  write(root, "apps/api/.env", `NODE_ENV=development\nPORT=${port}\n`);
  try {
    await assert.rejects(
      assertNoRunningStack(root, { env: {} }),
      (e) =>
        e instanceof ProofError &&
        e.exitCode === EXIT.PRECONDITION &&
        new RegExp(String(port)).test(e.message) &&
        /--allow-running-stack/.test(e.message)
    );
    await assertNoRunningStack(root, { allow: true });
  } finally {
    await new Promise((r) => server.close(r));
  }
  await assertNoRunningStack(root, { env: {} });
  assert.deepEqual(apiPorts(fixRepo().root, {}), [3001], "3001 with no .env");
});

/** A fake test:unit that takes a second to stop, so a repeated signal lands mid-stop. */
const SLOW_TO_STOP = "trap 'sleep 1; exit 1' TERM; sleep 600 & wait #";

test("CLI: Ctrl-C (delivered twice) during a hung test run stops it, puts the source back and exits 130", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "regression-proof-"));
  tmpRoots.push(root);
  git(root, "init", "-q", "-b", "main");
  write(
    root,
    "package.json",
    JSON.stringify({ name: "t", private: true, workspaces: ["apps/*"] })
  );
  write(
    root,
    "apps/web/package.json",
    JSON.stringify({
      name: "web",
      scripts: { "test:unit": SLOW_TO_STOP },
    })
  );
  write(root, "apps/web/src/sum.ts", "bug\n");
  const mergeBase = commitAll(root, "base");
  git(root, "update-ref", "refs/remotes/origin/main", mergeBase);
  git(root, "checkout", "-q", "-b", "fix/3-hang");
  write(root, "apps/web/src/sum.ts", "fixed\n");
  write(root, "apps/web/src/__tests__/sum.test.ts", "test\n");
  commitAll(root, "fix");

  const child = spawn(
    process.execPath,
    [CLI, "--no-fetch", "--base", "origin/main", "--allow-running-stack"],
    {
      cwd: root,
      env: GIT_ENV,
    }
  );
  let stderr = "";
  child.stderr.on("data", (c) => {
    stderr += c;
    if (/test:unit in apps\/web/.test(stderr) && !child.signalSent) {
      child.signalSent = true;
      // npm forwards a terminal Ctrl-C, so the script sees it twice.
      setTimeout(() => {
        child.kill("SIGINT");
        setTimeout(() => child.kill("SIGINT"), 50);
      }, 300);
    }
  });
  const code = await new Promise((resolve) => child.on("exit", resolve));
  assert.equal(code, EXIT.INTERRUPTED, `exit ${code}\n${stderr}`);
  assert.match(stderr, /source is back/);
  assert.equal(status(root), "");
  assert.ok(!stateExists(root));
  assert.equal(read(root, "apps/web/src/sum.ts"), "fixed\n");
});

// Round 2 (#1483): what counts as caught, from real jest 29 output

/** One failed case's verdict, given its first failure line and details. */
function labelFor(message, details) {
  const root = "/r";
  return verdictOf({
    old: [
      readRun(
        root,
        okRun(root, [
          {
            file: T,
            cases: [{ name: "c", status: "failed", message, details }],
          },
        ])
      ),
    ],
    fix: [
      readRun(
        root,
        okRun(root, [{ file: T, cases: [{ name: "c", status: "passed" }] }])
      ),
    ],
  }).rows[0].label;
}

test("caught: Testing Library's element-not-found, from getBy, findBy and waitFor", () => {
  for (const [message, details] of [
    [
      "TestingLibraryElementError: Unable to find an element with the text: missing.",
      [{ name: "TestingLibraryElementError" }],
    ],
    [
      "Error: Unable to find an element with the text: missing.",
      [{ name: "TestingLibraryElementError" }],
    ],
    [
      'Error: Unable to find role="button"',
      [{ name: "TestingLibraryElementError" }],
    ],
    [
      "TestingLibraryElementError: Found multiple elements with the text: x",
      [{ name: "TestingLibraryElementError" }],
    ],
  ]) {
    assert.equal(labelFor(message, details), "caught", message);
  }
});

test("caught: supertest's status, body and header assertions", () => {
  for (const [message, details] of [
    ['Error: expected 200 "OK", got 500 "Internal Server Error"', [{}]],
    [
      'Error: expected one of "200, 201", got 500 "Internal Server Error"',
      [{}],
    ],
    [
      "Error: expected { a: 2 } response body, got { a: 1 }",
      [{ expected: { a: 2 }, actual: { a: 1 }, showDiff: true }],
    ],
    [
      "Error: expected 'nope' response body, got '{\"a\":1}'",
      [{ expected: "nope", actual: { a: 1 }, showDiff: true }],
    ],
    ["Error: expected body '{\"a\":1}' to match /nope/", [{}]],
    [
      'Error: expected "content-type" matching /text/, got "application/json"',
      [{}],
    ],
    ['Error: expected "x-id" of "1", got "2"', [{}]],
    ['Error: expected "x-id" header field', [{}]],
  ]) {
    assert.equal(labelFor(message, details), "caught", message);
  }
});

test("errored: genuine crashes stay errored on old source", () => {
  for (const [message, details] of [
    ["TypeError: Cannot read properties of undefined (reading 'x')", [{}]],
    ["ReferenceError: nope is not defined", [{}]],
    ["SyntaxError: Expected property name or '}' in JSON at position 1", [{}]],
    [
      "Error: ENOENT: no such file or directory, open '/nope'",
      [{ errno: -2, code: "ENOENT", syscall: "open", path: "/nope" }],
    ],
    [
      "Error: Cannot find module './nope' from 'st.test.js'",
      [{ code: "MODULE_NOT_FOUND", moduleName: "./nope" }],
    ],
    ["Error: boom", [{}]],
  ]) {
    assert.equal(labelFor(message, details), "errored on old source", message);
  }
});

// Round 2: file modes and symlinks

function modeRepo(change) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "regression-proof-"));
  tmpRoots.push(root);
  git(root, "init", "-q", "-b", "main");
  git(root, "config", "core.filemode", "true");
  write(root, "apps/web/src/run.sh", "echo hi\n");
  write(root, "apps/web/src/target-a.ts", "a\n");
  fs.symlinkSync("target-a.ts", path.join(root, "apps/web/src/link.ts"));
  fs.symlinkSync("missing-a.ts", path.join(root, "apps/web/src/dangling.ts"));
  const mergeBase = commitAll(root, "base");
  git(root, "checkout", "-q", "-b", "fix/4-modes");
  change(root);
  const head = commitAll(root, "fix");
  return { root, mergeBase, head };
}

const modeOf = (root, file) => fs.lstatSync(path.join(root, file)).mode & 0o777;

test("a mode-only change reverts and restores cleanly", async () => {
  const { root, mergeBase, head } = modeRepo((r) =>
    fs.chmodSync(path.join(r, "apps/web/src/run.sh"), 0o755)
  );
  const plan = plannedRevert(root, mergeBase);
  assert.deepEqual(plan.revert.modified, ["apps/web/src/run.sh"]);
  await withRevertedSource(
    root,
    { mergeBase, head, revert: plan.revert },
    async () => {
      assert.equal(
        modeOf(root, "apps/web/src/run.sh") & 0o111,
        0,
        "not executable on the old source"
      );
    }
  );
  assert.equal(status(root), "");
  assert.notEqual(
    modeOf(root, "apps/web/src/run.sh") & 0o111,
    0,
    "executable again"
  );
  assert.ok(!stateExists(root));
});

test("symlinks, dangling ones included, are compared as links and restored", async () => {
  const { root, mergeBase, head } = modeRepo((r) => {
    fs.rmSync(path.join(r, "apps/web/src/link.ts"));
    fs.symlinkSync("missing-b.ts", path.join(r, "apps/web/src/link.ts"));
    fs.rmSync(path.join(r, "apps/web/src/dangling.ts"));
    fs.symlinkSync("missing-c.ts", path.join(r, "apps/web/src/dangling.ts"));
  });
  const plan = plannedRevert(root, mergeBase);
  await withRevertedSource(
    root,
    { mergeBase, head, revert: plan.revert },
    async () => {
      assert.equal(
        fs.readlinkSync(path.join(root, "apps/web/src/link.ts")),
        "target-a.ts"
      );
      assert.equal(
        fs.readlinkSync(path.join(root, "apps/web/src/dangling.ts")),
        "missing-a.ts"
      );
    }
  );
  assert.equal(status(root), "");
  assert.equal(
    fs.readlinkSync(path.join(root, "apps/web/src/link.ts")),
    "missing-b.ts"
  );
  assert.equal(
    fs.readlinkSync(path.join(root, "apps/web/src/dangling.ts")),
    "missing-c.ts"
  );
});

test("a symlink retargeted during the run is reported as edited, not overwritten", async () => {
  const { root, mergeBase, head } = modeRepo((r) => {
    fs.rmSync(path.join(r, "apps/web/src/link.ts"));
    fs.symlinkSync("missing-b.ts", path.join(r, "apps/web/src/link.ts"));
  });
  const plan = plannedRevert(root, mergeBase);
  await assert.rejects(
    withRevertedSource(
      root,
      { mergeBase, head, revert: plan.revert },
      async () => {
        fs.rmSync(path.join(root, "apps/web/src/link.ts"));
        fs.symlinkSync("mine.ts", path.join(root, "apps/web/src/link.ts"));
      }
    ),
    (e) =>
      e instanceof ProofError &&
      e.exitCode === EXIT.RESTORE_FAILED &&
      /link\.ts/.test(e.message)
  );
  assert.equal(
    fs.readlinkSync(path.join(root, "apps/web/src/link.ts")),
    "mine.ts"
  );
});

// Round 2: a pending rebuild survives until it succeeds

test("buildCommand names each library by its package name", () => {
  assert.equal(
    buildCommand(
      ["packages/core", "packages/spreadsheet-parsing"],
      new Map([
        ["packages/core", "@portalai/core"],
        ["packages/spreadsheet-parsing", "@portalai/spreadsheet-parsing"],
      ])
    ),
    "npx turbo run build --filter=@portalai/core --filter=@portalai/spreadsheet-parsing --output-logs=errors-only"
  );
});

test("an interrupt whose rebuild fails leaves the rebuild pending; --restore rebuilds and clears it", async () => {
  const { root, mergeBase } = fixRepo();
  const controller = new AbortController();
  let calls = 0;
  await assert.rejects(
    runProof({
      root,
      baseRef: "origin/main",
      mergeBase,
      libraries: new Set(["apps/web"]),
      signal: controller.signal,
      runner: () => {
        controller.abort();
        return { exitCode: null, timedOut: false, aborted: true, report: null };
      },
      builder: () =>
        ++calls === 1
          ? { ok: true }
          : {
              ok: false,
              error: "tsc",
              command: "npx turbo run build --filter=web",
            },
    }),
    (e) => e.exitCode === EXIT.RESTORE_FAILED
  );
  assert.equal(status(root), "", "the source is back");
  assert.deepEqual(pendingRebuild(root), ["apps/web"]);
  await assert.rejects(
    runProof({
      root,
      baseRef: "origin/main",
      mergeBase,
      libraries: new Set(["apps/web"]),
      runner: () => ({}),
      builder: () => ({ ok: true }),
    }),
    (e) => /--restore/.test(e.message),
    "a new run refuses while a rebuild is pending"
  );
  const failed = await restoreAll(root, async () => ({
    ok: false,
    error: "tsc",
    command: "npx turbo run build --filter=web",
  }));
  assert.equal(failed.ok, false);
  assert.equal(failed.command, "npx turbo run build --filter=web");
  assert.deepEqual(
    pendingRebuild(root),
    ["apps/web"],
    "still pending after a failed rebuild"
  );
  const built = [];
  const done = await restoreAll(root, async (dirs) => {
    built.push(dirs);
    return { ok: true };
  });
  assert.equal(done.ok, true);
  assert.deepEqual(built, [["apps/web"]]);
  assert.equal(pendingRebuild(root), null);
  assert.ok(!stateExists(root));
});

// Round 2: the API port, read the way dotenv reads it

test("apiPorts reads apps/api/.env like dotenv", () => {
  const { root } = fixRepo();
  for (const [text, port] of [
    ["PORT=3011\n", 3011],
    ["PORT = 3011\n", 3011],
    ["export PORT=3011\n", 3011],
    ['PORT="3011"\n', 3011],
    ["PORT='3011'\n", 3011],
    ["PORT=3011 # slot 1\n", 3011],
    ["PORT=3001\nPORT=3021\n", 3021],
    ["# PORT=9999\nPORT=3011\n", 3011],
    ["OTHER=1\n", 3001],
  ]) {
    write(root, "apps/api/.env", text);
    assert.deepEqual(apiPorts(root, {}), [port], JSON.stringify(text));
  }
});

// Round 2: jest runs with --ci, and stray changes are reported

test("jestArgs pass --ci with the pattern and the report file", () => {
  const args = jestArgs(
    { suite: "test:unit", pkg: "apps/web", pattern: "a\\.test\\.ts" },
    "/tmp/r.json"
  );
  assert.deepEqual(args, [
    "run",
    "test:unit",
    "--workspace",
    "apps/web",
    "--",
    "--ci",
    "--testPathPattern",
    "a\\.test\\.ts",
    "--json",
    "--outputFile",
    "/tmp/r.json",
  ]);
});

test("a run that writes outside the reverted paths is reported, never called clean", async () => {
  const { root, mergeBase } = fixRepo();
  const calls = [];
  const base = fakeRunner(root, calls);
  const out = await runProof({
    root,
    baseRef: "origin/main",
    mergeBase,
    libraries: new Set(),
    runner: (run) => {
      if (calls.length === 0)
        write(
          root,
          "apps/web/src/__tests__/__snapshots__/sum.test.ts.snap",
          "snap\n"
        );
      return base(run);
    },
    builder: () => ({ ok: true }),
  });
  assert.deepEqual(out.strayChanges, [
    "?? apps/web/src/__tests__/__snapshots__/sum.test.ts.snap",
  ]);
  assert.match(out.markdown, /left changes outside the reverted paths/);
  assert.match(out.markdown, /sum\.test\.ts\.snap/);
});

// Round 2: npm forwards Ctrl-C (SLOW_TO_STOP is defined with the first CLI case)

test("CLI under npm run: one Ctrl-C (delivered twice) stops once and puts everything back", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "regression-proof-"));
  tmpRoots.push(root);
  git(root, "init", "-q", "-b", "main");
  write(
    root,
    "package.json",
    JSON.stringify({
      name: "t",
      private: true,
      workspaces: ["apps/*"],
      scripts: {
        "regression-proof": `node ${JSON.stringify(CLI).slice(1, -1)}`,
      },
    })
  );
  write(
    root,
    "apps/web/package.json",
    JSON.stringify({ name: "web", scripts: { "test:unit": SLOW_TO_STOP } })
  );
  write(root, "apps/web/src/sum.ts", "bug\n");
  const mergeBase = commitAll(root, "base");
  git(root, "update-ref", "refs/remotes/origin/main", mergeBase);
  git(root, "checkout", "-q", "-b", "fix/5-npm");
  write(root, "apps/web/src/sum.ts", "fixed\n");
  write(root, "apps/web/src/__tests__/sum.test.ts", "test\n");
  commitAll(root, "fix");

  const child = spawn(
    "npm",
    [
      "run",
      "regression-proof",
      "--",
      "--no-fetch",
      "--base",
      "origin/main",
      "--allow-running-stack",
    ],
    {
      cwd: root,
      env: GIT_ENV,
      detached: true, // its own group, so a "terminal" Ctrl-C reaches npm and the script both
    }
  );
  let stderr = "";
  const onData = (c) => {
    stderr += c;
    if (/test:unit in apps\/web/.test(stderr) && !child.signalSent) {
      child.signalSent = true;
      setTimeout(() => process.kill(-child.pid, "SIGINT"), 300);
    }
  };
  child.stderr.on("data", onData);
  child.stdout.on("data", onData);
  await new Promise((resolve) => child.on("exit", resolve));
  assert.doesNotMatch(stderr, /interrupted again/, stderr);
  assert.match(stderr, /interrupted: the branch's source is back/, stderr);
  assert.equal(status(root), "");
  assert.ok(!stateExists(root));
  assert.equal(read(root, "apps/web/src/sum.ts"), "fixed\n");
});

// Round 3 (#1483): a state holding only a pending rebuild

/** Leaves `root` with the source back and a rebuild pending (a failed rebuild after an interrupt). */
async function pendingOnly() {
  const { root, mergeBase } = fixRepo();
  const controller = new AbortController();
  let calls = 0;
  await assert.rejects(
    runProof({
      root,
      baseRef: "origin/main",
      mergeBase,
      libraries: new Set(["apps/web"]),
      signal: controller.signal,
      runner: () => {
        controller.abort();
        return { exitCode: null, timedOut: false, aborted: true, report: null };
      },
      builder: () =>
        ++calls === 1 ? { ok: true } : { ok: false, error: "tsc" },
    })
  );
  assert.deepEqual(pendingRebuild(root), ["apps/web"]);
  return root;
}

test("--restore with only a rebuild pending ignores unrelated changes and rebuilds", async () => {
  const root = await pendingOnly();
  write(root, "README.md", "my unrelated edit\n");
  write(root, "notes.txt", "new\n");
  const built = [];
  const out = await restoreAll(root, async (dirs) => {
    built.push(dirs);
    return { ok: true };
  });
  assert.equal(out.ok, true);
  assert.deepEqual(built, [["apps/web"]]);
  assert.equal(pendingRebuild(root), null);
  assert.ok(!stateExists(root));
  assert.equal(read(root, "README.md"), "my unrelated edit\n");
});

test("--restore with only a rebuild pending works after a new commit", async () => {
  const root = await pendingOnly();
  write(root, "README.md", "committed later\n");
  commitAll(root, "later work");
  const out = await restoreAll(root, async () => ({ ok: true }));
  assert.equal(out.ok, true);
  assert.ok(!stateExists(root));
});

test("a plain Error from the restore is RESTORE_FAILED, and no rebuild runs while entries remain", async () => {
  const { root, mergeBase } = fixRepo();
  const builds = [];
  await assert.rejects(
    runProof({
      root,
      baseRef: "origin/main",
      mergeBase,
      libraries: new Set(["apps/web"]),
      runner: () => {
        // A corrupt state file makes the restore throw a SyntaxError.
        fs.writeFileSync(
          path.join(git(root, "rev-parse", "--absolute-git-dir"), STATE_FILE),
          "{"
        );
        return okRun(root, []);
      },
      builder: () => {
        builds.push(
          /fixed/.test(read(root, "apps/web/src/sum.ts")) ? "fix" : "old"
        );
        return { ok: true };
      },
    }),
    (e) => e instanceof ProofError && e.exitCode === EXIT.RESTORE_FAILED
  );
  assert.deepEqual(
    builds,
    ["old"],
    "no rebuild over the still-reverted source"
  );
});

// Round 3: the port the stack actually uses

test("apiPorts: the .env PORT (turbo's strict env drops an exported one), plus an exported PORT that differs", () => {
  const { root } = fixRepo();
  assert.deepEqual(apiPorts(root, {}), [3001]);
  assert.deepEqual(apiPorts(root, { PORT: "4000" }), [3001, 4000]);
  write(root, "apps/api/.env", "PORT=3011\n");
  assert.deepEqual(apiPorts(root, {}), [3011]);
  assert.deepEqual(apiPorts(root, { PORT: "3011" }), [3011]);
  assert.deepEqual(apiPorts(root, { PORT: "4000" }), [3011, 4000]);
});

test("a server on a differing exported PORT also blocks the run", async () => {
  const { root } = fixRepo();
  const server = net.createServer().listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  const { port } = server.address();
  write(root, "apps/api/.env", "PORT=1\n");
  try {
    await assert.rejects(
      assertNoRunningStack(root, { env: { PORT: String(port) } }),
      (e) => e instanceof ProofError && new RegExp(String(port)).test(e.message)
    );
  } finally {
    await new Promise((r) => server.close(r));
  }
});

// Round 3: git's core.fileMode and core.symlinks

test("with core.fileMode false, a chmod during the run isn't an edit; with it true, it is", async () => {
  for (const fileMode of [false, true]) {
    const { root, mergeBase, head } = modeRepo((r) =>
      write(r, "apps/web/src/run.sh", "echo fixed\n")
    );
    git(root, "config", "core.fileMode", String(fileMode));
    const plan = plannedRevert(root, mergeBase);
    const run = withRevertedSource(
      root,
      { mergeBase, head, revert: plan.revert },
      async () => {
        fs.chmodSync(path.join(root, "apps/web/src/run.sh"), 0o755);
      }
    );
    if (fileMode) {
      await assert.rejects(
        run,
        (e) => e.exitCode === EXIT.RESTORE_FAILED && /run\.sh/.test(e.message)
      );
    } else {
      await run;
      assert.equal(read(root, "apps/web/src/run.sh"), "echo fixed\n");
      assert.equal(status(root), "");
    }
  }
});

test("with core.symlinks false, a link entry is the plain file git writes", async () => {
  const { root, mergeBase, head } = modeRepo((r) => {
    fs.rmSync(path.join(r, "apps/web/src/link.ts"));
    fs.symlinkSync("missing-b.ts", path.join(r, "apps/web/src/link.ts"));
  });
  git(root, "config", "core.symlinks", "false");
  // What git writes for a link entry without symlink support.
  for (const [file, target] of [
    ["apps/web/src/link.ts", "missing-b.ts"],
    ["apps/web/src/dangling.ts", "missing-a.ts"],
  ]) {
    fs.rmSync(path.join(root, file));
    fs.writeFileSync(path.join(root, file), target);
  }
  assert.equal(status(root), "", "git sees the plain files as clean");
  const plan = plannedRevert(root, mergeBase);
  await withRevertedSource(
    root,
    { mergeBase, head, revert: plan.revert },
    async () => {
      const stat = fs.lstatSync(path.join(root, "apps/web/src/link.ts"));
      assert.ok(!stat.isSymbolicLink());
      assert.equal(read(root, "apps/web/src/link.ts"), "target-a.ts");
    }
  );
  assert.equal(status(root), "");
  assert.equal(read(root, "apps/web/src/link.ts"), "missing-b.ts");
  assert.ok(!stateExists(root));
});

// Round 3: supertest's multi-line messages

const LONG_BODY = [
  "Error: expected {",
  "  items: [",
  "    { id: 'id-0', name: 'a fairly long name number 0', tags: [Array] },",
  "    { id: 'id-1', name: 'a fairly long name number 1', tags: [Array] }",
  "  ],",
  "  total: 9",
  "} response body, got {",
  "  items: [",
  "    { id: 'id-0', name: 'a fairly long name number 0', tags: [Array] },",
  "    { id: 'id-1', name: 'a fairly long name number 1', tags: [Array] }",
  "  ],",
  "  total: 8",
  "}",
  "    at Object.expect (/tmp/st.test.js:6:63)",
  "    at Promise.then.completed (/node_modules/jest-circus/build/utils.js:298:28)",
].join("\n");

test("caught: supertest's multi-line body message (real util.inspect output)", () => {
  assert.equal(
    labelFor(LONG_BODY, [{ expected: {}, actual: {}, showDiff: true }]),
    "caught"
  );
});

test("a crash whose later lines look like supertest stays errored", () => {
  const message = [
    "TypeError: Cannot read properties of undefined (reading 'x')",
    "expected {",
    "} response body, got {",
    "}",
  ].join("\n");
  assert.equal(labelFor(message, [{}]), "errored on old source");
});

// Final review (#1483): states with nothing left, exact modes, corrupt and stale state

const stateFileOf = (root) =>
  path.join(git(root, "rev-parse", "--absolute-git-dir"), STATE_FILE);
const writeStateFile = (root, state) =>
  fs.writeFileSync(stateFileOf(root), JSON.stringify(state));

test("a branch with tests but no source changes leaves no state file", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "regression-proof-"));
  tmpRoots.push(root);
  git(root, "init", "-q", "-b", "main");
  write(root, "apps/web/src/sum.ts", "export const sum = 1;\n");
  const mergeBase = commitAll(root, "base");
  git(root, "update-ref", "refs/remotes/origin/main", mergeBase);
  git(root, "checkout", "-q", "-b", "fix/5-tests-only");
  write(root, "apps/web/src/__tests__/sum.test.ts", "test('x', () => {});\n");
  commitAll(root, "tests only");
  await runProof({
    root,
    baseRef: "origin/main",
    mergeBase,
    libraries: new Set(),
    runner: () =>
      okRun(root, [
        {
          file: "apps/web/src/__tests__/sum.test.ts",
          cases: [{ name: "x", status: "passed" }],
        },
      ]),
    builder: () => ({ ok: true }),
  });
  assert.ok(!stateExists(root));
});

test("--restore on a state with no entries and nothing pending clears it", async () => {
  const { root, head } = fixRepo();
  writeStateFile(root, { head, entries: [] });
  const out = await restoreAll(root, async () => {
    throw new Error("no build expected");
  });
  assert.equal(out.ok, true);
  assert.ok(!stateExists(root));
});

test("with core.fileMode false, a chmod +x branch still ends at 0755", async () => {
  const { root, mergeBase, head } = modeRepo((r) =>
    fs.chmodSync(path.join(r, "apps/web/src/run.sh"), 0o755)
  );
  git(root, "config", "core.fileMode", "false");
  const plan = plannedRevert(root, mergeBase);
  await withRevertedSource(
    root,
    { mergeBase, head, revert: plan.revert },
    async () => {
      // What a checkout of the merge base could leave: the old mode.
      fs.chmodSync(path.join(root, "apps/web/src/run.sh"), 0o644);
    }
  );
  assert.equal(modeOf(root, "apps/web/src/run.sh"), 0o755);
  assert.ok(!stateExists(root));
});

test("--restore names a corrupt state file and exits 4", async () => {
  const { root } = fixRepo();
  fs.writeFileSync(stateFileOf(root), "{");
  await assert.rejects(
    restoreAll(root, async () => ({ ok: true })),
    (e) =>
      e instanceof ProofError &&
      e.exitCode === EXIT.RESTORE_FAILED &&
      /corrupt/.test(e.message) &&
      /git status/.test(e.message) &&
      /regression-proof\.json/.test(e.message)
  );
});

test("--restore turns a plain Error from the restore into exit 4", async () => {
  const { root, head } = fixRepo();
  // A pathspec git refuses: the final \`git status\` throws a plain Error.
  writeStateFile(root, {
    head,
    entries: [{ file: ":(bogus)x", reverted: null, branch: null }],
  });
  await assert.rejects(
    restoreAll(root, async () => ({ ok: true })),
    (e) => e instanceof ProofError && e.exitCode === EXIT.RESTORE_FAILED
  );
});

test("--restore drops pending dirs that aren't libraries here, then the state file", async () => {
  const { root, head } = fixRepo();
  writeStateFile(root, {
    head,
    entries: [],
    rebuildPending: ["packages/gone", "apps/web"],
  });
  const built = [];
  const out = await restoreAll(
    root,
    async (dirs) => {
      built.push(dirs);
      return { ok: true };
    },
    new Map([["apps/web", "@portalai/web"]])
  );
  assert.equal(out.ok, true);
  assert.deepEqual(built, [["apps/web"]]);
  assert.ok(!stateExists(root));

  writeStateFile(root, {
    head,
    entries: [],
    rebuildPending: ["packages/gone"],
  });
  const none = await restoreAll(
    root,
    async () => {
      throw new Error("no build expected");
    },
    new Map()
  );
  assert.equal(none.ok, true);
  assert.ok(!stateExists(root));
});

test("--restore refuses an unknown pending dir after HEAD moved, naming the head", async () => {
  const { root, head } = fixRepo();
  writeStateFile(root, {
    head,
    entries: [],
    rebuildPending: ["packages/gone"],
  });
  commitAll(root, "later");
  await assert.rejects(
    restoreAll(root, async () => ({ ok: true }), new Map()),
    (e) =>
      e.exitCode === EXIT.RESTORE_FAILED &&
      new RegExp(`[Cc]heck out ${head.slice(0, 8)}`).test(e.message)
  );
  assert.ok(stateExists(root));
});

test("buildArgs never emits --filter=undefined", () => {
  assert.throws(
    () => buildArgs(["packages/gone"], new Map()),
    /packages\/gone/
  );
});

// Smoke-walk output notes (#1483)

test("a pasted failure puts the assertion first and drops node_modules frames", () => {
  const root = "/repo";
  const stray = [
    "Error: network down",
    "    at src/__tests__/a.test.ts:10:5",
    ...Array.from(
      { length: 30 },
      (_, i) => `    at fn${i} (/repo/node_modules/react-dom/cjs/x.js:${i}:1)`
    ),
  ].join("\n");
  const assertion = [
    "Error: expect(jest.fn()).toHaveBeenCalledTimes(expected)",
    "",
    "Expected number of calls: 2",
    "Received number of calls: 1",
    "    at Object.<anonymous> (/repo/src/__tests__/a.test.ts:20:3)",
    "    at Promise.then.completed (/repo/node_modules/jest-circus/build/utils.js:298:28)",
  ].join("\n");
  const run = readRun(root, {
    exitCode: 1,
    timedOut: false,
    report: {
      numTotalTestSuites: 1,
      testResults: [
        {
          name: "/repo/src/__tests__/a.test.ts",
          status: "failed",
          message: "",
          assertionResults: [
            {
              fullName: "a retries",
              status: "failed",
              failureMessages: [stray, assertion],
              failureDetails: [{}, { matcherResult: { pass: false } }],
            },
          ],
        },
      ],
    },
  });
  const c = run.files.get("src/__tests__/a.test.ts").cases.get("a retries");
  assert.equal(c.caught, true);
  const lines = c.message.split("\n");
  assert.match(
    lines[0],
    /^Error: expect\(jest\.fn\(\)\)\.toHaveBeenCalledTimes/
  );
  assert.ok(c.message.includes("Received number of calls: 1"));
  assert.ok(
    c.message.includes("Error: network down"),
    "the stray error still follows"
  );
  assert.ok(!/node_modules/.test(c.message), c.message);
  assert.ok(lines.length <= 21);
});

test("an infrastructure verdict lists counts, not rows, and bounds the reason", () => {
  const longLine = "npm error command sh -c " + "x".repeat(2000);
  const result = classify({
    tests: [
      { file: "apps/web/src/a.test.ts", suite: "test:unit" },
      {
        file: "apps/api/src/__tests__/__integration__/b.integration.test.ts",
        suite: "test:integration",
      },
    ],
    old: [
      {
        infra: null,
        files: new Map([
          [
            "apps/web/src/a.test.ts",
            {
              cases: new Map([
                [
                  "one",
                  {
                    status: "failed",
                    caught: true,
                    message: "Error: expect(x)",
                  },
                ],
                ["two", { status: "passed" }],
                ["three", { status: "passed" }],
              ]),
            },
          ],
        ]),
      },
      {
        infra: `no jest report (exit 1): ${longLine}\n${Array.from({ length: 40 }, (_, i) => `line ${i}`).join("\n")}`,
        files: new Map(),
      },
    ],
    fix: [
      {
        infra: null,
        files: new Map([
          [
            "apps/web/src/a.test.ts",
            {
              cases: new Map([
                ["one", { status: "passed" }],
                ["two", { status: "passed" }],
                ["three", { status: "passed" }],
              ]),
            },
          ],
        ]),
      },
    ],
    migration: false,
  });
  assert.equal(result.verdict, "infrastructure");
  const md = renderMarkdown({
    baseRef: "origin/main",
    mergeBase: "a".repeat(40),
    command: "c",
    result,
  });
  assert.ok(!md.includes("| Test | Result |"), md);
  assert.ok(!md.includes("```text"), "no pasted failures");
  assert.match(md, /1 caught, 2 not caught/);
  for (const line of md.split("\n"))
    assert.ok(line.length <= 400, `line of ${line.length}`);
  assert.ok(md.split("\n").length < 80, `${md.split("\n").length} lines`);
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
