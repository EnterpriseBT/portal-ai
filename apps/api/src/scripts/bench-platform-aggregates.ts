/**
 * #1370 slice 11: how the platform function library's aggregates (and
 * PERIOD_OF, per row) hold up at volume, next to the native equivalent where
 * Postgres has one. Evidence for the spec's performance section; the test
 * suites never assert a time.
 *
 *   npm run bench:platform-aggregates -- [--rows 1000000,10000000]
 *     [--grouped 10000000:100000] [--timeout 30] [--only median,irr]
 *
 * It refuses a database URL that doesn't name `portal_ai_test`: it builds a
 * multi-million-row table, so it never runs against a real database. The
 * URL is DATABASE_URL, else the integration suite's default. The rows go in an unlogged table, dropped at
 * the end, since Postgres never scans a temp table with parallel workers;
 * the period set is a temp view, as a SQL session's is.
 *
 * Each case runs once as `EXPLAIN (ANALYZE, TIMING OFF, FORMAT JSON)`, which
 * reports the execution time without per-node timing overhead, and the hash
 * aggregate's peak memory and spill where the plan has one. A case that
 * passes the statement timeout (default 30 s, the API's) is reported as such.
 *
 * #1417: `--transform` times a whole-source transform's compute instead: the
 * statement `BulkTransformService.computeStaging` runs (an unlogged
 * `CREATE TABLE AS` carrying each row's key, its row as JSON, its cursor and
 * the windowed projection, then its primary key), for a running sum, a
 * running EMA and a per-group median, under the 10-minute compute limit.
 *
 *   npm run bench:platform-aggregates -- --transform
 *     [--rows 1000000] [--grouped 1000000:100000,10000000:100000]
 */

import postgres from "postgres";

type Sql = ReturnType<typeof postgres>;

interface Case {
  name: string;
  /** The aggregate (or per-row) expression; `g` is the group column. */
  platform: string;
  /** The native equivalent, when Postgres has one. */
  native?: string;
  /** `rows`: PERIOD_OF, evaluated per row rather than aggregated; `days`:
   *  the documented pattern, totals by day first and PERIOD_OF per day. */
  kind?: "aggregate" | "rows" | "days";
}

const CASES: Case[] = [
  {
    name: "median",
    platform: "platform.median(v)",
    native: "percentile_cont(0.5) WITHIN GROUP (ORDER BY v)",
  },
  {
    name: "percentile",
    platform: "platform.percentile(array_agg(v), 0.9)",
    native: "percentile_cont(0.9) WITHIN GROUP (ORDER BY v)",
  },
  { name: "stdev", platform: "platform.stdev(v)", native: "stddev_samp(v)" },
  { name: "var", platform: "platform.var(v)", native: "var_samp(v)" },
  { name: "npv", platform: "platform.npv(0.0001, v ORDER BY ord)" },
  { name: "irr", platform: "platform.irr(v ORDER BY ord)" },
  {
    name: "xnpv",
    platform:
      "platform.xnpv(0.05, array_agg(v ORDER BY d, ord), array_agg(d ORDER BY d, ord))",
  },
  {
    name: "xirr",
    platform:
      "platform.xirr(array_agg(v ORDER BY d, ord), array_agg(d ORDER BY d, ord))",
  },
  { name: "ema", platform: "platform.ema(v, 0.2 ORDER BY ord)" },
  {
    name: "period_of (stored set)",
    platform: "platform.period_of(d, 'bench_fy')",
    kind: "rows",
  },
  {
    name: "period_of (built-in)",
    platform: "platform.period_of(d, 'calendar_quarter')",
    kind: "rows",
  },
  {
    name: "period_of (stored set, day first)",
    platform: "platform.period_of(day, 'bench_fy')",
    kind: "days",
  },
];

/** #1417: windowed projections, as an agent writes them for a transform. */
const TRANSFORM_CASES: Array<{ name: string; projection: string }> = [
  { name: "running sum", projection: "sum(v) OVER (ORDER BY ord, g)" },
  {
    name: "running ema",
    projection: "platform.ema(v, 0.2) OVER (ORDER BY ord, g)",
  },
  {
    name: "median per group",
    projection: "platform.median(v) OVER (PARTITION BY g)",
  },
  {
    name: "share of group total",
    projection: "v / NULLIF(sum(v) OVER (PARTITION BY g), 0)",
  },
];

/** The compute statement's shape, timed end to end (it can't be EXPLAINed
 *  as one statement with its primary key). */
async function measureTransform(
  sql: Sql,
  projection: string
): Promise<Measurement> {
  const started = Date.now();
  try {
    await sql.unsafe("DROP TABLE IF EXISTS bench_transform_staging");
    await sql.unsafe(`
      CREATE UNLOGGED TABLE bench_transform_staging AS
      WITH batch AS (SELECT * FROM bench_platform_aggregates)
      SELECT (batch.g || ':' || batch.ord) AS "__src_key",
             row_to_json(batch.*) AS "__source_row",
             (batch.g || ':' || batch.ord) AS "__cursor",
             (${projection}) AS value
        FROM batch`);
    await sql.unsafe(
      'ALTER TABLE bench_transform_staging ADD PRIMARY KEY ("__cursor")'
    );
    return { ms: Date.now() - started, note: "" };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (/statement timeout/i.test(message)) {
      return { ms: null, note: "timed out" };
    }
    return { ms: null, note: `error: ${message.slice(0, 80)}` };
  } finally {
    await sql.unsafe("DROP TABLE IF EXISTS bench_transform_staging");
  }
}

function arg(flag: string): string | undefined {
  const i = process.argv.indexOf(flag);
  return i === -1 ? undefined : process.argv[i + 1];
}

function databaseUrl(): string {
  const url =
    process.env.DATABASE_URL ??
    "postgresql://postgres:postgres@postgres-test:5432/portal_ai_test";
  if (!url.includes("portal_ai_test")) {
    throw new Error(
      "bench:platform-aggregates runs only against the test database (a URL naming portal_ai_test)."
    );
  }
  return url;
}

/**
 * `rows` rows over `groups` groups. Each group's flows open with one large
 * outflow and continue with inflows from 0 to 99.9, 30 days apart: conventional
 * flows, as an investment's are, with one rate to find. Deterministic.
 */
async function buildTable(sql: Sql, rows: number, groups: number) {
  await sql.unsafe("DROP TABLE IF EXISTS bench_platform_aggregates");
  await sql.unsafe(`
    CREATE UNLOGGED TABLE bench_platform_aggregates AS
    SELECT (i % ${groups}) AS g,
           (i / ${groups}) AS ord,
           CASE WHEN i / ${groups} = 0 THEN -40.0 * (${rows} / ${groups})
                ELSE ((i * 7919) % 1000) / 10.0 END::double precision AS v,
           (DATE '2000-01-01' + ((i / ${groups}) * 30 % 36500)::int) AS d
    FROM generate_series(0::bigint, ${rows} - 1) AS i`);
  await sql.unsafe("ANALYZE bench_platform_aggregates");
}

/** A stored set like an org's fiscal calendar: 4-week periods, 1950-2149,
 *  indexed as `period_set_periods_lookup_idx` indexes the real table. */
async function buildPeriods(sql: Sql) {
  await sql.unsafe("DROP VIEW IF EXISTS pg_temp._period_set_periods");
  await sql.unsafe("DROP TABLE IF EXISTS pg_temp.bench_periods");
  await sql.unsafe(`
    CREATE TEMP TABLE bench_periods AS
    SELECT 'bench_fy'::text AS set_key, n AS ordinal,
           1950 + n / 13 AS fiscal_year, 'P' || (n % 13 + 1) AS name,
           (DATE '1950-01-01' + n * 28) AS start_date,
           (DATE '1950-01-01' + n * 28 + 27) AS end_date
    FROM generate_series(0, 13 * 200 - 1) AS n`);
  await sql.unsafe(
    "CREATE INDEX ON bench_periods (set_key, start_date, end_date)"
  );
  await sql.unsafe("ANALYZE bench_periods");
  await sql.unsafe(`
    CREATE TEMP VIEW _period_set_periods AS
    SELECT set_key, ordinal, fiscal_year, name, start_date, end_date
    FROM bench_periods`);
}

interface PlanNode {
  "Node Type"?: string;
  "Peak Memory Usage"?: number;
  "Disk Usage"?: number;
  "Workers Launched"?: number;
  Plans?: PlanNode[];
}

function walk(node: PlanNode, visit: (n: PlanNode) => void) {
  visit(node);
  for (const child of node.Plans ?? []) walk(child, visit);
}

interface Measurement {
  ms: number | null;
  note: string;
}

async function measure(sql: Sql, query: string): Promise<Measurement> {
  try {
    const [row] = await sql.unsafe(
      `EXPLAIN (ANALYZE, TIMING OFF, FORMAT JSON) ${query}`
    );
    const [plan] = row["QUERY PLAN"] as Array<{
      "Execution Time": number;
      Plan: PlanNode;
    }>;
    const notes: string[] = [];
    walk(plan.Plan, (n) => {
      if (n["Peak Memory Usage"] != null) {
        notes.push(`hash ${Math.round(n["Peak Memory Usage"] / 1024)} MB`);
      }
      if (n["Disk Usage"]) {
        notes.push(`spill ${Math.round(n["Disk Usage"] / 1024)} MB`);
      }
      if (n["Workers Launched"]) {
        notes.push(`${n["Workers Launched"]} workers`);
      }
    });
    return { ms: plan["Execution Time"], note: notes.join(", ") };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (/statement timeout/i.test(message)) {
      return { ms: null, note: "timed out" };
    }
    return { ms: null, note: `error: ${message.slice(0, 80)}` };
  }
}

function queryFor(expr: string, c: Case, grouped: boolean): string {
  if (c.kind === "days") {
    return `SELECT count(*) FROM (
              SELECT ${expr} AS period, sum(total)
                FROM (SELECT d AS day, sum(v) AS total FROM bench_platform_aggregates GROUP BY d) s
               GROUP BY 1) p`;
  }
  if (c.kind === "rows") {
    return `SELECT count(*) FILTER (WHERE ${expr} IS NOT NULL) FROM bench_platform_aggregates`;
  }
  return grouped
    ? `SELECT count(x) FROM (SELECT ${expr} AS x FROM bench_platform_aggregates GROUP BY g) s`
    : `SELECT ${expr} FROM bench_platform_aggregates`;
}

const fmt = (m: Measurement | undefined) =>
  m == null
    ? "—"
    : m.ms == null
      ? m.note
      : `${(m.ms / 1000).toFixed(2)} s${m.note ? ` (${m.note})` : ""}`;

async function main() {
  const transform = process.argv.includes("--transform");
  const rowSizes = (
    arg("--rows") ?? (transform ? "1000000" : "1000000,10000000")
  )
    .split(",")
    .map(Number);
  const grouped = (
    arg("--grouped") ??
    (transform ? "1000000:100000,10000000:100000" : "10000000:100000")
  )
    .split(",")
    .filter(Boolean)
    .map((s) => s.split(":").map(Number) as [number, number]);
  // #1417: a transform's compute has the job's 10-minute limit.
  const timeoutS = Number(arg("--timeout") ?? (transform ? "600" : "30"));
  const only = arg("--only")?.split(",");
  const cases = only
    ? CASES.filter((c) => only.some((o) => c.name.startsWith(o)))
    : CASES;

  const sql = postgres(databaseUrl(), { max: 1, onnotice: () => {} });
  try {
    const [{ version }] = await sql`SELECT version()`;
    const [{ work_mem }] = await sql`SHOW work_mem`;
    const [{ max_parallel_workers_per_gather: workers }] =
      await sql`SHOW max_parallel_workers_per_gather`;
    console.log(`# ${version}`);
    console.log(
      `# work_mem ${work_mem}, max_parallel_workers_per_gather ${workers}, statement_timeout ${timeoutS} s\n`
    );
    await buildPeriods(sql);

    const runs: Array<[number, number]> = [
      ...rowSizes.map((n) => [n, 1] as [number, number]),
      ...grouped,
    ];
    for (const [rows, groups] of runs) {
      process.stdout.write(`building ${rows} rows / ${groups} groups… `);
      await sql.unsafe("SET statement_timeout = 0");
      await buildTable(sql, rows, groups);
      console.log("done");
      await sql.unsafe(`SET statement_timeout = '${timeoutS}s'`);
      console.log(
        `\n## ${rows.toLocaleString()} rows, ${groups.toLocaleString()} group(s)\n`
      );
      if (transform) {
        console.log("| projection | compute |");
        console.log("|---|---|");
        for (const c of TRANSFORM_CASES) {
          // A whole-source median over one group is one value per record,
          // the same everywhere: not a case anyone asks for at 1 group.
          if (c.projection.includes("PARTITION BY") && groups === 1) continue;
          console.log(
            `| ${c.name} | ${fmt(await measureTransform(sql, c.projection))} |`
          );
        }
        continue;
      }
      console.log("| function | platform | native |");
      console.log("|---|---|---|");
      for (const c of cases) {
        if (c.kind && c.kind !== "aggregate" && groups > 1) continue;
        const platform = await measure(
          sql,
          queryFor(c.platform, c, groups > 1)
        );
        const native = c.native
          ? await measure(sql, queryFor(c.native, c, groups > 1))
          : undefined;
        console.log(`| ${c.name} | ${fmt(platform)} | ${fmt(native)} |`);
      }
    }
  } finally {
    await sql.unsafe("DROP TABLE IF EXISTS bench_platform_aggregates");
    await sql.unsafe("DROP TABLE IF EXISTS bench_transform_staging");
    await sql.end();
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
