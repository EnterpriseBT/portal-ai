#!/usr/bin/env node
/**
 * Fails when a branch adds an unused export, file or dependency (#1451).
 *
 * Knip finds them, over `knip.jsonc`. This wrapper adds what Knip has no
 * opinion on: every exception says why, and the backlog only shrinks. Knip
 * accepts a bare exemption, and `--suppress-all` would silence a new finding
 * as readily as an old one.
 *
 * Rules:
 *   1. Every entry in the baseline (`.knip-suppressions.json`) has a `reason`.
 *   2. The baseline holds nothing the merge base's doesn't. Entries match on
 *      finding type and symbol (a file by its basename), counting repeats, so
 *      a rename only needs its entry moved.
 *   3. A `@keep` tag says why.
 *   4. `@public`, `@beta`, `@internal` and `@alias` aren't used: Knip reads them
 *      as exemptions too, and they carry no reason.
 *   5. Every value under an `ignore…` key in `knip.jsonc` has a comment on its
 *      line.
 *
 * Fails closed: a crash, a bad config or a missing merge base is a failure.
 *
 * Usage: npm run lint:unused [-- --self-test]
 */

import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { parseTree } from "jsonc-parser";

import { commentsOf } from "./source-comments.lib.mjs";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CONFIG = "knip.jsonc";
const BASELINE = ".knip-suppressions.json";

const HELP = `
✗ unused code: remove it, or keep it on purpose with \`/** @keep <reason> */\` on the export
  or a commented entry in knip.jsonc. Don't add to ${BASELINE}; it only shrinks.
  Details: docs/CI.md → "Unused code".`;

// ── Rules ───────────────────────────────────────────────────────────────────

/** Flattens a suppressions file to `{ file, type, symbol, reason }` rows. */
function entriesOf(baseline) {
  return Object.entries(baseline.suppressions).flatMap(([file, byType]) =>
    Object.entries(byType).flatMap(([type, symbols]) =>
      Object.entries(symbols).map(([symbol, meta]) => ({
        file,
        type,
        symbol,
        reason: meta.reason,
      }))
    )
  );
}

const identity = ({ type, symbol }) =>
  `${type}:${type === "files" ? path.posix.basename(symbol) : symbol}`;

function checkReasons(baseline) {
  return entriesOf(baseline)
    .filter(({ reason }) => typeof reason !== "string" || !reason.trim())
    .map(({ file, type, symbol }) => ({
      rule: 1,
      file: BASELINE,
      message: `${file} → ${type} → ${symbol} has no "reason"`,
    }));
}

function checkGrowth(baseline, baseBaseline) {
  if (!baseBaseline) return [];
  const left = new Map();
  for (const entry of entriesOf(baseBaseline)) {
    const key = identity(entry);
    left.set(key, (left.get(key) ?? 0) + 1);
  }
  return entriesOf(baseline)
    .filter((entry) => {
      const key = identity(entry);
      const n = left.get(key) ?? 0;
      left.set(key, n - 1);
      return n <= 0;
    })
    .map(({ file, type, symbol }) => ({
      rule: 2,
      file: BASELINE,
      message: `${file} → ${type} → ${symbol} is new. The baseline only shrinks`,
    }));
}

const TAG = /^[\s/*]*@(keep|public|beta|internal|alias)\b(.*)$/;

function checkTags(sources) {
  const found = [];
  for (const [file, text] of Object.entries(sources)) {
    if (!/@(keep|public|beta|internal|alias)\b/.test(text)) continue;
    for (const comment of commentsOf(text, file)) {
      const firstLine = text.slice(0, comment.pos).split("\n").length;
      comment.text.split("\n").forEach((line, i) => {
        const [, tag, rest] = TAG.exec(line) ?? [];
        const at = `${file}:${firstLine + i}`;
        if (tag === "keep" && !/\w/.test(rest)) {
          found.push({ rule: 3, file: at, message: "@keep has no reason" });
        } else if (tag && tag !== "keep") {
          found.push({
            rule: 4,
            file: at,
            message: `@${tag} hides an export without a reason. Use \`@keep <reason>\``,
          });
        }
      });
    }
  }
  return found;
}

function checkIgnores(config) {
  const errors = [];
  const tree = parseTree(config, errors, { allowTrailingComma: true });
  if (!tree || errors.length) throw new Error(`${CONFIG} is not valid JSONC`);
  const found = [];
  const walk = (node, ignoring) => {
    if (node.type === "property") {
      const [key, value] = node.children;
      walk(value, ignoring || (/^ignore/.test(key.value) && value.type !== "boolean"));
      return;
    }
    if (ignoring && node.type === "string") {
      const rest = config.slice(node.offset + node.length).split("\n", 1)[0];
      if (!/\/\/\s*\S/.test(rest)) {
        found.push({
          rule: 5,
          file: CONFIG,
          message: `ignored value "${node.value}" has no comment on its line saying why`,
        });
      }
    }
    node.children?.forEach((child) => walk(child, ignoring));
  };
  walk(tree, false);
  return found;
}

/**
 * @param {object} input
 * @param {string} input.config text of `knip.jsonc`
 * @param {object} input.baseline the parsed suppressions file
 * @param {object | null} input.baseBaseline the merge base's, or null if it has none
 * @param {Record<string, string>} input.sources tracked source path → text
 * @returns {{rule: number, file: string, message: string}[]}
 */
export function findViolations({ config, baseline, baseBaseline, sources }) {
  return [
    ...checkReasons(baseline),
    ...checkGrowth(baseline, baseBaseline),
    ...checkTags(sources),
    ...checkIgnores(config),
  ];
}

// ── Self-test ───────────────────────────────────────────────────────────────

const suppressions = (byFile) => ({ version: 1, suppressions: byFile });
const why = { reason: "used by a later slice" };
const one = suppressions({ "a.ts": { exports: { dead: why } } });
const CLEAN = {
  config: `{ "ignoreExportsUsedInFile": true }`,
  baseline: one,
  baseBaseline: one,
  sources: { "a.ts": "export const a = 1;" },
};
const source = (text) => ({ sources: { "a.ts": text } });

/** `[name, overrides on CLEAN, the rules expected to fire]` */
const FIXTURES = [
  ["a clean tree passes", {}, []],
  [
    "a merge base with no baseline skips the growth rule",
    { baseBaseline: null },
    [],
  ],
  [
    "an entry with no reason fails",
    { baseline: suppressions({ "a.ts": { exports: { dead: {} } } }) },
    [1],
  ],
  [
    "an entry with a blank reason fails",
    { baseline: suppressions({ "a.ts": { exports: { dead: { reason: " " } } } }) },
    [1],
  ],
  [
    "a new symbol fails",
    { baseline: suppressions({ "a.ts": { exports: { dead: why, fresh: why } } }) },
    [2],
  ],
  ["a removed symbol passes", { baseline: suppressions({}) }, []],
  [
    "a renamed file passes",
    {
      baseBaseline: suppressions({ "x/a.ts": { files: { "x/a.ts": why } } }),
      baseline: suppressions({ "y/a.ts": { files: { "y/a.ts": why } } }),
    },
    [],
  ],
  [
    "the same symbol in a second file fails",
    {
      baseline: suppressions({
        "a.ts": { exports: { dead: why } },
        "b.ts": { exports: { dead: why } },
      }),
    },
    [2],
  ],
  [
    "the same symbol under another finding type fails",
    { baseline: suppressions({ "a.ts": { types: { dead: why } } }) },
    [2],
  ],
  ["a bare @keep fails", source("/** @keep */\nexport const a = 1;"), [3]],
  [
    "a @keep with a reason passes",
    source("/** @keep the Lambda handler */\nexport const a = 1;"),
    [],
  ],
  ["@public fails", source("/**\n * Text.\n * @public\n */\nexport const a = 1;"), [4]],
  ["a tag inside a string passes", source('export const a = "/** @public */";'), []],
  [
    "an ignored value with no comment fails",
    {
      config: `{
        "ignoreDependencies": [
          "x",
          "y", // needed by the image
        ],
      }`,
    },
    [5],
  ],
];

function runSelfTest() {
  let ok = true;
  for (const [name, overrides, expected] of FIXTURES) {
    const rules = findViolations({ ...CLEAN, ...overrides }).map((v) => v.rule);
    if (String(rules) !== String(expected)) {
      console.error(`  ✗ self-test: ${name}: expected [${expected}], got [${rules}]`);
      ok = false;
    }
  }
  if (ok) console.log(`self-test: ${FIXTURES.length} fixture(s) passed`);
  return ok;
}

// ── Real tree ───────────────────────────────────────────────────────────────

const git = (args) =>
  execFileSync("git", args, {
    cwd: REPO_ROOT,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();

const readBaseline = (text, where) => {
  const parsed = JSON.parse(text);
  if (parsed.version !== 1 || typeof parsed.suppressions !== "object") {
    throw new Error(`${where} is not a version 1 suppressions file`);
  }
  return parsed;
};

function readTree() {
  let base;
  try {
    base = git(["merge-base", "HEAD", "origin/main"]);
  } catch {
    throw new Error(
      "can't find the merge base with origin/main. Fetch it (git fetch origin main); " +
        "in CI, check out with fetch-depth: 0."
    );
  }
  const read = (file) => readFileSync(path.join(REPO_ROOT, file), "utf8");
  const files = git(["ls-files", "*.ts", "*.tsx", "*.mjs", "*.cjs", "*.js"]).split("\n");
  return {
    config: read(CONFIG),
    baseline: readBaseline(read(BASELINE), BASELINE),
    baseBaseline: git(["ls-tree", "--name-only", base, "--", BASELINE])
      ? readBaseline(git(["show", `${base}:${BASELINE}`]), `${BASELINE} at the merge base`)
      : null,
    // A file deleted but not yet committed is still listed.
    sources: Object.fromEntries(
      files.filter((f) => existsSync(path.join(REPO_ROOT, f))).map((f) => [f, read(f)])
    ),
  };
}

function runRealTree() {
  let found;
  try {
    found = findViolations(readTree());
  } catch (err) {
    console.error(`✗ unused code: ${err.message}`);
    return false;
  }
  for (const v of found) console.error(`  ✗ [rule ${v.rule}] ${v.file}: ${v.message}`);

  const knip = spawnSync(
    path.join(REPO_ROOT, "node_modules/.bin/knip"),
    [
      "--no-progress",
      "--check-suppressions",
      "--treat-tag-hints-as-errors",
      "--treat-config-hints-as-errors",
    ],
    { cwd: REPO_ROOT, stdio: "inherit" }
  );
  if (knip.error) console.error(`✗ unused code: Knip didn't run: ${knip.error.message}`);

  // `status` is null when Knip was killed or never started.
  if (found.length || knip.status !== 0) {
    console.error(HELP);
    return false;
  }
  console.log("unused code: nothing new");
  return true;
}

const selfTestOnly = process.argv.includes("--self-test");
const ok = runSelfTest() && (selfTestOnly || runRealTree());
process.exit(ok ? 0 : 1);
