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
 *   7. Knip's settings aren't loosened: `knip.jsonc` is its only config, sets
 *      nothing this file doesn't know, keeps the finding types and the tag, and
 *      checks what every package's index exports. An `entry` names its folder,
 *      since a broad one makes dead files count as used.
 *
 * Fails closed: a crash, a bad config or a missing merge base is a failure.
 *
 * Usage: npm run lint:unused [-- --self-test]
 */

import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { parse, parseTree } from "jsonc-parser";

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

/** Knip takes the first of its config names it finds, and merges the manifest's. */
const OTHER_CONFIG = /^\.?knip\.(?!jsonc$)|^\.knip\.jsonc$|^knip\.config\./;

const FIXED_SETTINGS = {
  include: ["dependencies", "exports", "files", "types"],
  tags: ["-keep"],
};
const TOP_SETTINGS = ["$schema", "include", "tags", "workspaces"];
const WORKSPACE_SETTINGS = ["entry", "includeEntryExports"];
/** Their index is an API for a planned customer CLI, so it isn't checked. */
const LIBRARIES = ["packages/admin-cli", "packages/devops-cli"];

function checkSettings(config, rootFiles, manifest) {
  const found = [];
  const fail = (file, message) => found.push({ rule: 7, file, message });
  for (const file of rootFiles.filter((f) => OTHER_CONFIG.test(f))) {
    fail(file, `Knip would read this too. Settings go in ${CONFIG}`);
  }
  if (manifest.knip) {
    fail("package.json", `"knip" loosens the check. Settings go in ${CONFIG}`);
  }
  const settings = parse(config, [], { allowTrailingComma: true });
  const onlyKnown = (where, object, known) => {
    for (const key of Object.keys(object)) {
      if (!known.includes(key) && !/^ignore/.test(key)) {
        fail(CONFIG, `"${key}" in ${where} isn't a setting this check knows`);
      }
    }
  };
  onlyKnown("the top level", settings, TOP_SETTINGS);
  for (const [key, expected] of Object.entries(FIXED_SETTINGS)) {
    const value = Array.isArray(settings[key]) ? settings[key] : [];
    if (String([...value].sort()) !== String(expected)) {
      fail(CONFIG, `"${key}" must be ${JSON.stringify(expected)}`);
    }
  }
  for (const [name, workspace] of Object.entries(settings.workspaces ?? {})) {
    onlyKnown(name, workspace, WORKSPACE_SETTINGS);
    if (
      name.startsWith("packages/") &&
      !LIBRARIES.includes(name) &&
      workspace.includeEntryExports !== true
    ) {
      fail(CONFIG, `${name} needs "includeEntryExports": true`);
    }
    for (const entry of [workspace.entry ?? []].flat()) {
      const folder = path.posix.dirname(path.posix.normalize(entry));
      if (/[*?{[(]/.test(folder) || folder === "src" || folder === ".") {
        fail(CONFIG, `entry "${entry}" in ${name} is too broad. Name a folder`);
      }
    }
  }
  if (!settings.workspaces?.["packages/*"]) {
    fail(CONFIG, `"packages/*" has no settings, so its indexes aren't checked`);
  }
  return found;
}

const DECLARATION =
  /^export (?:declare )?(?:abstract )?(?:async )?(?:const|let|function\*?|class|interface|type|enum) ([A-Za-z_$][\w$]*)/gm;

/** `export { a, b as c };`, but not a re-export (`… from "./a"`). */
const EXPORT_LIST = /^export (?:type )?\{([^}]*)\}(?!\s*from\b)/gm;

/** The names in an export list, with the one each is exported as. */
const listed = (body) =>
  body
    .replace(/\/\*[\s\S]*?\*\/|\/\/.*/g, "")
    .split(",")
    .map((item) => item.trim().replace(/^type\s+/, ""))
    .filter(Boolean)
    .map((item) => item.split(/\s+as\s+/))
    .map(([name, as = name]) => ({ name, as }));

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

/**
 * Each name `text` exports, with how many of its mentions are only the export
 * itself: naming something to export it isn't a use, and nor is declaring it.
 */
function exportsOf(text) {
  return [
    ...[...text.matchAll(DECLARATION)].map((m) => ({
      index: m.index,
      name: m[1],
      own: 1,
    })),
    ...[...text.matchAll(EXPORT_LIST)].flatMap((m) =>
      listed(m[1])
        .filter(({ as }) => as !== "default")
        .map(({ name, as }) => ({
          index: m.index,
          name: as,
          own: as === name ? 2 : 1,
        }))
    ),
  ];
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
    const own =
      name && exportsOf(sources[file] ?? "").find((e) => e.name === name)?.own;
    if (name && mentions.get(name) > (own ?? 1)) {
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
    for (const { index, name, own } of exportsOf(text)) {
      if (mentions.get(name) > own) continue;
      const comment = commentsOf(text, file).findLast((c) => c.pos < index);
      const attached =
        comment && !text.slice(comment.pos + comment.text.length, index).trim();
      if (attached && /@keep\b/.test(comment.text)) continue;
      const line = text.slice(0, index).split("\n").length;
      found.push({
        rule: 6,
        file: `${file}:${line}`,
        message: `${name} is exported and mentioned nowhere else`,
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
 * @param {string[]} input.rootFiles file names in the repo root
 * @param {object} input.manifest the parsed root `package.json`
 * @returns {{rule: number, file: string, message: string}[]}
 */
export function findViolations({
  config,
  baseline,
  baseBaseline,
  sources,
  rootFiles,
  manifest,
}) {
  return [
    ...checkReasons(baseline),
    ...checkGrowth(baseline, baseBaseline),
    ...checkTags(sources),
    ...checkIgnores(config),
    ...checkMentions(sources),
    ...checkSettings(config, rootFiles, manifest),
  ];
}

// ── Self-test ───────────────────────────────────────────────────────────────

const suppressions = (byFile) => ({ version: 1, suppressions: byFile });
const why = { reason: "used by a later slice" };
const one = suppressions({ "a.ts": { exports: { dead: why } } });
const PACKAGES = { "packages/*": { includeEntryExports: true } };
const settings = (overrides = {}) =>
  JSON.stringify({
    ignoreExportsUsedInFile: true,
    ...FIXED_SETTINGS,
    workspaces: PACKAGES,
    ...overrides,
  });
const CLEAN = {
  config: settings(),
  rootFiles: ["package.json", "knip.jsonc"],
  manifest: {},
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
        "include": ["files", "dependencies", "exports", "types"],
        "tags": ["-keep"],
        "workspaces": { "packages/*": { "includeEntryExports": true } },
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
  [
    "a name only declared and listed in `export {}` fails, renamed too",
    source(
      "const a = 1;\nconst dead = 1;\nexport { a, dead };\nexport { a as gone };"
    ),
    [6, 6],
  ],
  [
    "a listed export used elsewhere, a re-export and a default pass",
    {
      sources: {
        "a.ts": "const a = 1;\nexport { a };\nexport { a as default };",
        "b.ts": 'export { a } from "./a";\nexport {};',
      },
    },
    [],
  ],
  [
    "a second config file fails",
    { rootFiles: ["knip.json", "knip.jsonc", ".knip.jsonc", "knip.config.ts"] },
    [7, 7, 7],
  ],
  ["settings in package.json fail", { manifest: { knip: {} } }, [7]],
  [
    "a finding type left out fails",
    { config: settings({ include: ["files"] }) },
    [7],
  ],
  ["a changed tag fails", { config: settings({ tags: ["-keep", "-x"] }) }, [7]],
  [
    "a setting the check doesn't know fails, in a workspace too",
    {
      config: settings({
        rules: { exports: "off" },
        workspaces: { ...PACKAGES, "apps/web": { project: ["x"] } },
      }),
    },
    [7, 7],
  ],
  [
    "a package whose index stops being checked fails",
    {
      config: settings({
        workspaces: {
          "packages/*": {},
          "packages/core": {},
          "packages/admin-cli": {},
          "apps/site": {},
        },
      }),
    },
    [7, 7],
  ],
  [
    "no settings for the packages fails",
    { config: settings({ workspaces: {} }) },
    [7],
  ],
  [
    "an entry with a wildcard folder, or a whole source root, fails",
    {
      config: settings({
        workspaces: {
          ...PACKAGES,
          "apps/web": {
            entry: ["src/*/*.ts", "src/{a,b}/c.ts", "./src/*.ts!"],
          },
        },
      }),
    },
    [7, 7, 7],
  ],
  [
    "a catch-all entry fails, and one naming a folder passes",
    {
      config: settings({
        workspaces: {
          ...PACKAGES,
          "apps/web": { entry: ["src/**/*", "scripts/*.mjs"] },
        },
      }),
    },
    [7],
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
  const listedKeep = readKnipOutput("Unused tag in a.ts: x → @keep\n", {
    "a.ts": "const x = 1;\n/** @keep read by a script */\nexport { x };",
  });
  if (listedKeep.stale.length) {
    console.error(
      "  ✗ self-test: a @keep that rule 6 needs on a list is stale"
    );
    ok = false;
  }
  if (ok) console.log(`self-test: ${FIXTURES.length + 2} fixture(s) passed`);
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
  const { version, suppressions } = parsed;
  if (version !== 1 || !suppressions || typeof suppressions !== "object") {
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
    rootFiles: readdirSync(REPO_ROOT),
    manifest: JSON.parse(read("package.json")),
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
