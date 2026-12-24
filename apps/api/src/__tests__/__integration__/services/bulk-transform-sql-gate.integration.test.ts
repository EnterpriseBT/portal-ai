/**
 * #660: BulkTransformService splices agent SQL (the projection and the
 * sourceFilter WHERE fragment) into queries it runs on the default connection —
 * outside the SQL session. The service re-checks the exact SQL it built: the
 * source entity's own wide table is the only relation, with no sub-selects and
 * only allowlisted functions — so a queued job can't read another org's data
 * even if it bypassed the tool's pre-flight. Rejected before any query runs.
 */
import { describe, it, expect, beforeAll, afterAll } from "@jest/globals";
import { sql } from "drizzle-orm";

import { db } from "../../../db/client.js";
import { BulkTransformService } from "../../../services/bulk-transform.service.js";
import * as schema from "../../../db/schema/index.js";
import { PeriodSetService } from "../../../services/period-set.service.js";
import {
  applyPlatformSqlScope,
  PERIOD_VIEW,
} from "../../../utils/platform-sql-scope.util.js";
import {
  createOrganization,
  createUser,
  generateId,
} from "../utils/application.util.js";

const ORG = generateId();
const SOURCE = generateId();

describe("BulkTransformService SQL gate (#660)", () => {
  it("explainExpression rejects a cross-tenant sub-select before running EXPLAIN", async () => {
    await expect(
      BulkTransformService.explainExpression(
        SOURCE,
        ORG,
        `(SELECT count(*) FROM "er__${generateId()}") AS stolen`
      )
    ).rejects.toMatchObject({ code: "PORTAL_SQL_FORBIDDEN" });
  });

  it("runBatch rejects a projection that reaches another relation", async () => {
    await expect(
      BulkTransformService.runBatch({
        sourceConnectorEntityId: SOURCE,
        organizationId: ORG,
        keyField: "c_id",
        dedupeByKey: true,
        expression: "(SELECT max(secret) FROM entity_records) AS s",
        batchSize: 10,
        offset: 0,
      } as never)
    ).rejects.toMatchObject({ code: "PORTAL_SQL_FORBIDDEN" });
  });

  // #1370: a job that skipped the tool's pre-flight (queued before the rule,
  // or retried from the queue) still can't run a window page by page.
  it.each([
    "avg(c_close) OVER (ORDER BY c_day ROWS 19 PRECEDING) AS sma",
    "sum(c_amount) AS total",
  ])("runBatch refuses a projection over many rows: %s", async (expression) => {
    await expect(
      BulkTransformService.runBatch({
        sourceConnectorEntityId: SOURCE,
        organizationId: ORG,
        keyField: "c_id",
        expression,
        batchSize: 10,
      } as never)
    ).rejects.toMatchObject({
      code: "PORTAL_SQL_FORBIDDEN",
      details: { reason: "row_set_function" },
    });
  });

  // #1417: a window is allowed (the job computes it over the whole source);
  // an aggregate without OVER is still refused before EXPLAIN runs.
  it("explainExpression refuses an aggregate without OVER before running EXPLAIN", async () => {
    await expect(
      BulkTransformService.explainExpression(
        SOURCE,
        ORG,
        "SUM(c_close) AS total"
      )
    ).rejects.toMatchObject({
      code: "PORTAL_SQL_FORBIDDEN",
      details: { reason: "aggregate_without_over" },
    });
  });

  it("fetchSourceBatch rejects a WHERE fragment with a sub-select", async () => {
    await expect(
      BulkTransformService.fetchSourceBatch({
        sourceConnectorEntityId: SOURCE,
        organizationId: ORG,
        whereSqlFragment: "c_id IN (SELECT id FROM users)",
        batchSize: 10,
        offset: 0,
      } as never)
    ).rejects.toMatchObject({ code: "PORTAL_SQL_FORBIDDEN" });
  });

  it("fetchSourceBatch rejects a WHERE fragment that closes the clause to add a relation", async () => {
    await expect(
      BulkTransformService.fetchSourceBatch({
        sourceConnectorEntityId: SOURCE,
        organizationId: ORG,
        whereSqlFragment:
          "true) UNION ALL SELECT * FROM entity_records WHERE (true",
        batchSize: 10,
        offset: 0,
      } as never)
    ).rejects.toMatchObject({ code: "PORTAL_SQL_FORBIDDEN" });
  });

  // #667: a commented fragment must pass the gate (fenced on its own lines)
  // and reach Postgres. The source table doesn't exist in this suite, so a
  // gate pass shows up as a database error, not PORTAL_SQL_FORBIDDEN.
  it("#667: a WHERE fragment with a trailing comment passes the gate (reaches Postgres)", async () => {
    const err = await BulkTransformService.fetchSourceBatch({
      sourceConnectorEntityId: SOURCE,
      organizationId: ORG,
      whereSqlFragment: "c_id > 1 -- note",
      batchSize: 10,
      offset: 0,
    } as never).then(
      () => null,
      (e: unknown) => e as { code?: string; cause?: { code?: string } }
    );
    expect(err?.code).not.toBe("PORTAL_SQL_FORBIDDEN");
    expect(err?.cause?.code).toBe("42P01"); // the missing source table
  });

  it("#667: a projection with a trailing comment keeps its FROM (reaches Postgres against the source)", async () => {
    const err = await BulkTransformService.explainExpression(
      SOURCE,
      ORG,
      "c_id * 2 AS x -- note"
    ).then(
      () => null,
      (e: unknown) => e as { code?: string; cause?: { code?: string } }
    );
    expect(err?.code).not.toBe("PORTAL_SQL_FORBIDDEN");
    expect(err?.cause?.code).toBe("42P01"); // FROM the (missing) source table
  });

  it("#669: fetchSourceBatch refuses a WHERE fragment that escapes its parentheses, before any query", async () => {
    await expect(
      BulkTransformService.fetchSourceBatch({
        sourceConnectorEntityId: SOURCE,
        organizationId: ORG,
        whereSqlFragment: "c_id > 1) OR (c_id < 0",
        batchSize: 10,
        offset: 0,
      } as never)
    ).rejects.toMatchObject({
      code: "PORTAL_SQL_FORBIDDEN",
      message: expect.stringMatching(/single condition/),
    });
  });
});

/**
 * #671: the SQL-kind batch read and every source count honour
 * sourceFilter.whereSqlFragment. A real 4-row source wide table (amounts 5,
 * 20, 0, 50) carries only the columns these queries read.
 */
describe("BulkTransformService sourceFilter on the SQL-kind path (#671)", () => {
  const ENTITY = generateId();
  const TABLE = `"er__${ENTITY}"`;
  const FILTER = "c_amount > 10 OR c_amount IS NULL";

  beforeAll(async () => {
    await db.execute(
      sql.raw(
        `CREATE TABLE ${TABLE} (entity_record_id text PRIMARY KEY, ` +
          `organization_id text NOT NULL, c_id text NOT NULL, c_amount numeric, deleted bigint)`
      )
    );
    await db.execute(
      sql.raw(
        `INSERT INTO ${TABLE} VALUES ` +
          `('r1','${ORG}','O1',5), ('r2','${ORG}','O2',20), ` +
          `('r3','${ORG}','O3',0), ('r4','${ORG}','O4',50), ` +
          // Another org's row must never be counted or read.
          `('r5','${generateId()}','X1',99)`
      )
    );
  });

  afterAll(async () => {
    await db.execute(sql.raw(`DROP TABLE IF EXISTS ${TABLE}`));
  });

  const batch = (whereSqlFragment?: string) =>
    BulkTransformService.runBatch({
      sourceConnectorEntityId: ENTITY,
      targetConnectorEntityId: ENTITY,
      organizationId: ORG,
      expression: "c_amount * 2 AS c_doubled",
      keyField: "c_id",
      dedupeByKey: true,
      batchSize: 100,
      jobId: "job-671",
      userId: "user-671",
      whereSqlFragment,
    });

  it("countSourceRows counts only the rows the fragment selects", async () => {
    expect(
      await BulkTransformService.countSourceRows(ENTITY, ORG, FILTER)
    ).toBe(2);
  });

  it("countSourceRows without a fragment still counts the whole org's source", async () => {
    expect(await BulkTransformService.countSourceRows(ENTITY, ORG)).toBe(4);
  });

  it("runBatch with the fragment returns exactly the selected rows", async () => {
    const { rows } = await batch(FILTER);
    expect(rows.map((r) => r.__src_key).sort()).toEqual(["O2", "O4"]);
    expect(rows.map((r) => Number(r.c_doubled)).sort((a, b) => a - b)).toEqual([
      40, 100,
    ]);
  });

  it("runBatch without a fragment still returns every row of the org", async () => {
    const { rows } = await batch();
    expect(rows.map((r) => r.__src_key).sort()).toEqual([
      "O1",
      "O2",
      "O3",
      "O4",
    ]);
  });

  it.each([
    ["an OR-escape", "c_amount > 10) OR (c_amount < 0"],
    ["a CTE-escape", "true ORDER BY 1) , evil AS (SELECT 1"],
  ])(
    "runBatch and countSourceRows refuse %s before any query",
    async (_label, fragment) => {
      await expect(batch(fragment)).rejects.toMatchObject({
        code: "PORTAL_SQL_FORBIDDEN",
      });
      await expect(
        BulkTransformService.countSourceRows(ENTITY, ORG, fragment)
      ).rejects.toMatchObject({ code: "PORTAL_SQL_FORBIDDEN" });
    }
  );
});

/**
 * #671 code review: a filtered job that writes back into its own source makes
 * processed rows drop out of the filter, so OFFSET paging skipped rows. The
 * source reads page by keyset on entity_record_id instead.
 */
describe("BulkTransformService keyset paging (#671)", () => {
  const ENTITY = generateId();
  const TABLE = `"er__${ENTITY}"`;

  beforeAll(async () => {
    await db.execute(
      sql.raw(
        `CREATE TABLE ${TABLE} (entity_record_id text PRIMARY KEY, ` +
          `organization_id text NOT NULL, c_id text NOT NULL, c_doubled numeric, deleted bigint)`
      )
    );
    const values = Array.from(
      { length: 6 },
      (_, i) => `('r${i + 1}','${ORG}','K${i + 1}',NULL)`
    ).join(", ");
    await db.execute(sql.raw(`INSERT INTO ${TABLE} VALUES ${values}`));
  });

  afterAll(async () => {
    await db.execute(sql.raw(`DROP TABLE IF EXISTS ${TABLE}`));
  });

  const page = (afterEntityRecordId?: string) =>
    BulkTransformService.runBatch({
      sourceConnectorEntityId: ENTITY,
      targetConnectorEntityId: ENTITY,
      organizationId: ORG,
      expression: "",
      keyField: "c_id",
      dedupeByKey: true,
      batchSize: 2,
      afterEntityRecordId,
      jobId: "job-671-keyset",
      userId: "user-671",
      whereSqlFragment: "c_doubled IS NULL",
    });

  it("a self-targeting fill-in job reaches every matching row, page by page", async () => {
    const seen: string[] = [];
    let cursor: string | undefined;
    for (let i = 0; i < 10; i++) {
      const { rows, lastEntityRecordId } = await page(cursor);
      if (rows.length === 0) break;
      const keys = rows.map((r) => String(r.__src_key));
      seen.push(...keys);
      // The write lands on the source itself, so these rows stop matching.
      await db.execute(
        sql.raw(
          `UPDATE ${TABLE} SET c_doubled = 1 WHERE c_id IN (${keys
            .map((k) => `'${k}'`)
            .join(",")})`
        )
      );
      cursor = lastEntityRecordId;
    }
    expect(seen.sort()).toEqual(["K1", "K2", "K3", "K4", "K5", "K6"]);
  });

  it("refuses a projection that shadows a framing column (it would steer the cursor), before any query", async () => {
    await expect(
      BulkTransformService.runBatch({
        sourceConnectorEntityId: ENTITY,
        targetConnectorEntityId: ENTITY,
        organizationId: ORG,
        expression: `'{"entity_record_id":"zzz"}'::json AS "__source_row"`,
        keyField: "c_id",
        dedupeByKey: true,
        batchSize: 2,
        jobId: "job-671-alias",
        userId: "user-671",
      })
    ).rejects.toMatchObject({ code: "PORTAL_SQL_FORBIDDEN" });
  });

  it("takes the cursor from the server's own column", async () => {
    const { rows, lastEntityRecordId } = await BulkTransformService.runBatch({
      sourceConnectorEntityId: ENTITY,
      targetConnectorEntityId: ENTITY,
      organizationId: ORG,
      expression: "",
      keyField: "c_id",
      dedupeByKey: true,
      batchSize: 3,
      jobId: "job-671-cursor",
      userId: "user-671",
    });
    expect(rows).toHaveLength(3);
    expect(lastEntityRecordId).toBe("r3");
  });

  it("refuses a fragment that escapes into the cursor position, before any query", async () => {
    await expect(
      BulkTransformService.fetchSourceBatch({
        sourceConnectorEntityId: ENTITY,
        organizationId: ORG,
        keyField: "c_id",
        batchSize: 2,
        afterEntityRecordId: "r1",
        whereSqlFragment: `c_doubled IS NULL) AND ("entity_record_id" > 'r0'`,
      })
    ).rejects.toMatchObject({ code: "PORTAL_SQL_FORBIDDEN" });
  });
});

describe("BulkTransformService resolves platform functions like sql_query (#1370)", () => {
  const ENTITY = generateId();
  const TABLE = `"er__${ENTITY}"`;

  beforeAll(async () => {
    await db.execute(
      sql.raw(
        `CREATE TABLE ${TABLE} (entity_record_id text PRIMARY KEY, ` +
          `organization_id text NOT NULL, c_id text NOT NULL, ` +
          `c_revenue numeric, c_cost numeric, deleted bigint)`
      )
    );
    await db.execute(
      sql.raw(
        `INSERT INTO ${TABLE} VALUES ` +
          `('p1','${ORG}','P1',100,60), ('p2','${ORG}','P2',0,10), ` +
          `('p3','${ORG}','P3',200,50)`
      )
    );
  });

  afterAll(async () => {
    await db.execute(sql.raw(`DROP TABLE IF EXISTS ${TABLE}`));
  });

  const FILTER = "margin(c_revenue, c_cost) > 0.5";

  it("the pre-flight EXPLAIN accepts a platform function", async () => {
    await expect(
      BulkTransformService.explainExpression(
        ENTITY,
        ORG,
        "margin(c_revenue, c_cost) AS c_margin"
      )
    ).resolves.toBeUndefined();
  });

  it("countSourceRows and runBatch evaluate platform functions in the filter and projection", async () => {
    expect(
      await BulkTransformService.countSourceRows(ENTITY, ORG, FILTER)
    ).toBe(1);
    const { rows } = await BulkTransformService.runBatch({
      sourceConnectorEntityId: ENTITY,
      targetConnectorEntityId: ENTITY,
      organizationId: ORG,
      expression:
        "margin(c_revenue, c_cost) AS c_margin, if(c_revenue = 0, NULL, c_cost / c_revenue) AS c_ratio",
      keyField: "c_id",
      dedupeByKey: true,
      batchSize: 100,
      jobId: "job-1370",
      userId: "user-1370",
    });
    const byKey = Object.fromEntries(
      rows.map((r) => [r.__src_key, [r.c_margin, r.c_ratio]])
    );
    expect(Number(byKey.P1[0])).toBe(0.4);
    expect(byKey.P2).toEqual([null, null]);
    expect(Number(byKey.P3[0])).toBe(0.75);
    expect(Number(byKey.P3[1])).toBe(0.25);
  });

  it("fetchSourceBatch filters with a platform function", async () => {
    const rows = await BulkTransformService.fetchSourceBatch({
      sourceConnectorEntityId: ENTITY,
      organizationId: ORG,
      keyField: "c_id",
      batchSize: 100,
      whereSqlFragment: FILTER,
    });
    expect(rows.map((r) => r.c_id)).toEqual(["P3"]);
  });
});

describe("BulkTransformService reads the org's periods like sql_query (#1370)", () => {
  const ENTITY = generateId();
  const TABLE = `"er__${ENTITY}"`;
  let orgId: string;
  let otherOrgId: string;

  const newOrg = async () => {
    const user = createUser(`auth0|${generateId()}`);
    await db.insert(schema.users).values(user as never);
    const org = createOrganization(user.id);
    await db.insert(schema.organizations).values(org as never);
    return { orgId: org.id, userId: user.id };
  };

  /** What a sql_query session in `org` gives for `expr` over `closed`. */
  const inSession = async (org: string, expr: string, closed: string) => {
    let value: unknown;
    const done = new Error("rollback");
    await db
      .transaction(async (tx) => {
        await applyPlatformSqlScope(tx, org);
        const rows = (await tx.execute(
          sql.raw(
            `SELECT ${expr} AS v FROM (SELECT DATE '${closed}' AS c_closed) s`
          )
        )) as unknown as Array<{ v: unknown }>;
        value = rows[0]!.v;
        throw done;
      })
      .catch((e) => {
        if (e !== done) throw e;
      });
    return value;
  };

  const tempPeriodViews = async () => {
    const [row] = (await db.execute(
      sql.raw(
        `SELECT count(*)::int AS n FROM pg_class
         WHERE relname = '${PERIOD_VIEW}' AND relpersistence = 't'`
      )
    )) as unknown as Array<{ n: number }>;
    return row!.n;
  };

  beforeAll(async () => {
    const own = await newOrg();
    const other = await newOrg();
    orgId = own.orgId;
    otherOrgId = other.orgId;
    const goal = {
      kind: "listed" as const,
      periods: [
        { name: "Spring goal", start: "2025-03-15", end: "2025-09-14" },
      ],
    };
    await PeriodSetService.create(orgId, own.userId, {
      key: "goal_window",
      name: "Goal window",
      definition: goal,
    });
    await PeriodSetService.create(otherOrgId, other.userId, {
      key: "other_window",
      name: "Other window",
      definition: goal,
    });
    await db.execute(
      sql.raw(
        `CREATE TABLE ${TABLE} (entity_record_id text PRIMARY KEY, ` +
          `organization_id text NOT NULL, c_id text NOT NULL, c_closed date, deleted bigint)`
      )
    );
    await db.execute(
      sql.raw(
        `INSERT INTO ${TABLE} VALUES ` +
          `('r1','${orgId}','R1','2025-06-01'), ('r2','${orgId}','R2','2025-12-01')`
      )
    );
  });

  afterAll(async () => {
    await db.execute(sql.raw(`DROP TABLE IF EXISTS ${TABLE}`));
    for (const org of [orgId, otherOrgId]) {
      await db.execute(
        sql`DELETE FROM period_sets WHERE organization_id = ${org}`
      );
    }
  });

  const batch = (expression: string) =>
    BulkTransformService.runBatch({
      sourceConnectorEntityId: ENTITY,
      targetConnectorEntityId: ENTITY,
      organizationId: orgId,
      expression,
      keyField: "c_id",
      dedupeByKey: true,
      batchSize: 100,
      jobId: "job-1370-periods",
      userId: "user-1370",
    });

  it("gives each row the period a sql_query session gives", async () => {
    const expr = "period_of(c_closed, 'goal_window')";
    const { rows } = await batch(`${expr} AS c_goal`);
    const byKey = Object.fromEntries(rows.map((r) => [r.__src_key, r.c_goal]));
    expect(byKey).toEqual({
      R1: await inSession(orgId, expr, "2025-06-01"),
      R2: await inSession(orgId, expr, "2025-12-01"),
    });
    expect(byKey.R1).toBe("Spring goal");
    expect(byKey.R2).toBeNull();
  });

  it("filters by a period, counting what it reads", async () => {
    expect(
      await BulkTransformService.countSourceRows(
        ENTITY,
        orgId,
        "period_of(c_closed, 'calendar_quarter') = '2025 Q2'"
      )
    ).toBe(1);
  });

  it("refuses another org's set key", async () => {
    await expect(
      batch("period_of(c_closed, 'other_window') AS c_goal")
    ).rejects.toMatchObject({
      cause: {
        message: expect.stringMatching(/^unknown period set: 'other_window'/),
      },
    });
  });

  it("leaves no period view on a pooled connection", async () => {
    await batch("period_of(c_closed, 'goal_window') AS c_goal");
    await BulkTransformService.explainExpression(
      ENTITY,
      orgId,
      "period_of(c_closed, 'goal_window') AS c_goal"
    );
    expect(await tempPeriodViews()).toBe(0);
  });
});
