#!/usr/bin/env node
/**
 * Fails unless every change since a commit is to comments alone (#1451).
 *
 * A large comment cleanup can't be read line by line with any attention, so
 * this proves the part that matters: the code is the same, and no comment that
 * does something was lost. Whether a removed comment was worth keeping is still
 * a reviewer's call.
 *
 * Rules, for each changed source file:
 *   1. Its code tokens are unchanged, types included.
 *   2. Its working comments (`eslint-disable`, `@ts-…`, `@keep` and the rest of
 *      WORKING) say the same and sit at the same code. Only whitespace may
 *      differ.
 *   3. The text of its `@openapi` blocks is unchanged: the API docs are built
 *      from them.
 *   4. It was edited, not added, deleted, renamed or given another file mode,
 *      and is JS or TS. Anything else needs reading.
 *
 * Run on a cleanup commit, not in CI. Compares commits, not the working tree.
 *
 * Usage: npm run check:comments-only [-- <base-ref>]   (default HEAD~1)
 *        npm run check:comments-only -- --self-test
 */

import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { codeTokensOf, commentsOf } from "./source-comments.lib.mjs";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SOURCE = /\.(ts|tsx|mjs|cjs|js)$/;

/** Comments a tool reads. Losing one changes a check, a build or a test. */
const WORKING =
  /^\/\*\s*(?:globals?|exported|eslint)\s|eslint-(?:disable|enable)(?:-next-line|-line)?|@ts-[a-z-]+|@jest-environment|istanbul ignore|\/\/\/ <reference|@keep\b|prettier-ignore|@vite-ignore|[#@]__PURE__|@(?:type|typedef|satisfies)\s*\{/;

// ── Rules ───────────────────────────────────────────────────────────────────

const lineOf = (text, pos) => text.slice(0, pos).split("\n").length;

function checkCode(file, before, after) {
  const was = codeTokensOf(before, file);
  const now = codeTokensOf(after, file);
  const at = was.findIndex((t, i) => t.kind !== now[i]?.kind || t.text !== now[i]?.text);
  if (at === -1 && was.length === now.length) return [];
  const token = now[at === -1 ? was.length : at];
  const line = lineOf(after, token?.pos ?? after.length);
  return [{ rule: 1, file: `${file}:${line}`, message: "the code changed here, not only comments" }];
}

/** Each working comment, with how many code tokens come before it. */
function workingComments(text, file) {
  const tokens = codeTokensOf(text, file);
  return commentsOf(text, file)
    .filter((c) => WORKING.test(c.text))
    .map((c) => ({
      at: tokens.filter((t) => t.pos < c.pos).length,
      text: c.text.replace(/\s+/g, " "),
      line: lineOf(text, c.pos),
    }));
}

function checkWorking(file, before, after) {
  const was = workingComments(before, file);
  const now = workingComments(after, file);
  const i = [...was, ...now].findIndex(
    (_, n) => was[n]?.at !== now[n]?.at || was[n]?.text !== now[n]?.text
  );
  if (i === -1) return [];
  const { text, line } = was[i] ?? now[i];
  const where = was[i] ? `was on line ${line}` : `is new on line ${line}`;
  return [
    { rule: 2, file, message: `a comment that a tool reads changed: \`${text}\` ${where}` },
  ];
}

function checkOpenApi(file, before, after) {
  const blocks = (comments) =>
    JSON.stringify(comments.filter((c) => c.text.includes("@openapi")).map((c) => c.text));
  return blocks(before) === blocks(after)
    ? []
    : [{ rule: 3, file, message: "an `@openapi` block changed" }];
}

/**
 * @param {{status: string, file: string, modeChanged?: boolean, before?: string, after?: string}[]} changes
 * @returns {{rule: number, file: string, message: string}[]}
 */
export function findViolations(changes) {
  return changes.flatMap(({ status, file, modeChanged, before, after }) => {
    if (modeChanged) return [{ rule: 4, file, message: "its file mode changed" }];
    if (status !== "M" || !SOURCE.test(file)) {
      return [{ rule: 4, file, message: `review by hand (git status ${status})` }];
    }
    const was = commentsOf(before, file);
    const now = commentsOf(after, file);
    return [
      ...checkCode(file, before, after),
      ...checkWorking(file, before, after),
      ...checkOpenApi(file, was, now),
    ];
  });
}

// ── Self-test ───────────────────────────────────────────────────────────────

const edit = (before, after, file = "a.tsx") => [{ status: "M", file, before, after }];

/** `[name, changes, the rules expected to fire]` */
const FIXTURES = [
  ["a removed line comment passes", edit("// one\nconst a = 1; // two", "const a = 1;"), []],
  ["a removed JSDoc passes", edit("/** Adds. */\nexport const a = 1;", "export const a = 1;"), []],
  [
    "a removed JSX comment passes",
    edit("const a = <A>\n  {/* b */}\n  <B />\n</A>;", "const a = <A>\n  <B />\n</A>;"),
    [],
  ],
  ["a call Prettier then joins passes", edit("f(\n  // why\n  a,\n);", "f(a);"), []],
  ["a changed value fails", edit("const a = 1; // one", "const a = 2;"), [1]],
  ["a changed type fails", edit("let a: number;", "let a: string;"), [1]],
  ["removed code at the end fails", edit("a();\nb();", "a();"), [1]],
  ["`//` inside a string is code", edit('const a = "x // y";', 'const a = "x";'), [1]],
  ["a hole in an array is code", edit("const a = [1, , ];", "const a = [1, ];"), [1]],
  [
    "JSX text joined by a removed comment fails",
    edit("const a = <A>one{/* b */}two</A>;", "const a = <A>onetwo</A>;"),
    [1],
  ],
  [
    "a removed eslint-disable fails",
    edit("// eslint-disable-next-line x -- why\na();", "a();"),
    [2],
  ],
  [
    "a removed /* global */ fails",
    edit("/* global AbortController */\na();", "a();"),
    [2],
  ],
  [
    "a removed /* eslint rule */ fails",
    edit('/* eslint no-empty: "off" */\na();', "a();"),
    [2],
  ],
  [
    "a removed comment that mentions global passes",
    edit("// a global helper\na();", "a();"),
    [],
  ],
  [
    "a removed @keep fails",
    edit("/** @keep the handler */\nexport const a = 1;", "export const a = 1;"),
    [2],
  ],
  [
    "an eslint-disable with a rule dropped fails",
    edit("// eslint-disable-next-line a, b\na();", "// eslint-disable-next-line a\na();"),
    [2],
  ],
  [
    "a changed @jest-environment fails",
    edit("/** @jest-environment jsdom */\na();", "/** @jest-environment node */\na();"),
    [2],
  ],
  [
    "a removed @__PURE__ fails",
    edit("const a = /* @__PURE__ */ b();", "const a = b();"),
    [2],
  ],
  [
    "a directive moved to other code fails",
    edit("// eslint-disable-next-line a\nb();\nc();", "b();\n// eslint-disable-next-line a\nc();"),
    [2],
  ],
  [
    "a directive Prettier re-indents passes",
    edit(
      "f(\n  // why\n  () => {\n    // eslint-disable-next-line a\n    b();\n  },\n);",
      "f(() => {\n  // eslint-disable-next-line a\n  b();\n});"
    ),
    [],
  ],
  [
    "an edited @openapi block fails",
    edit("/**\n * @openapi\n * /a: {}\n */\na();", "/**\n * @openapi\n * /b: {}\n */\na();"),
    [3],
  ],
  ["an added file fails", [{ status: "A", file: "a.ts" }], [4]],
  [
    "a changed file mode fails",
    [{ ...edit("// a\nb();", "b();")[0], modeChanged: true }],
    [4],
  ],
  [
    "a removed JSDoc type fails",
    edit("/** @type {Config} */\nconst a = {};", "const a = {};", "a.mjs"),
    [2],
  ],
  ["another file type fails", edit("# a", "", "a.yml"), [4]],
];

function runSelfTest() {
  let ok = true;
  for (const [name, changes, expected] of FIXTURES) {
    const rules = findViolations(changes).map((v) => v.rule);
    if (String(rules) !== String(expected)) {
      console.error(`  ✗ self-test: ${name}: expected [${expected}], got [${rules}]`);
      ok = false;
    }
  }
  if (ok) console.log(`self-test: ${FIXTURES.length} fixture(s) passed`);
  return ok;
}

// ── Real commits ────────────────────────────────────────────────────────────

const git = (args) =>
  execFileSync("git", args, {
    cwd: REPO_ROOT,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
  });

function readChanges(base) {
  const fields = git(["diff", "--raw", "--no-renames", "-z", base, "HEAD"]).split("\0");
  const changes = [];
  for (let i = 0; i + 1 < fields.length; i += 2) {
    // `:<old mode> <new mode> <old id> <new id> <status>`, then the path.
    const [oldMode, newMode, , , status] = fields[i].slice(1).split(" ");
    const file = fields[i + 1];
    const readable = status === "M" && SOURCE.test(file);
    changes.push({
      status,
      file,
      modeChanged: status === "M" && oldMode !== newMode,
      before: readable ? git(["show", `${base}:${file}`]) : undefined,
      after: readable ? git(["show", `HEAD:${file}`]) : undefined,
    });
  }
  return changes;
}

function runRealCommits(base) {
  let changes;
  try {
    changes = readChanges(base);
  } catch (err) {
    console.error(`✗ comments only: ${err.stderr?.trim() || err.message}`);
    return false;
  }
  if (!changes.length) {
    console.error(`✗ comments only: nothing changed since ${base}`);
    return false;
  }
  const found = findViolations(changes);
  for (const v of found) console.error(`  ✗ [rule ${v.rule}] ${v.file}: ${v.message}`);
  if (found.length) return false;
  console.log(`comments only: ${changes.length} file(s) since ${base}, code unchanged`);
  return true;
}

const args = process.argv.slice(2);
const ok =
  runSelfTest() &&
  (args.includes("--self-test") || runRealCommits(args[0] ?? "HEAD~1"));
process.exit(ok ? 0 : 1);
