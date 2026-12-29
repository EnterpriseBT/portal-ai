import {
  jest,
  describe,
  it,
  expect,
  beforeAll,
  afterEach,
  afterAll,
} from "@jest/globals";
import { drizzle } from "drizzle-orm/postgres-js";
import { eq, sql } from "drizzle-orm";
import postgres from "postgres";
import { UnrecoverableError } from "bullmq";

import * as schema from "../../../db/schema/index.js";
import type { DbClient } from "../../../db/repositories/base.repository.js";
import {
  BulkTransformService,
  BulkTransformCancelledError,
  BULK_TRANSFORM_STAGING_SCHEMA,
  stagingTableName,
} from "../../../services/bulk-transform.service.js";
import { wideTableReconcilerService } from "../../../services/wide-table-reconciler.service.js";
import { wideTableStatementCache } from "../../../services/wide-table-statement.cache.js";
import { executeWithPlatformScope } from "../../../utils/platform-sql-scope.util.js";
import { bulkTransformProcessor } from "../../../queues/processors/bulk-transform.processor.js";
import { DbService } from "../../../services/db.service.js";
import { JobEventsService } from "../../../services/job-events.service.js";
import { startCancelWatchdog } from "../../../queues/processors/compute-cancel-watchdog.util.js";
import {
  generateId,
  seedUserAndOrg,
  teardownOrg,
} from "../utils/application.util.js";

// #1417: a whole-source transform computes its windowed projection once over
// every filtered source row into a staging table, then pages through it.

const {
  connectorDefinitions,
  connectorInstances,
  connectorEntities,
  columnDefinitions,
  fieldMappings,
} = schema;

const now = Date.now();
const audit = {
  created: now,
  createdBy: "SYSTEM_TEST",
  updated: null,
  updatedBy: null,
  deleted: null,
  deletedBy: null,
};

/** ord, amount, region: seven ledger rows across two regions. */
const LEDGER: Array<[number, number, string]> = [
  [1, 10, "east"],
  [2, 20, "west"],
  [3, 30, "east"],
  [4, 40, "west"],
  [5, 50, "east"],
  [6, 60, "east"],
  [7, 70, "west"],
];

describe("whole-source transform staging (#1417)", () => {
  let connection: ReturnType<typeof postgres>;
  let db: ReturnType<typeof drizzle>;
  const jobIds: string[] = [];

  beforeAll(() => {
    connection = postgres(process.env.DATABASE_URL as string, { max: 1 });
    db = drizzle(connection, { schema });
  });
  afterEach(async () => {
    for (const id of jobIds.splice(0)) {
      await BulkTransformService.dropStaging(id);
    }
    await teardownOrg(db);
  });
  afterAll(async () => {
    await connection.end();
  });

  async function seed() {
    const { userId, organizationId } = await seedUserAndOrg(
      db,
      "auth0|bulk-whole-source"
    );
    const defId = generateId();
    await db.insert(connectorDefinitions).values({
      id: defId,
      slug: `slug-${defId}`,
      display: "Test Connector",
      category: "crm",
      authType: "oauth2",
      configSchema: null,
      capabilityFlags: { sync: true, read: true, write: true },
      isActive: true,
      version: "1.0.0",
      ...audit,
    } as never);
    const instId = generateId();
    await db.insert(connectorInstances).values({
      id: instId,
      connectorDefinitionId: defId,
      organizationId,
      name: "Test Instance",
      status: "active",
      config: null,
      credentials: null,
      lastSyncAt: null,
      lastErrorMessage: null,
      enabledCapabilityFlags: { read: true, write: true },
      ...audit,
    } as never);
    const entityId = generateId();
    await db.insert(connectorEntities).values({
      id: entityId,
      organizationId,
      connectorInstanceId: instId,
      key: `ledger_${generateId().replace(/-/g, "").slice(0, 8)}`,
      label: "Ledger",
      ...audit,
    } as never);
    for (const [key, type] of [
      ["ord", "number"],
      ["amount", "number"],
      ["region", "string"],
      ["running", "number"],
    ] as const) {
      const colId = generateId();
      await db.insert(columnDefinitions).values({
        id: colId,
        organizationId,
        key: `${key}_${generateId().replace(/-/g, "").slice(0, 8)}`,
        label: key,
        type,
        description: null,
        validationPattern: null,
        validationMessage: null,
        canonicalFormat: null,
        ...audit,
      } as never);
      await db.insert(fieldMappings).values({
        id: generateId(),
        organizationId,
        connectorEntityId: entityId,
        columnDefinitionId: colId,
        sourceField: key,
        isPrimaryKey: false,
        normalizedKey: key,
        required: false,
        defaultValue: null,
        format: null,
        enumValues: null,
        ...audit,
      } as never);
    }
    wideTableStatementCache.clear();
    await wideTableReconcilerService.reconcileEntity(
      entityId,
      db as unknown as DbClient
    );
    const stmt = await wideTableStatementCache.get(
      entityId,
      db as unknown as DbClient
    );
    const col = (k: string) =>
      stmt.columns.find((c) => c.normalizedKey === k)!.columnName;
    const c = {
      ord: col("ord"),
      amount: col("amount"),
      region: col("region"),
      running: col("running"),
    };
    await BulkTransformService.upsertSuccesses({
      targetConnectorEntityId: entityId,
      organizationId,
      jobId: generateId(),
      successes: LEDGER.map(([ord, amount, region]) => ({
        sourceKey: `r${ord}`,
        value: { [c.ord]: ord, [c.amount]: amount, [c.region]: region },
      })),
      userId,
      sourcePortalId: null,
    });
    return { userId, organizationId, entityId, table: `er__${entityId}`, ...c };
  }

  type Seeded = Awaited<ReturnType<typeof seed>>;

  const newJob = () => {
    const id = generateId();
    jobIds.push(id);
    return id;
  };

  async function stagingExists(jobId: string): Promise<boolean> {
    const rows = (await db.execute(
      sql.raw(
        `SELECT to_regclass('${BULK_TRANSFORM_STAGING_SCHEMA}.${stagingTableName(jobId)}') IS NOT NULL AS present`
      )
    )) as unknown as Array<{ present: boolean }>;
    return rows[0].present;
  }

  /** Every staged row, read three at a time, keyed by entity_record_id. */
  async function readAll(jobId: string) {
    const out = new Map<string, Record<string, unknown>>();
    let after: string | undefined;
    for (let i = 0; i < 10; i++) {
      const page = await BulkTransformService.readStagedPage({
        jobId,
        afterEntityRecordId: after,
        batchSize: 3,
      });
      if (page.rows.length === 0) break;
      for (const r of page.rows) out.set(String(r["__cursor"]), r);
      after = page.lastEntityRecordId;
    }
    return out;
  }

  /** The same projection as a plain query over the wide table. */
  async function direct(t: Seeded, projection: string, where = "TRUE") {
    const rows = (await executeWithPlatformScope(
      t.organizationId,
      `SELECT "entity_record_id"::text AS id, ${projection} FROM "${t.table}" ` +
        `WHERE "organization_id" = '${t.organizationId}' AND (${where})`
    )) as unknown as Array<Record<string, unknown>>;
    return new Map(rows.map((r) => [String(r.id), r]));
  }

  it("computes a running total over every row, not page by page", async () => {
    const t = await seed();
    const projection = `sum("${t.amount}") OVER (ORDER BY "${t.ord}") AS running`;
    const jobId = newJob();
    const { stagedRows } = await BulkTransformService.computeStaging({
      jobId,
      sourceConnectorEntityId: t.entityId,
      organizationId: t.organizationId,
      expression: projection,
      dedupeByKey: false,
    });
    expect(stagedRows).toBe(7);
    const staged = await readAll(jobId);
    const expected = await direct(t, projection);
    expect(staged.size).toBe(7);
    for (const [id, row] of expected) {
      expect(String(staged.get(id)!.running)).toBe(String(row.running));
    }
    // The last row's total covers every row, past the first page of three.
    expect(
      [...staged.values()]
        .map((r) => Number(r.running))
        .sort((a, b) => b - a)[0]
    ).toBe(280);
  });

  // A deleted record keeps its wide-table row, with `deleted` set. Read as
  // source, its values fed every other record's window.
  it("leaves deleted records out of the count and the window", async () => {
    const t = await seed();
    await db.execute(
      sql.raw(`UPDATE "${t.table}" SET "deleted" = 1 WHERE "${t.ord}" = 7`)
    );
    expect(
      await BulkTransformService.countSourceRows(t.entityId, t.organizationId)
    ).toBe(6);
    const jobId = newJob();
    const { stagedRows } = await BulkTransformService.computeStaging({
      jobId,
      sourceConnectorEntityId: t.entityId,
      organizationId: t.organizationId,
      expression: `sum("${t.amount}") OVER () AS total`,
      dedupeByKey: false,
    });
    expect(stagedRows).toBe(6);
    const staged = await readAll(jobId);
    expect(new Set([...staged.values()].map((r) => Number(r.total)))).toEqual(
      new Set([210])
    );
  });

  // Tied ORDER BY values under a ROWS frame gave each tied record a value in
  // scan order. The server breaks the tie on entity_record_id.
  it("breaks ties in a ROWS frame on entity_record_id", async () => {
    const t = await seed();
    const frame = "ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW";
    const jobId = newJob();
    await BulkTransformService.computeStaging({
      jobId,
      sourceConnectorEntityId: t.entityId,
      organizationId: t.organizationId,
      expression: `sum("${t.amount}") OVER (ORDER BY "${t.region}" ${frame}) AS running`,
      dedupeByKey: false,
    });
    const staged = await readAll(jobId);
    const expected = await direct(
      t,
      `sum("${t.amount}") OVER (ORDER BY "${t.region}", "entity_record_id" ${frame}) AS running`
    );
    expect(staged.size).toBe(7);
    for (const [id, row] of expected) {
      expect(String(staged.get(id)!.running)).toBe(String(row.running));
    }
  });

  // The rank family ignores the frame: tied records share a rank, so the
  // tiebreak must not reach it even over a ROWS frame.
  it("keeps tied ranks shared over a ROWS frame", async () => {
    const t = await seed();
    const projection =
      `rank() OVER (ORDER BY "${t.region}" ` +
      `ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW) AS k`;
    const jobId = newJob();
    await BulkTransformService.computeStaging({
      jobId,
      sourceConnectorEntityId: t.entityId,
      organizationId: t.organizationId,
      expression: projection,
      dedupeByKey: false,
    });
    const staged = await readAll(jobId);
    expect(
      [...staged.values()].map((r) => Number(r.k)).sort((a, b) => a - b)
    ).toEqual([1, 1, 1, 1, 5, 5, 5]);
  });

  it("computes a platform median per group", async () => {
    const t = await seed();
    const projection = `median("${t.amount}") OVER (PARTITION BY "${t.region}") AS m`;
    const jobId = newJob();
    await BulkTransformService.computeStaging({
      jobId,
      sourceConnectorEntityId: t.entityId,
      organizationId: t.organizationId,
      expression: projection,
      dedupeByKey: false,
    });
    const staged = await readAll(jobId);
    const byRegion = new Map(
      [...staged.values()].map((r) => [
        (r["__source_row"] as Record<string, unknown>)[t.region],
        Number(r.m),
      ])
    );
    expect(byRegion.get("east")).toBe(40);
    expect(byRegion.get("west")).toBe(40);
  });

  it("windows over the filtered source only", async () => {
    const t = await seed();
    const jobId = newJob();
    const { stagedRows } = await BulkTransformService.computeStaging({
      jobId,
      sourceConnectorEntityId: t.entityId,
      organizationId: t.organizationId,
      expression: `sum("${t.amount}") OVER () AS total`,
      dedupeByKey: false,
      whereSqlFragment: `"${t.region}" = 'east'`,
    });
    expect(stagedRows).toBe(4);
    const staged = await readAll(jobId);
    expect([...staged.values()].map((r) => Number(r.total))).toEqual([
      150, 150, 150, 150,
    ]);
  });

  it("dedupes by key after the window has seen every row", async () => {
    const t = await seed();
    const jobId = newJob();
    const { stagedRows } = await BulkTransformService.computeStaging({
      jobId,
      sourceConnectorEntityId: t.entityId,
      organizationId: t.organizationId,
      expression: "count(*) OVER () AS n",
      keyField: t.region,
      dedupeByKey: true,
    });
    expect(stagedRows).toBe(2);
    const staged = [...(await readAll(jobId)).values()];
    expect(staged.map((r) => Number(r.n))).toEqual([7, 7]);
    // Each key keeps its greatest entity_record_id, as runBatch does.
    const ids = (await db.execute(
      sql.raw(
        `SELECT "${t.region}" AS k, max("entity_record_id"::text) AS id FROM "${t.table}" GROUP BY 1`
      )
    )) as unknown as Array<{ k: string; id: string }>;
    expect(
      new Set(staged.map((r) => `${r["__src_key"]}:${r["__cursor"]}`))
    ).toEqual(new Set(ids.map((r) => `${r.k}:${r.id}`)));
  });

  it("#1443: keeps every blank-key record apart when deduping by key", async () => {
    const t = await seed();
    // Ords 1-4 lose their key (two NULL, a tab and spaces, a no-break space:
    // blank to the processor's `\s`, not to `btrim`); 5-7 keep
    // east, east, west, so the two easts still collapse to one.
    const ids = (await db.execute(
      sql.raw(
        `SELECT "entity_record_id"::text AS id FROM "${t.table}" ORDER BY "${t.ord}" LIMIT 4`
      )
    )) as unknown as Array<{ id: string }>;
    const blanks = ["NULL", "NULL", "chr(9) || '  '", "chr(160)"];
    for (const [i, v] of blanks.entries()) {
      await db.execute(
        sql.raw(
          `UPDATE "${t.table}" SET "${t.region}" = ${v} WHERE "entity_record_id" = '${ids[i]!.id}'`
        )
      );
    }
    const blankIds = new Set(ids.map((r) => r.id));
    const expectKept = (rows: Array<Record<string, unknown>>) => {
      expect(rows).toHaveLength(6);
      // Each blank-key record survives on its own, its key never "null".
      expect(
        new Set(
          rows
            .filter((r) => blankIds.has(String(r["__cursor"])))
            .map((r) => String(r["__cursor"]))
        )
      ).toEqual(blankIds);
      expect(rows.map((r) => r["__src_key"])).not.toContain("null");
      expect(
        rows.filter((r) => r["__src_key"] === "east").map((r) => r["__cursor"])
      ).toHaveLength(1);
    };

    const jobId = newJob();
    const { stagedRows } = await BulkTransformService.computeStaging({
      jobId,
      sourceConnectorEntityId: t.entityId,
      organizationId: t.organizationId,
      expression: "count(*) OVER () AS n",
      keyField: t.region,
      dedupeByKey: true,
    });
    expect(stagedRows).toBe(6);
    expectKept([...(await readAll(jobId)).values()]);

    const { rows } = await BulkTransformService.runBatch({
      sourceConnectorEntityId: t.entityId,
      targetConnectorEntityId: t.entityId,
      organizationId: t.organizationId,
      expression: `"${t.amount}" AS doubled`,
      keyField: t.region,
      dedupeByKey: true,
      batchSize: 100,
      jobId: newJob(),
      userId: t.userId,
    });
    expectKept(rows);
  });

  it("drops the table, and a missing one is a no-op", async () => {
    const t = await seed();
    const jobId = newJob();
    await BulkTransformService.computeStaging({
      jobId,
      sourceConnectorEntityId: t.entityId,
      organizationId: t.organizationId,
      expression: "rank() OVER (ORDER BY entity_record_id) AS r",
      dedupeByKey: false,
    });
    expect(await stagingExists(jobId)).toBe(true);
    await BulkTransformService.dropStaging(jobId);
    expect(await stagingExists(jobId)).toBe(false);
    await expect(
      BulkTransformService.dropStaging(jobId)
    ).resolves.toBeUndefined();
  });

  it("leaves no table when the compute fails", async () => {
    const t = await seed();
    const jobId = newJob();
    await expect(
      BulkTransformService.computeStaging({
        jobId,
        sourceConnectorEntityId: t.entityId,
        organizationId: t.organizationId,
        expression: `sum("${t.amount}") OVER () / ("${t.amount}" - "${t.amount}") AS x`,
        dedupeByKey: false,
      })
    ).rejects.toThrow(/division by zero/);
    expect(await stagingExists(jobId)).toBe(false);
  });

  describe("with the source held by another transaction", () => {
    let locker: ReturnType<typeof postgres>;
    beforeAll(() => {
      locker = postgres(process.env.DATABASE_URL as string, { max: 1 });
    });
    afterAll(async () => {
      await locker.end();
    });

    /** Hold an exclusive lock on `table` until `release` resolves. */
    function hold(table: string) {
      let release!: () => void;
      const released = new Promise<void>((r) => (release = r));
      let locked!: () => void;
      const ready = new Promise<void>((r) => (locked = r));
      const done = locker.begin(async (tx) => {
        await tx.unsafe(`LOCK TABLE "${table}" IN ACCESS EXCLUSIVE MODE`);
        locked();
        await released;
      });
      return { ready, release: async () => (release(), await done) };
    }

    it("stops at its time limit and writes nothing", async () => {
      const t = await seed();
      const jobId = newJob();
      const lock = hold(t.table);
      await lock.ready;
      try {
        const err = await BulkTransformService.computeStaging({
          jobId,
          sourceConnectorEntityId: t.entityId,
          organizationId: t.organizationId,
          expression: "count(*) OVER () AS n",
          dedupeByKey: false,
          timeoutMs: 500,
        }).catch((e: unknown) => e);
        expect(err).toBeInstanceOf(UnrecoverableError);
        expect((err as Error).message).toMatch(
          /1-second limit, so nothing was written/
        );
      } finally {
        await lock.release();
      }
      expect(await stagingExists(jobId)).toBe(false);
    });

    it("stops when its backend is cancelled", async () => {
      const t = await seed();
      const jobId = newJob();
      const lock = hold(t.table);
      await lock.ready;
      let cancelled = false;
      try {
        const run = BulkTransformService.computeStaging({
          jobId,
          sourceConnectorEntityId: t.entityId,
          organizationId: t.organizationId,
          expression: "count(*) OVER () AS n",
          dedupeByKey: false,
          wasCancelled: () => cancelled,
          onBackendPid: (pid) => {
            if (pid === null) return;
            setTimeout(() => {
              cancelled = true;
              // A drizzle query runs only when awaited or then'd.
              db.execute(sql.raw(`SELECT pg_cancel_backend(${pid})`)).then(
                () => undefined,
                () => undefined
              );
            }, 300);
          },
        });
        await expect(run).rejects.toBeInstanceOf(BulkTransformCancelledError);
      } finally {
        await lock.release();
      }
      expect(await stagingExists(jobId)).toBe(false);
    });

    // An operator, a failover or an idle timeout can kill the compute's
    // backend. The connection is gone, so nothing may be written to it again
    // or handed back to the pool: either crashed the process with an uncaught
    // TypeError from the client's deferred write.
    it("survives its backend being terminated", async () => {
      const t = await seed();
      const jobId = newJob();
      const lock = hold(t.table);
      await lock.ready;
      const uncaught: unknown[] = [];
      const onUncaught = (err: unknown) => uncaught.push(err);
      process.on("uncaughtException", onUncaught);
      try {
        const run = BulkTransformService.computeStaging({
          jobId,
          sourceConnectorEntityId: t.entityId,
          organizationId: t.organizationId,
          expression: "count(*) OVER () AS n",
          dedupeByKey: false,
          wasCancelled: () => false,
          onBackendPid: (pid) => {
            if (pid === null) return;
            setTimeout(() => {
              db.execute(sql.raw(`SELECT pg_terminate_backend(${pid})`)).then(
                () => undefined,
                () => undefined
              );
            }, 300);
          },
        });
        const err = await run.catch((e: unknown) => e);
        expect(err).toBeInstanceOf(Error);
        expect(err).not.toBeInstanceOf(BulkTransformCancelledError);
        expect(err).not.toBeInstanceOf(UnrecoverableError);
      } finally {
        await lock.release();
      }
      // More concurrent queries than the pool has connections, so every pool
      // connection is used: one left holding the terminated session's error
      // would fail its next query.
      await expect(
        Promise.all(
          Array.from({ length: 30 }, () =>
            db.execute(sql`SELECT pg_sleep(0.2), 1 AS one`)
          )
        )
      ).resolves.toHaveLength(30);
      await new Promise((r) => setImmediate(r));
      process.off("uncaughtException", onUncaught);
      expect(uncaught).toEqual([]);
      expect(await stagingExists(jobId)).toBe(false);
    });
  });

  it("is out of the SQL reader role's reach", async () => {
    const t = await seed();
    const jobId = newJob();
    await BulkTransformService.computeStaging({
      jobId,
      sourceConnectorEntityId: t.entityId,
      organizationId: t.organizationId,
      expression: "count(*) OVER () AS n",
      dedupeByKey: false,
    });
    const err = await db
      .transaction(async (tx) => {
        await tx.execute(sql.raw("SET LOCAL ROLE portalai_sql_reader"));
        await tx.execute(
          sql.raw(
            `SELECT * FROM ${BULK_TRANSFORM_STAGING_SCHEMA}.${stagingTableName(jobId)}`
          )
        );
      })
      .catch((e: unknown) => e);
    // drizzle reports the statement; Postgres's refusal is the cause.
    expect(((err as Error).cause as Error).message).toMatch(
      /permission denied for schema bulk_transform_staging/
    );
  });

  // ── Through the job processor (slice 3) ──────────────────────────────

  /** A whole-source job onto the ledger itself, three records a page. */
  const runJob = (t: Seeded, value: string, column: string, alias: string) => {
    const jobId = newJob();
    const run = bulkTransformProcessor({
      data: {
        jobId,
        type: "bulk_transform",
        sourceConnectorEntityId: t.entityId,
        targetConnectorEntityIds: [t.entityId],
        expression: {
          kind: "sql",
          value,
          writes: [
            {
              targetConnectorEntityId: t.entityId,
              column,
              valueFrom: { kind: "sql_alias", alias },
            },
          ],
        },
        batchSize: 3,
        organizationId: t.organizationId,
        userId: t.userId,
      },
      getState: async () => "active",
    } as never);
    return { jobId, run };
  };

  /** The ledger's wide rows, by ord. */
  const ledger = async (t: Seeded) =>
    (await db.execute(
      sql.raw(
        `SELECT "${t.ord}" AS ord, "${t.amount}" AS amount, "${t.running}" AS running ` +
          `FROM "${t.table}" ORDER BY "${t.ord}"`
      )
    )) as unknown as Array<{ ord: number; amount: number; running: number }>;

  const recordCount = async (t: Seeded) =>
    (
      (await db.execute(
        sql.raw(
          `SELECT count(*)::int AS n FROM entity_records WHERE connector_entity_id = '${t.entityId}' AND deleted IS NULL`
        )
      )) as unknown as Array<{ n: number }>
    )[0].n;

  it("fills a running total onto its own records across pages, adding none", async () => {
    const t = await seed();
    const { jobId, run } = runJob(
      t,
      `sum("${t.amount}") OVER (ORDER BY "${t.ord}") AS "${t.running}"`,
      t.running,
      t.running
    );
    const result = await run;
    expect(result).toMatchObject({ recordsProcessed: 7, recordsFailed: 0 });
    expect(typeof result.computeMs).toBe("number");
    expect((await ledger(t)).map((r) => Number(r.running))).toEqual([
      10, 30, 60, 100, 150, 210, 280,
    ]);
    expect(await recordCount(t)).toBe(7);
    expect(await stagingExists(jobId)).toBe(false);
  });

  it("computes from the source as the job found it, even when it writes that column", async () => {
    const t = await seed();
    const { run } = runJob(
      t,
      `sum("${t.amount}") OVER (ORDER BY "${t.ord}") AS "${t.amount}"`,
      t.amount,
      t.amount
    );
    await run;
    // Each total is over the original amounts: a later page never reads an
    // earlier page's written totals.
    expect((await ledger(t)).map((r) => Number(r.amount))).toEqual([
      10, 30, 60, 100, 150, 210, 280,
    ]);
  });

  it("stops a cancelled compute, writes nothing, and drops its table", async () => {
    const t = await seed();
    const locker = postgres(process.env.DATABASE_URL as string, { max: 1 });
    let release!: () => void;
    const released = new Promise<void>((r) => (release = r));
    let held: Promise<unknown> = Promise.resolve();
    // Lock the source once the job has counted it and says it's computing,
    // so the compute statement blocks until the watchdog cancels it.
    const progress = jest
      .spyOn(JobEventsService, "updateProgress")
      .mockImplementation(async (_id, update) => {
        if (update.phase !== "computing") return;
        let locked!: () => void;
        const ready = new Promise<void>((r) => (locked = r));
        held = locker.begin(async (tx) => {
          await tx.unsafe(`LOCK TABLE "${t.table}" IN ACCESS EXCLUSIVE MODE`);
          locked();
          await released;
        });
        await ready;
      });
    // The job row reads `cancelled` as soon as the watchdog looks.
    const findById = jest
      .spyOn(DbService.repository.jobs, "findById")
      .mockResolvedValue({ status: "cancelled" } as never);
    try {
      const startedAt = Date.now();
      const { jobId, run } = runJob(
        t,
        `sum("${t.amount}") OVER (ORDER BY "${t.ord}") AS "${t.running}"`,
        t.running,
        t.running
      );
      const result = await run;
      expect(Date.now() - startedAt).toBeLessThan(5_000);
      expect(result).toMatchObject({
        recordsProcessed: 0,
        recordsSucceeded: 0,
      });
      release();
      await held;
      expect((await ledger(t)).every((r) => r.running === null)).toBe(true);
      expect(await stagingExists(jobId)).toBe(false);
    } finally {
      findById.mockRestore();
      progress.mockRestore();
      release();
      await held;
      await locker.end();
    }
  });

  it("stops writing at the next page when the job is cancelled after its compute", async () => {
    const t = await seed();
    // The checks before the compute and before the first page read the row
    // active, every later one cancelled.
    const findById = jest
      .spyOn(DbService.repository.jobs, "findById")
      .mockResolvedValueOnce({ status: "active" } as never)
      .mockResolvedValueOnce({ status: "active" } as never)
      .mockResolvedValue({ status: "cancelled" } as never);
    try {
      const { jobId, run } = runJob(
        t,
        `sum("${t.amount}") OVER (ORDER BY "${t.ord}") AS "${t.running}"`,
        t.running,
        t.running
      );
      const result = await run;
      expect(result.recordsProcessed).toBe(3);
      const written = (await ledger(t)).filter((r) => r.running !== null);
      expect(written).toHaveLength(3);
      expect(await stagingExists(jobId)).toBe(false);
    } finally {
      findById.mockRestore();
    }
  });

  it("never starts the compute when the job is cancelled before it", async () => {
    const t = await seed();
    const findById = jest
      .spyOn(DbService.repository.jobs, "findById")
      .mockResolvedValue({ status: "cancelled" } as never);
    const compute = jest.spyOn(BulkTransformService, "computeStaging");
    try {
      const { jobId, run } = runJob(
        t,
        `sum("${t.amount}") OVER (ORDER BY "${t.ord}") AS "${t.running}"`,
        t.running,
        t.running
      );
      const result = await run;
      expect(result.recordsProcessed).toBe(0);
      expect(compute).not.toHaveBeenCalled();
      const written = (await ledger(t)).filter((r) => r.running !== null);
      expect(written).toHaveLength(0);
      expect(await stagingExists(jobId)).toBe(false);
    } finally {
      compute.mockRestore();
      findById.mockRestore();
    }
  });

  it("never signals a backend that isn't running the job's compute", async () => {
    // A pooled connection the compute gave back runs other work, untagged:
    // a cancel landing late must not reach it.
    const other = postgres(process.env.DATABASE_URL as string, { max: 1 });
    const findById = jest
      .spyOn(DbService.repository.jobs, "findById")
      .mockResolvedValue({ status: "cancelled" } as never);
    const watchdog = startCancelWatchdog(generateId(), 50);
    try {
      const [{ pid }] = await other<Array<{ pid: number }>>`
        SELECT pg_backend_pid() AS pid`;
      watchdog.setPid(pid);
      await expect(other`SELECT pg_sleep(0.6)`).resolves.toBeDefined();
      // `fired` is set while a check's signal query runs and reset when it
      // signals nothing, so a single read can land mid-query (#1463). Stop
      // the ticks and let the last check settle; a real signal keeps it set.
      watchdog.stop();
      const deadline = Date.now() + 2000;
      while (watchdog.fired() && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      expect(watchdog.fired()).toBe(false);
    } finally {
      watchdog.stop();
      findById.mockRestore();
      await other.end();
    }
  });

  describe("a cancel kept by the job's final write", () => {
    const jobRow = async (t: Seeded, status: string) => {
      const id = generateId();
      await db.insert(schema.jobs).values({
        id,
        organizationId: t.organizationId,
        type: "bulk_transform",
        status,
        progress: 0,
        metadata: {},
        attempts: 0,
        maxAttempts: 3,
        lockScopes: [],
        created: Date.now(),
        createdBy: t.userId,
        updated: null,
        updatedBy: null,
        deleted: null,
        deletedBy: null,
      } as never);
      return id;
    };
    const statusOf = async (id: string) =>
      (await db.select().from(schema.jobs).where(eq(schema.jobs.id, id)))[0];
    const result = { recordsProcessed: 3, recordsFailed: 0, durationMs: 1 };

    it("keeps cancelled and stores the result", async () => {
      const t = await seed();
      const id = await jobRow(t, "cancelled");
      await expect(
        JobEventsService.transitionUnlessCancelled(id, "completed", { result })
      ).resolves.toBe(false);
      const row = await statusOf(id);
      expect(row.status).toBe("cancelled");
      expect(row.result).toEqual(result);
    });

    it("lets a finished job replace the reaper's failed", async () => {
      const t = await seed();
      const id = await jobRow(t, "failed");
      await expect(
        JobEventsService.transitionUnlessCancelled(id, "completed", { result })
      ).resolves.toBe(true);
      expect((await statusOf(id)).status).toBe("completed");
    });
  });
});
