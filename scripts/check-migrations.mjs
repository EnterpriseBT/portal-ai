#!/usr/bin/env node
/**
 * Fails when a NEW drizzle migration contains destructive DDL that isn't
 * explicitly acknowledged (#581).
 *
 * Why this exists: a residency install upgrades by applying pending migrations
 * on the customer's own data (`db:upgrade`), forward-only — there is no
 * schema-rollback path. A stray `DROP COLUMN`/`DROP TABLE`/`TRUNCATE`/type
 * change that slips into a migration is therefore irreversible against a
 * customer's data, and nothing else in CI would notice: the migration is valid
 * SQL and the build stays green. This gate makes destructive DDL a DELIBERATE,
 * in-file act — the same "an eslint-disable carries its reason in-file"
 * convention the repo already runs on. Expand-only stays the rule; a genuine
 * post-deprecation cleanup is allowed, but only with a stated reason.
 *
 * It is NOT a block on intent: a destructive statement passes if it carries
 * `-- destructive-ok: <reason>` (non-empty) on the same line or the line above.
 *
 * Grandfathering: the 20 pre-existing migrations with destructive DDL are
 * historical, applied, and immutable. The gate enforces only on migrations
 * indexed above BASELINE_MAX_MIGRATION_INDEX — every future migration is
 * `0096+` and is checked; history (0000–0095) is left untouched.
 *
 * Migration SQL has no natural unit-test surface, so the pure rule runs against
 * embedded synthetic fixtures on every invocation, then against the real tree.
 * `--self-test` runs only the fixtures.
 *
 * A second rule (#952): a new migration may not write the system principal as
 * a literal. Data migrations once wrote 'SYSTEM' or 'system' as `created_by`,
 * but the principal is the environment's SYSTEM_ID (prod's is a UUID), so
 * `created_by_system` grants never matched those rows. Write
 * `portalai_system_id()` (0133) instead. A legitimate `'system'` (a policy or
 * role `kind`) passes with `-- principal-literal-ok: <reason>` on its line or
 * the line above. Migrations up to 0133 (history, and the repair itself) are
 * grandfathered.
 *
 * A third rule (#1470): the journal's `when` stamps strictly increase. The
 * migrator applies a migration only when its `when` is later than the last
 * applied one's, so a migration stamped earlier than the one before it is
 * skipped on every database that already has that one, silently. A branch
 * whose migration is renumbered behind another at rebase must also restamp
 * it. Entries up to JOURNAL_BASELINE_MAX_MIGRATION_INDEX are history (three
 * are out of order) and are grandfathered.
 *
 * Usage: npm run lint:migrations [-- --self-test]
 */

import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MIGRATIONS_DIR = path.join(REPO_ROOT, "apps", "api", "drizzle");

/**
 * The highest migration index whose destructive DDL is grandfathered. History
 * (0000–0095) is applied and immutable; every new migration is 0096+ and is
 * enforced. This never needs bumping — new files always sort above it.
 */
const BASELINE_MAX_MIGRATION_INDEX = 95;

/** #952: history and the repair (0133) predate the principal-literal rule. */
const PRINCIPAL_BASELINE_MAX_MIGRATION_INDEX = 133;

/** #1470: history up to 0173 predates the journal-order rule. */
const JOURNAL_BASELINE_MAX_MIGRATION_INDEX = 173;

/** Destructive DDL patterns, matched case-insensitively per statement-line. */
const DESTRUCTIVE = [
  { name: "DROP TABLE", re: /\bDROP\s+TABLE\b/i },
  { name: "DROP COLUMN", re: /\bDROP\s+COLUMN\b/i },
  { name: "DROP CONSTRAINT", re: /\bDROP\s+CONSTRAINT\b/i },
  { name: "TRUNCATE", re: /\bTRUNCATE\b/i },
  // `SET DATA TYPE` and a bare `TYPE` change both contain `TYPE`; a plain
  // `SET DEFAULT` / `SET NOT NULL` does not, so it isn't flagged.
  { name: "ALTER COLUMN TYPE", re: /\bALTER\s+COLUMN\b.*\bTYPE\b/i },
];

/** A non-empty `-- destructive-ok: <reason>` acknowledgment. */
const ACK = /--\s*destructive-ok:\s*\S/i;

/** Blank out single-quoted string literals so a keyword inside data is ignored. */
function blankStrings(line) {
  return line.replace(/'(?:[^']|'')*'/g, (m) => " ".repeat(m.length));
}

/** Split a line into its code part (before `--`) and whether it carries an ack. */
function splitComment(line) {
  const idx = line.indexOf("--");
  if (idx === -1) return { code: line, ack: false };
  return { code: line.slice(0, idx), ack: ACK.test(line.slice(idx)) };
}

/**
 * Pure rule: return the unacknowledged destructive statements in `sql`.
 * A statement is acknowledged by a `-- destructive-ok: <reason>` on its own
 * line or the line immediately above it. Index-independent — the caller decides
 * which files to run it on.
 */
export function findViolations(sql) {
  const lines = sql.split("\n");
  const violations = [];
  for (let i = 0; i < lines.length; i++) {
    const { code, ack: sameLineAck } = splitComment(lines[i]);
    const scannable = blankStrings(code);
    const hit = DESTRUCTIVE.find((d) => d.re.test(scannable));
    if (!hit) continue;
    const prevAck = i > 0 && ACK.test(lines[i - 1]);
    if (sameLineAck || prevAck) continue;
    violations.push({ line: i + 1, keyword: hit.name, text: lines[i].trim() });
  }
  return violations;
}

/** The system principal written as a literal, exact case (#952). */
const PRINCIPAL_LITERAL = /'(?:SYSTEM|system)'/;

/** A non-empty `-- principal-literal-ok: <reason>` acknowledgment. */
const PRINCIPAL_ACK = /--\s*principal-literal-ok:\s*\S/i;

/**
 * Pure rule (#952): the lines of `sql` that write `'SYSTEM'` / `'system'`
 * outside a comment, unless acknowledged on that line or the line above.
 */
/** Index of the line's `--` comment, ignoring a `--` inside a string literal. */
function commentStart(line) {
  let inString = false;
  for (let i = 0; i < line.length; i++) {
    if (line[i] === "'") inString = !inString; // '' toggles twice: still in
    else if (!inString && line[i] === "-" && line[i + 1] === "-") return i;
  }
  return -1;
}

export function findPrincipalLiterals(sql) {
  const lines = sql.split("\n");
  const hits = [];
  for (let i = 0; i < lines.length; i++) {
    const idx = commentStart(lines[i]);
    const code = idx === -1 ? lines[i] : lines[i].slice(0, idx);
    if (!PRINCIPAL_LITERAL.test(code)) continue;
    const ack =
      (idx !== -1 && PRINCIPAL_ACK.test(lines[i].slice(idx))) ||
      (i > 0 && PRINCIPAL_ACK.test(lines[i - 1]));
    if (!ack) hits.push({ line: i + 1, text: lines[i].trim() });
  }
  return hits;
}

/**
 * Pure rule (#1470): the journal entries past `baselineMaxIndex` whose `when`
 * isn't later than the entry before them.
 */
export function findJournalOrderProblems(entries, baselineMaxIndex = -1) {
  const problems = [];
  for (let i = 1; i < entries.length; i++) {
    const prev = entries[i - 1];
    const e = entries[i];
    if (e.idx <= baselineMaxIndex) continue;
    if (!(e.when > prev.when)) {
      problems.push({
        tag: e.tag,
        text: `when ${e.when} is not later than ${prev.tag}'s ${prev.when}`,
      });
    }
  }
  return problems;
}

/** Numeric index from a `NNNN_name.sql` basename, or null. */
function migrationIndex(basename) {
  const m = /^(\d{4})_/.exec(basename);
  return m ? Number(m[1]) : null;
}

// ── Self-test fixtures (exercise the pure rule) ──────────────────────

const FIXTURES = [
  { name: "unacknowledged DROP COLUMN fails", sql: `ALTER TABLE "t" DROP COLUMN "c";`, expect: 1 },
  {
    name: "acknowledged (line above) passes",
    sql: `-- destructive-ok: removing legacy column after the deprecation window\nALTER TABLE "t" DROP COLUMN "c";`,
    expect: 0,
  },
  {
    name: "acknowledged (trailing) passes",
    sql: `ALTER TABLE "t" DROP COLUMN "c"; -- destructive-ok: legacy`,
    expect: 0,
  },
  { name: "empty-reason marker fails", sql: `-- destructive-ok:\nDROP TABLE "t";`, expect: 1 },
  {
    name: "additive migration passes",
    sql: `CREATE TABLE "t" ("id" text);\nALTER TABLE "t" ADD COLUMN "c" text;\nALTER TABLE "t" ALTER COLUMN "c" SET NOT NULL;`,
    expect: 0,
  },
  { name: "TRUNCATE flagged", sql: `TRUNCATE TABLE "t";`, expect: 1 },
  { name: "DROP CONSTRAINT flagged", sql: `ALTER TABLE "t" DROP CONSTRAINT "t_c_key";`, expect: 1 },
  { name: "type change flagged", sql: `ALTER TABLE "t" ALTER COLUMN "c" SET DATA TYPE integer;`, expect: 1 },
  {
    name: "keyword inside a string is not flagged",
    sql: `INSERT INTO "t" ("note") VALUES ('remember to DROP TABLE later');`,
    expect: 0,
  },
  // #952: the principal-literal rule.
  {
    rule: "principal",
    name: "a 'SYSTEM' creator in VALUES fails",
    sql: `INSERT INTO "t" ("id", "created_by") VALUES ('x', 'SYSTEM');`,
    expect: 1,
  },
  {
    rule: "principal",
    name: "a 'system' creator from SELECT fails",
    sql: `INSERT INTO "t" ("id", "created_by")\nSELECT o.id, 'system' FROM "organizations" o;`,
    expect: 1,
  },
  {
    rule: "principal",
    name: "an acknowledged kind = 'system' passes",
    sql: `-- principal-literal-ok: a policy kind, not a creator\nWHERE p."kind" = 'system'`,
    expect: 0,
  },
  {
    rule: "principal",
    name: "an empty-reason principal ack fails",
    sql: `WHERE p."kind" = 'system' -- principal-literal-ok:`,
    expect: 1,
  },
  {
    rule: "principal",
    name: "a `--` inside a string doesn't hide a later literal",
    sql: `INSERT INTO "t" ("note", "created_by") VALUES ('a--b', 'SYSTEM');`,
    expect: 1,
  },
  {
    rule: "principal",
    name: "a literal inside a trailing comment passes",
    sql: `UPDATE "t" SET "x" = 1; -- was 'SYSTEM' before #952`,
    expect: 0,
  },
  {
    rule: "principal",
    name: "portalai_system_id() passes",
    sql: `INSERT INTO "t" ("id", "created_by") VALUES ('x', portalai_system_id());`,
    expect: 0,
  },
  // #1470: the journal-order rule.
  {
    rule: "journal",
    name: "increasing stamps pass",
    entries: [
      { idx: 0, tag: "0000_a", when: 1 },
      { idx: 1, tag: "0001_b", when: 2 },
      { idx: 2, tag: "0002_c", when: 3 },
    ],
    expect: 0,
  },
  {
    rule: "journal",
    name: "a stamp earlier than the one before it fails",
    entries: [
      { idx: 0, tag: "0000_a", when: 1 },
      { idx: 1, tag: "0001_b", when: 5 },
      { idx: 2, tag: "0002_c", when: 3 },
    ],
    expect: 1,
  },
  {
    rule: "journal",
    name: "an equal stamp fails",
    entries: [
      { idx: 0, tag: "0000_a", when: 4 },
      { idx: 1, tag: "0001_b", when: 4 },
    ],
    expect: 1,
  },
  {
    rule: "journal",
    name: "an out-of-order stamp at or below the baseline passes",
    baseline: 1,
    entries: [
      { idx: 0, tag: "0000_a", when: 5 },
      { idx: 1, tag: "0001_b", when: 3 },
      { idx: 2, tag: "0002_c", when: 6 },
    ],
    expect: 0,
  },
];

function runSelfTest() {
  const failures = [];
  for (const f of FIXTURES) {
    const got =
      f.rule === "journal"
        ? findJournalOrderProblems(f.entries, f.baseline).length
        : (f.rule === "principal" ? findPrincipalLiterals : findViolations)(f.sql).length;
    if (got !== f.expect) failures.push(`  ✗ ${f.name}: expected ${f.expect} violation(s), got ${got}`);
  }
  if (failures.length > 0) {
    console.error(`self-test: ${failures.length} of ${FIXTURES.length} fixture(s) failed`);
    console.error(failures.join("\n"));
    return false;
  }
  console.log(`self-test: ${FIXTURES.length} fixture(s) passed`);
  return true;
}

function runRealTree() {
  const files = readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith(".sql"));
  const problems = [];
  const principal = [];
  for (const file of files) {
    const idx = migrationIndex(file);
    if (idx === null || idx <= BASELINE_MAX_MIGRATION_INDEX) continue; // grandfathered
    const sql = readFileSync(path.join(MIGRATIONS_DIR, file), "utf8");
    for (const v of findViolations(sql)) {
      problems.push(`  ${file}:${v.line}  [${v.keyword}]  ${v.text}`);
    }
    if (idx > PRINCIPAL_BASELINE_MAX_MIGRATION_INDEX) {
      for (const v of findPrincipalLiterals(sql)) {
        principal.push(`  ${file}:${v.line}  ${v.text}`);
      }
    }
  }
  const journal = findJournalOrderProblems(
    JSON.parse(readFileSync(path.join(MIGRATIONS_DIR, "meta", "_journal.json"), "utf8")).entries,
    JOURNAL_BASELINE_MAX_MIGRATION_INDEX
  );
  let ok = true;
  if (journal.length > 0) {
    ok = false;
    console.error(
      `lint:migrations: ${journal.length} journal entr${journal.length === 1 ? "y" : "ies"} out of order:\n` +
        journal.map((j) => `  ${j.tag}: ${j.text}`).join("\n") +
        `\n\nThe migrator skips a migration stamped no later than the last one a database applied.\n` +
        `Renumber the migration after the ones before it, and set its journal \`when\` later than theirs.`
    );
  }
  if (principal.length > 0) {
    ok = false;
    console.error(
      `lint:migrations: ${principal.length} literal system principal(s) in new migrations:\n` +
        principal.join("\n") +
        `\n\nThe principal is the environment's SYSTEM_ID, not 'SYSTEM'/'system' (#952).\n` +
        `Write created_by as portalai_system_id(). For a 'system' that isn't a principal\n` +
        `(e.g. kind = 'system'), add \`-- principal-literal-ok: <reason>\` on the line or the line above.`
    );
  }
  if (problems.length > 0) {
    console.error(
      `lint:migrations: ${problems.length} unacknowledged destructive statement(s) in new migrations:\n` +
        problems.join("\n") +
        `\n\nEach is irreversible against a customer's data on upgrade (forward-only).\n` +
        `If intended, add \`-- destructive-ok: <reason>\` on the statement or the line above.`
    );
    ok = false;
  }
  if (!ok) return false;
  console.log(
    `lint:migrations: no unacknowledged destructive DDL in migrations > ${BASELINE_MAX_MIGRATION_INDEX}, ` +
      `no literal system principal in migrations > ${PRINCIPAL_BASELINE_MAX_MIGRATION_INDEX}, ` +
      `journal in order past ${JOURNAL_BASELINE_MAX_MIGRATION_INDEX}`
  );
  return true;
}

const selfTestOnly = process.argv.includes("--self-test");
const ok = runSelfTest() && (selfTestOnly || runRealTree());
process.exit(ok ? 0 : 1);
