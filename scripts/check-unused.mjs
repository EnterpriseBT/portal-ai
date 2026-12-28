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
 *   3. A `@keep` tag says why, and is still needed.
 *   4. The tags public, beta, internal and alias aren't used: Knip reads them
 *      as exemptions too, and they carry no reason.
 *   5. Every value under an `ignore…` key in `knip.jsonc` has a comment on its
 *      line.
 *   6. An exported name appears somewhere else in the code. Knip counts every
 *      export of a module as used once a test imports it whole
 *      (`import * as contracts`), which hides most of core. Any other mention
 *      of the name passes, so this misses some and never guesses.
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

const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  ".."
);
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

/** Anywhere in any comment, since that is where Knip honours one. */
const TAG = /@(keep|public|beta|internal|alias)\b([^@]*)/g;

function checkTags(sources) {
  const found = [];
  for (const [file, text] of Object.entries(sources)) {
    if (
      file.endsWith(".astro") ||
      !/@(keep|public|beta|internal|alias)\b/.test(text)
    )
      continue;
    for (const comment of commentsOf(text, file)) {
      const firstLine = text.slice(0, comment.pos).split("\n").length;
      comment.text.split("\n").forEach((line, i) => {
        const at = `${file}:${firstLine + i}`;
        for (const [, tag, rest] of line.matchAll(TAG)) {
          if (tag !== "keep") {
            found.push({
              rule: 4,
              file: at,
              message: `@${tag} hides an export without a reason. Use \`@keep <reason>\``,
            });
          } else if (!/\w/.test(rest)) {
            found.push({ rule: 3, file: at, message: "@keep has no reason" });
          }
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
      walk(
        value,
        ignoring || (/^ignore/.test(key.value) && value.type !== "boolean")
      );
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

const DECLARATION =
  /^export (?:declare )?(?:abstract )?(?:async )?(?:const|let|function\*?|class|interface|type|enum) ([A-Za-z_$][\w$]*)/gm;

/** Astro pages use exports but have none to check; Storybook reads a story's. */
const DECLARES = /(?<!\.stories)\.(?:ts|tsx|mjs|cjs|js)$/;

function countMentions(sources) {
  const mentions = new Map();
  for (const text of Object.values(sources)) {
    for (const word of text.match(/[A-Za-z_$][\w$]*/g) ?? []) {
      mentions.set(word, (mentions.get(word) ?? 0) + 1);
    }
  }
  return mentions;
}

const TAG_HINT = /^Unused tag in (\S+): (\S+) → @keep$/;

/**
 * Splits Knip's output into what to print and the `@keep` tags no longer
 * needed. Knip calls a tag unused when it sees a use, and it sees one for
 * everything behind a whole-module import, so a tag rule 6 needs isn't stale.
 */
export function readKnipOutput(output, sources) {
  const mentions = countMentions(sources);
  const stale = [];
  const lines = output.split("\n").filter((line) => {
    const [, file, name] = TAG_HINT.exec(line.trim()) ?? [];
    if (name && mentions.get(name) > 1) {
      stale.push({
        rule: 3,
        file,
        message: `@keep on ${name}, which is used now. Remove the tag`,
      });
    }
    return !name && !/^Tag hints \(\d+\)$/.test(line.trim());
  });
  return { text: lines.join("\n").trim(), stale };
}

function checkMentions(sources) {
  const mentions = countMentions(sources);
  const found = [];
  for (const [file, text] of Object.entries(sources)) {
    if (!DECLARES.test(file)) continue;
    for (const match of text.matchAll(DECLARATION)) {
      if (mentions.get(match[1]) > 1) continue;
      const comment = commentsOf(text, file).findLast(
        (c) => c.pos < match.index
      );
      const attached =
        comment &&
        !text.slice(comment.pos + comment.text.length, match.index).trim();
      if (attached && /@keep\b/.test(comment.text)) continue;
      const line = text.slice(0, match.index).split("\n").length;
      found.push({
        rule: 6,
        file: `${file}:${line}`,
        message: `${match[1]} is exported and mentioned nowhere else`,
      });
    }
  }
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
    ...checkMentions(sources),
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
  sources: { "a.ts": "export const a = 1;", "b.ts": "a;" },
};
const source = (text) => ({ sources: { "a.ts": text, "b.ts": "a;" } });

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
    {
      baseline: suppressions({
        "a.ts": { exports: { dead: { reason: " " } } },
      }),
    },
    [1],
  ],
  [
    "a new symbol fails",
    {
      baseline: suppressions({
        "a.ts": { exports: { dead: why, fresh: why } },
      }),
    },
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
  [
    "@public fails",
    source("/**\n * Text.\n * @public\n */\nexport const a = 1;"),
    [4],
  ],
  [
    "a bare @keep after other text fails",
    source("/** Text. @keep */\nexport const a = 1;"),
    [3],
  ],
  [
    "@public after other text fails",
    source("/** Adds. @public */\nexport const a = 1;"),
    [4],
  ],
  [
    "@internal in a line comment fails",
    source("// see `@internal`\nexport const a = 1;"),
    [4],
  ],
  [
    "a @keep with a reason after other text passes",
    source("/** Text. @keep the Lambda handler */\nexport const a = 1;"),
    [],
  ],
  [
    "a tag inside a string passes",
    source('export const a = "/** @public */";'),
    [],
  ],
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
  [
    "an export mentioned nowhere else fails, behind a whole-module import too",
    {
      sources: {
        "a.ts": "export const used = 1;\nexport type Dead = string;",
        "a.test.ts": 'import * as all from "./a";\nall.used;',
      },
    },
    [6],
  ],
  [
    "a story, and an export only an Astro page uses, pass",
    {
      sources: {
        "a.stories.tsx": "export const Default = {};",
        "b.ts": "export const b = 1;",
        "c.astro": "---\nimport { b } from './b';\n---\n",
      },
    },
    [],
  ],
  [
    "an unmentioned export with a @keep passes",
    {
      sources: {
        "a.ts":
          "/** @keep read by a script outside the repo */\nexport const a = 1;",
      },
    },
    [],
  ],
];

function runSelfTest() {
  let ok = true;
  for (const [name, overrides, expected] of FIXTURES) {
    const rules = findViolations({ ...CLEAN, ...overrides }).map((v) => v.rule);
    if (String(rules) !== String(expected)) {
      console.error(
        `  ✗ self-test: ${name}: expected [${expected}], got [${rules}]`
      );
      ok = false;
    }
  }
  const hints =
    "Tag hints (2)\nUnused tag in a.ts: a → @keep\nUnused tag in a.ts: hidden → @keep\n";
  const read = readKnipOutput(`${hints}(1 suppressed)`, {
    "a.ts": "export const a = 1; export const hidden = 1;",
    "b.ts": "a;",
  });
  if (
    read.stale.length !== 1 ||
    !read.stale[0].message.includes("on a,") ||
    read.text !== "(1 suppressed)"
  ) {
    console.error(
      `  ✗ self-test: only a @keep on something mentioned elsewhere is stale: ${JSON.stringify(read)}`
    );
    ok = false;
  }
  if (ok) console.log(`self-test: ${FIXTURES.length + 1} fixture(s) passed`);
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
  const files = git([
    "ls-files",
    "*.ts",
    "*.tsx",
    "*.mjs",
    "*.cjs",
    "*.js",
    "*.astro",
  ]).split("\n");
  return {
    config: read(CONFIG),
    baseline: readBaseline(read(BASELINE), BASELINE),
    baseBaseline: git(["ls-tree", "--name-only", base, "--", BASELINE])
      ? readBaseline(
          git(["show", `${base}:${BASELINE}`]),
          `${BASELINE} at the merge base`
        )
      : null,
    // A file deleted but not yet committed is still listed.
    sources: Object.fromEntries(
      files
        .filter((f) => existsSync(path.join(REPO_ROOT, f)))
        .map((f) => [f, read(f)])
    ),
  };
}

function runRealTree() {
  let found;
  let tree;
  try {
    tree = readTree();
    found = findViolations(tree);
  } catch (err) {
    console.error(`✗ unused code: ${err.message}`);
    return false;
  }
  const knip = spawnSync(
    path.join(REPO_ROOT, "node_modules/.bin/knip"),
    ["--no-progress", "--check-suppressions", "--treat-config-hints-as-errors"],
    { cwd: REPO_ROOT, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }
  );
  const output = `${knip.stdout ?? ""}\n${knip.stderr ?? ""}`;
  const { text, stale } = readKnipOutput(output, tree.sources);
  if (text) console.log(text);
  found.push(...stale);
  for (const v of found)
    console.error(`  ✗ [rule ${v.rule}] ${v.file}: ${v.message}`);
  if (knip.error)
    console.error(`✗ unused code: Knip didn't run: ${knip.error.message}`);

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
