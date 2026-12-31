/**
 * Integration tests for WideTableRepository (Phase 2 slice 1).
 *
 * Each test reconciles a connector entity (the only DDL path) so the
 * `er__<id>` table is created with the expected columns, then exercises
 * the new write surface (`upsertMany`, `deleteByEntityRecordIds`,
 * `selectByEntityRecordIds`, and the watermark reap) and asserts on what
 * landed on disk.
 *
 * `entity_records` rows are inserted by hand because the wide-table FK
 * (`entity_record_id REFERENCES entity_records(id) ON DELETE CASCADE`)
 * requires the parent row to exist before the upsert.
 */

import {
  describe,
  it,
  expect,
  beforeEach,
  afterEach,
  jest,
} from "@jest/globals";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { sql } from "drizzle-orm";

import { WideTableReconcilerService } from "../../../../services/wide-table-reconciler.service.js";
import { WideTableStatementCache } from "../../../../services/wide-table-statement.cache.js";
import {
  REAP_CLEAR_UP_WINDOW_MS,
  WideTableRepository,
  untilPurgedClearUpWindowMs,
} from "../../../../db/repositories/wide-table.repository.js";
import { EntityRecordsRepository } from "../../../../db/repositories/entity-records.repository.js";
import { EntityRecordCountCache } from "../../../../services/entity-record-count.cache.js";
import type { DbClient } from "../../../../db/repositories/base.repository.js";
import { withEntityLock } from "../../../../db/advisory-lock.util.js";
import * as schema from "../../../../db/schema/index.js";
import {
  generateId,
  teardownOrg,
  createUser,
  createOrganization,
} from "../../utils/application.util.js";
import { asIfReleasedAt } from "../../utils/release-mark.util.js";
import { environment } from "../../../../environment.js";

describe("WideTableRepository integration tests", () => {
  let connection!: ReturnType<typeof postgres>;
  let db!: DbClient;
  let reconciler: WideTableReconcilerService;
  let statementCache: WideTableStatementCache;
  let repo: WideTableRepository;
  let orgId: string;
  let entityId: string;
  let fmAmountId: string;
  let fmStageId: string;

  beforeEach(async () => {
    if (!process.env.DATABASE_URL) {
      throw new Error("DATABASE_URL not set - setup.ts should have set this");
    }

    connection = postgres(process.env.DATABASE_URL, { max: 4 });
    db = drizzle(connection, { schema });
    statementCache = new WideTableStatementCache();
    reconciler = new WideTableReconcilerService(
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      statementCache
    );
    repo = new WideTableRepository(statementCache);

    await teardownOrg(db as ReturnType<typeof drizzle>);

    const dbTyped = db as ReturnType<typeof drizzle>;
    const now = Date.now();

    const user = createUser(`auth0|${generateId()}`);
    await dbTyped.insert(schema.users).values(user as never);
    const org = createOrganization(user.id);
    await dbTyped.insert(schema.organizations).values(org as never);
    orgId = org.id;

    const connDefId = generateId();
    await dbTyped.insert(schema.connectorDefinitions).values({
      id: connDefId,
      slug: `test-conn-${generateId().slice(0, 8)}`,
      display: "Test Connector",
      category: "crm",
      authType: "oauth2",
      configSchema: {},
      capabilityFlags: { sync: true },
      isActive: true,
      version: "1.0.0",
      created: now,
      createdBy: "test-system",
      updated: null,
      updatedBy: null,
      deleted: null,
      deletedBy: null,
    } as never);

    const connectorInstanceId = generateId();
    await dbTyped.insert(schema.connectorInstances).values({
      id: connectorInstanceId,
      connectorDefinitionId: connDefId,
      organizationId: orgId,
      name: "Test Instance",
      status: "active",
      config: {},
      credentials: null,
      lastSyncAt: null,
      lastErrorMessage: null,
      enabledCapabilityFlags: null,
      created: now,
      createdBy: "test-system",
      updated: null,
      updatedBy: null,
      deleted: null,
      deletedBy: null,
    } as never);

    entityId = generateId();
    await dbTyped.insert(schema.connectorEntities).values({
      id: entityId,
      organizationId: orgId,
      connectorInstanceId,
      key: "deals",
      label: "Deals",
      created: now,
      createdBy: "test-system",
      updated: null,
      updatedBy: null,
      deleted: null,
      deletedBy: null,
    } as never);

    // Two column-definitions: numeric and string.
    const cdAmount = generateId();
    const cdStage = generateId();
    await dbTyped.insert(schema.columnDefinitions).values([
      {
        id: cdAmount,
        organizationId: orgId,
        key: "amount",
        label: "Amount",
        type: "number",
        description: null,
        validationPattern: null,
        validationMessage: null,
        canonicalFormat: null,
        system: false,
        created: now,
        createdBy: "test-system",
        updated: null,
        updatedBy: null,
        deleted: null,
        deletedBy: null,
      },
      {
        id: cdStage,
        organizationId: orgId,
        key: "stage",
        label: "Stage",
        type: "string",
        description: null,
        validationPattern: null,
        validationMessage: null,
        canonicalFormat: null,
        system: false,
        created: now,
        createdBy: "test-system",
        updated: null,
        updatedBy: null,
        deleted: null,
        deletedBy: null,
      },
    ] as never);

    fmAmountId = generateId();
    fmStageId = generateId();
    await dbTyped.insert(schema.fieldMappings).values([
      {
        id: fmAmountId,
        organizationId: orgId,
        connectorEntityId: entityId,
        columnDefinitionId: cdAmount,
        sourceField: "Amount",
        isPrimaryKey: false,
        normalizedKey: "amount",
        required: false,
        defaultValue: null,
        format: null,
        enumValues: null,
        refNormalizedKey: null,
        refEntityKey: null,
        created: now,
        createdBy: "test-system",
        updated: null,
        updatedBy: null,
        deleted: null,
        deletedBy: null,
      },
      {
        id: fmStageId,
        organizationId: orgId,
        connectorEntityId: entityId,
        columnDefinitionId: cdStage,
        sourceField: "Stage",
        isPrimaryKey: false,
        normalizedKey: "stage",
        required: false,
        defaultValue: null,
        format: null,
        enumValues: null,
        refNormalizedKey: null,
        refEntityKey: null,
        created: now + 1,
        createdBy: "test-system",
        updated: null,
        updatedBy: null,
        deleted: null,
        deletedBy: null,
      },
    ] as never);

    // Reconciler creates the wide table with metadata + c_amount + c_stage.
    await reconciler.reconcileEntity(entityId, db);
  });

  afterEach(async () => {
    try {
      await reconciler.dropTable(entityId, db);
    } catch {
      /* ignore */
    }
    statementCache.clear();
    await connection.end();
  });

  async function insertEntityRecord(
    id: string,
    sourceId: string,
    extra: Partial<Record<string, unknown>> = {}
  ): Promise<void> {
    const dbTyped = db as ReturnType<typeof drizzle>;
    const now = Date.now();
    await dbTyped.insert(schema.entityRecords).values({
      id,
      organizationId: orgId,
      connectorEntityId: entityId,
      sourceId,
      isValid: true,
      validationErrors: null,
      normalizedData: {},
      syncedAt: now,
      data: {},
      checksum: `checksum-${sourceId}`,
      origin: "sync",
      created: now,
      createdBy: "test-system",
      updated: null,
      updatedBy: null,
      deleted: null,
      deletedBy: null,
      ...extra,
    } as never);
  }

  // ── Case 1 — upsertMany writes one row per record ────────────────

  it("upsertMany writes one row per record with metadata + every live column", async () => {
    const r1 = generateId();
    const r2 = generateId();
    const r3 = generateId();
    await insertEntityRecord(r1, "src-1");
    await insertEntityRecord(r2, "src-2");
    await insertEntityRecord(r3, "src-3");

    const now = Date.now();
    await repo.upsertMany(entityId, [
      {
        entity_record_id: r1,
        organization_id: orgId,
        synced_at: now,
        is_valid: true,
        source_id: "src-1",
        c_amount: 100,
        c_stage: "open",
      },
      {
        entity_record_id: r2,
        organization_id: orgId,
        synced_at: now,
        is_valid: true,
        source_id: "src-2",
        c_amount: 250,
        c_stage: "won",
      },
      {
        entity_record_id: r3,
        organization_id: orgId,
        synced_at: now,
        is_valid: true,
        source_id: "src-3",
        c_amount: 75.5,
        c_stage: "lost",
      },
    ]);

    const rows = (await repo.selectAll(entityId, db)) as Array<
      Record<string, unknown>
    >;
    expect(rows).toHaveLength(3);
    const byId = new Map(rows.map((r) => [r.entity_record_id as string, r]));
    expect(byId.get(r1)!.c_amount).toBe("100");
    expect(byId.get(r1)!.source_id).toBe("src-1");
    expect(byId.get(r2)!.c_stage).toBe("won");
    expect(byId.get(r3)!.is_valid).toBe(true);
  });

  // ── Case 2 — upsertMany is idempotent ────────────────────────────

  it("upsertMany is idempotent (second call updates in place)", async () => {
    const r1 = generateId();
    await insertEntityRecord(r1, "src-1");
    const now = Date.now();

    await repo.upsertMany(entityId, [
      {
        entity_record_id: r1,
        organization_id: orgId,
        synced_at: now,
        is_valid: true,
        source_id: "src-1",
        c_amount: 100,
        c_stage: "open",
      },
    ]);
    await repo.upsertMany(entityId, [
      {
        entity_record_id: r1,
        organization_id: orgId,
        synced_at: now + 1000,
        is_valid: true,
        source_id: "src-1",
        c_amount: 200,
        c_stage: "won",
      },
    ]);

    const rows = (await repo.selectAll(entityId, db)) as Array<
      Record<string, unknown>
    >;
    expect(rows).toHaveLength(1);
    expect(rows[0]!.c_amount).toBe("200");
    expect(rows[0]!.c_stage).toBe("won");
  });

  // ── Case 3 — upsertMany honours retired columns ──────────────────

  it("upsertMany drops unknown / retired columns from the row payload", async () => {
    const r1 = generateId();
    await insertEntityRecord(r1, "src-1");
    const now = Date.now();

    // c_unknown is not in the cache — should be silently dropped, not error.
    await repo.upsertMany(entityId, [
      {
        entity_record_id: r1,
        organization_id: orgId,
        synced_at: now,
        is_valid: true,
        source_id: "src-1",
        c_amount: 100,
        c_unknown: "should be dropped",
      },
    ]);

    const rows = (await repo.selectAll(entityId, db)) as Array<
      Record<string, unknown>
    >;
    expect(rows).toHaveLength(1);
    expect(rows[0]!.c_amount).toBe("100");
    expect("c_unknown" in rows[0]!).toBe(false);
  });

  // ── Case 4 — upsertMany overwrites all live data columns ─────────

  it("upsertMany overwrites every live data column on conflict", async () => {
    const r1 = generateId();
    await insertEntityRecord(r1, "src-1");
    const now = Date.now();

    await repo.upsertMany(entityId, [
      {
        entity_record_id: r1,
        organization_id: orgId,
        synced_at: now,
        is_valid: true,
        source_id: "src-1",
        c_amount: 100,
        c_stage: "open",
      },
    ]);

    // Second upsert omits c_stage — the bulk INSERT shape sets every live
    // column from EXCLUDED, so the omitted column becomes NULL on conflict.
    await repo.upsertMany(entityId, [
      {
        entity_record_id: r1,
        organization_id: orgId,
        synced_at: now,
        is_valid: true,
        source_id: "src-1",
        c_amount: 200,
      },
    ]);

    const rows = (await repo.selectAll(entityId, db)) as Array<
      Record<string, unknown>
    >;
    expect(rows).toHaveLength(1);
    expect(rows[0]!.c_amount).toBe("200");
    expect(rows[0]!.c_stage).toBeNull();
  });

  // ── Case 5 — upsertMany rejects rows missing metadata ────────────

  it("upsertMany throws when a row is missing the entity_record_id PK", async () => {
    await expect(
      repo.upsertMany(entityId, [
        {
          // entity_record_id intentionally omitted
          organization_id: orgId,
          synced_at: Date.now(),
          is_valid: true,
          source_id: "src-1",
          c_amount: 100,
        } as unknown as Record<string, unknown>,
      ])
    ).rejects.toThrow(/missing metadata column "entity_record_id"/);
  });

  // ── Date coercion regression ─────────────────────────────────────
  //
  // Surfaced via a Google Sheets connector sync: the Sheets API maps
  // date-formatted cells to JS `Date` instances, those flow into
  // `normalizedData`, and previously the typed-column write path
  // bound them directly. postgres-js's wire encoder ends up calling
  // `Buffer.byteLength(value)` on the raw Date and throws
  // `ERR_INVALID_ARG_TYPE: Received an instance of Date`. The fix
  // pre-coerces Date → ISO string in the default value-bind path.
  it("upsertMany accepts Date values for text columns (no Buffer.byteLength crash)", async () => {
    const r1 = generateId();
    await insertEntityRecord(r1, "src-date");
    const now = Date.now();
    const stageDate = new Date("2025-08-11T14:56:58.000Z");

    await expect(
      repo.upsertMany(entityId, [
        {
          entity_record_id: r1,
          organization_id: orgId,
          synced_at: now,
          is_valid: true,
          source_id: "src-date",
          // c_stage is a `text` column; the user's Google Sheet has
          // ISO datetime strings in this position that Sheets returns
          // as Date instances.
          c_stage: stageDate,
          c_amount: 100,
        },
      ])
      // #316: upsertMany now returns a geometry-audit result; no geometry
      // columns here, so it's the empty result (and, crucially, no throw).
    ).resolves.toEqual({ repaired: 0, rejected: [] });

    const rows = (await repo.selectAll(entityId, db)) as Array<
      Record<string, unknown>
    >;
    expect(rows).toHaveLength(1);
    expect(rows[0]!.c_stage).toBe(stageDate.toISOString());
  });

  /** Whether one wide row is on disk (selectAll reads every row). */
  async function hasWideRow(recordId: string): Promise<boolean> {
    const rows = (await db.execute(
      sql`SELECT 1 FROM ${sql.raw(`"er__${entityId}"`)} WHERE "entity_record_id" = ${recordId}`
    )) as unknown as unknown[];
    return rows.length > 0;
  }

  /** Whether the record's `entity_records` row is still on disk. */
  async function hasRecord(recordId: string): Promise<boolean> {
    const rows = (await db.execute(
      sql`SELECT 1 FROM "entity_records" WHERE "id" = ${recordId}`
    )) as unknown as unknown[];
    return rows.length > 0;
  }

  async function seedTwoWideRows(
    r1: string,
    r2: string,
    r1Extra: Partial<Record<string, unknown>> = {}
  ) {
    // A deleted record gets no wide row (#1470), so the record is deleted
    // after its row is written: the state an older task could leave.
    const { deleted, ...extra } = r1Extra;
    await insertEntityRecord(r1, "src-1", extra);
    await insertEntityRecord(r2, "src-2");
    const now = Date.now();
    await repo.upsertMany(entityId, [
      {
        entity_record_id: r1,
        organization_id: orgId,
        synced_at: now,
        is_valid: true,
        source_id: "src-1",
      },
      {
        entity_record_id: r2,
        organization_id: orgId,
        synced_at: now,
        is_valid: true,
        source_id: "src-2",
      },
    ]);
    if (deleted !== undefined) {
      await db.execute(
        sql`UPDATE "entity_records" SET "deleted" = ${deleted as number} WHERE "id" = ${r1}`
      );
    }
  }

  // ── Case 6 — deleteByEntityRecordIds removes the wide row (#1470) ──

  it("deleteByEntityRecordIds removes the wide row and keeps the record", async () => {
    const r1 = generateId();
    const r2 = generateId();
    await seedTwoWideRows(r1, r2);

    await repo.deleteByEntityRecordIds(entityId, [r1]);

    // A soft-deleted record keeps its entity_records row for retention; only
    // the wide row (the projection views read) goes.
    expect(await hasWideRow(r1)).toBe(false);
    expect(await hasWideRow(r2)).toBe(true);
    expect(await hasRecord(r1)).toBe(true);
  });

  // ── Case 7 — deleteByEntityRecordIds handles missing ids ──

  it("deleteByEntityRecordIds is a no-op for missing ids", async () => {
    await expect(
      repo.deleteByEntityRecordIds(entityId, ["does-not-exist"])
    ).resolves.toBeUndefined();
  });

  // ── Case 6b — upsertMany re-inserts a resurrected record (#1470) ──

  it("upsertMany re-inserts the wide row when a deleted source_id comes back", async () => {
    const r1 = generateId();
    const r2 = generateId();
    await seedTwoWideRows(r1, r2);
    await repo.deleteByEntityRecordIds(entityId, [r1]);
    expect(await hasWideRow(r1)).toBe(false);

    // Resurrection: the same PK is re-upserted (findBySourceIds reuses it).
    await repo.upsertMany(entityId, [
      {
        entity_record_id: r1,
        organization_id: orgId,
        synced_at: Date.now(),
        is_valid: true,
        source_id: "src-1",
      },
    ]);

    expect(await hasWideRow(r1)).toBe(true);
  });

  // ── Case 6f — a new record under a deleted record's key writes (#1442) ──

  it("upsertMany writes a new record under a deleted record's key", async () => {
    const r1 = generateId();
    const r2 = generateId();
    // r1's record is deleted with its wide row left behind (a table from
    // before #1470); a new record r3 arrives under r1's key.
    await seedTwoWideRows(r1, r2, { deleted: Date.now() });
    const r3 = generateId();
    await insertEntityRecord(r3, "src-1");

    await repo.upsertMany(entityId, [
      {
        entity_record_id: r3,
        organization_id: orgId,
        synced_at: Date.now(),
        is_valid: true,
        source_id: "src-1",
      },
    ]);

    expect(await hasWideRow(r1)).toBe(false);
    expect(await hasWideRow(r3)).toBe(true);
  });

  // ── Case 6c — a watermark reap deletes records and wide rows together (#1470) ──

  /** The record's `deleted` stamp, or null while it's live. */
  async function deletedAt(recordId: string): Promise<unknown> {
    const rows = (await db.execute(
      sql`SELECT "deleted" FROM "entity_records" WHERE "id" = ${recordId}`
    )) as unknown as Array<{ deleted: unknown }>;
    return rows[0]?.deleted ?? null;
  }

  it("a reap deletes the records below the watermark and their wide rows", async () => {
    const r1 = generateId();
    const r2 = generateId();
    await seedTwoWideRows(r1, r2, { syncedAt: Date.now() - 60_000 });

    const out = await new EntityRecordsRepository().reapBeforeWatermark(
      entityId,
      Date.now() - 30_000,
      "test-system",
      db
    );

    expect(out).toEqual({ reaped: [r1], degraded: false });
    expect(await deletedAt(r1)).not.toBeNull();
    expect(await hasWideRow(r1)).toBe(false);
    expect(await deletedAt(r2)).toBeNull();
    expect(await hasWideRow(r2)).toBe(true);
  });

  it("a reap whose wide delete fails deletes nothing: the record stays live and its row stays", async () => {
    const r1 = generateId();
    const r2 = generateId();
    await seedTwoWideRows(r1, r2, { syncedAt: Date.now() - 60_000 });
    const table = `"er__${entityId}"`;
    const fn = `refuse_delete_${generateId().replace(/-/g, "")}`;
    await db.execute(
      sql.raw(
        `CREATE FUNCTION ${fn}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'refused'; END $$`
      )
    );
    await db.execute(
      sql.raw(
        `CREATE TRIGGER refuse_delete BEFORE DELETE ON ${table} FOR EACH ROW EXECUTE FUNCTION ${fn}()`
      )
    );

    let out: unknown;
    try {
      out = await new EntityRecordsRepository().reapBeforeWatermark(
        entityId,
        Date.now() - 30_000,
        "test-system",
        db
      );
    } finally {
      await db.execute(sql.raw(`DROP TRIGGER refuse_delete ON ${table}`));
      await db.execute(sql.raw(`DROP FUNCTION ${fn}()`));
    }

    expect(out).toEqual({ reaped: [], degraded: true });
    expect(await deletedAt(r1)).toBeNull();
    expect(await hasWideRow(r1)).toBe(true);
  });

  const HOUR = 60 * 60 * 1000;
  const DAY = 24 * HOUR;

  async function deleteRecord(recordId: string, at: number): Promise<void> {
    await db.execute(
      sql`UPDATE "entity_records" SET "deleted" = ${at} WHERE "id" = ${recordId}`
    );
  }

  /** The comment on the entity's table, if any. */
  async function tableComment(): Promise<string | null> {
    const [{ note }] = (await db.execute(
      sql`SELECT obj_description(to_regclass(${`"er__${entityId}"`}), 'pg_class') AS note`
    )) as unknown as Array<{ note: string | null }>;
    return note;
  }

  /** `inner` (`db` by default), counting the statements and transactions
   *  run through it. */
  function countingClient(inner: DbClient = db): {
    client: DbClient;
    statements: () => number;
    transactions: () => number;
  } {
    let statements = 0;
    let transactions = 0;
    const target = inner as unknown as Record<string | symbol, unknown>;
    const client = new Proxy(target, {
      get(t, prop) {
        if (prop === "execute") {
          return (...args: unknown[]) => {
            statements += 1;
            return (t.execute as (...a: unknown[]) => unknown).apply(t, args);
          };
        }
        if (prop === "transaction") {
          return (...args: unknown[]) => {
            transactions += 1;
            return (t.transaction as (...a: unknown[]) => unknown).apply(
              t,
              args
            );
          };
        }
        return t[prop];
      },
    }) as unknown as DbClient;
    return {
      client,
      statements: () => statements,
      transactions: () => transactions,
    };
  }

  /** Run `fn` with the record retention setting at `days`, restored after. */
  async function withRetentionDays(
    days: number,
    fn: () => Promise<void>
  ): Promise<void> {
    const saved = environment.ENTITY_RECORD_RETENTION_DAYS;
    environment.ENTITY_RECORD_RETENTION_DAYS = days;
    try {
      await fn();
    } finally {
      environment.ENTITY_RECORD_RETENTION_DAYS = saved;
    }
  }

  /** Runs `fn`, counting the statements and transactions of every clear-up
   *  it runs, and what each did. */
  async function countingClearUps(fn: () => Promise<void>): Promise<{
    statements: number;
    transactions: number;
    outcomes: string[];
  }> {
    const original = WideTableRepository.prototype.clearRowsOfDeletedRecords;
    let statements = 0;
    let transactions = 0;
    const outcomes: string[] = [];
    const spy = jest
      .spyOn(WideTableRepository.prototype, "clearRowsOfDeletedRecords")
      .mockImplementation(async function (
        this: WideTableRepository,
        id,
        client,
        opts
      ) {
        const counting = countingClient(client);
        try {
          const outcome = await original.call(this, id, counting.client, opts);
          outcomes.push(outcome);
          return outcome;
        } finally {
          statements += counting.statements();
          transactions += counting.transactions();
        }
      });
    try {
      await fn();
    } finally {
      spy.mockRestore();
    }
    return { statements, transactions, outcomes };
  }

  it("within a day of the release, ensureTable removes the row a previous release left for a record deleted since the release", async () => {
    const left = generateId();
    const live = generateId();
    await seedTwoWideRows(left, live);
    const appliedAt = Date.now() - 20 * HOUR;
    await asIfReleasedAt(db, appliedAt, async () => {
      await deleteRecord(left, appliedAt + 2 * HOUR);

      await reconciler.ensureTable(entityId, db);
    });

    expect(await hasWideRow(left)).toBe(false);
    expect(await hasRecord(left)).toBe(true);
    expect(await hasWideRow(live)).toBe(true);
  });

  it("within a day of the release, ensureTable removes the row of a record deleted in the hour before the release", async () => {
    const left = generateId();
    const live = generateId();
    await seedTwoWideRows(left, live);
    const appliedAt = Date.now() - 5 * HOUR;
    await asIfReleasedAt(db, appliedAt, async () => {
      await deleteRecord(left, appliedAt - 30 * 60 * 1000);

      await reconciler.ensureTable(entityId, db);
    });

    expect(await hasWideRow(left)).toBe(false);
    expect(await hasWideRow(live)).toBe(true);
  });

  it("ensureTable leaves rows of records deleted well before this release", async () => {
    const before = generateId();
    const live = generateId();
    await seedTwoWideRows(before, live);
    const appliedAt = Date.now() - 5 * HOUR;
    await asIfReleasedAt(db, appliedAt, async () => {
      await deleteRecord(before, appliedAt - DAY);

      await reconciler.ensureTable(entityId, db);
    });

    expect(await hasWideRow(before)).toBe(true);
  });

  it("more than a day after the release, ensureTable still removes the row a previous release left for a record deleted since the release", async () => {
    const left = generateId();
    const live = generateId();
    await seedTwoWideRows(left, live);
    const appliedAt = Date.now() - 25 * HOUR;
    await asIfReleasedAt(db, appliedAt, async () => {
      await deleteRecord(left, appliedAt + 2 * HOUR);

      await reconciler.ensureTable(entityId, db);
    });

    expect(await hasWideRow(left)).toBe(false);
    expect(await hasRecord(left)).toBe(true);
    expect(await hasWideRow(live)).toBe(true);
  });

  it("days after the release, ensureTable removes the row a previous release left for a record deleted days after the release", async () => {
    const left = generateId();
    const live = generateId();
    await seedTwoWideRows(left, live);
    const appliedAt = Date.now() - 10 * DAY;
    await asIfReleasedAt(db, appliedAt, async () => {
      await deleteRecord(left, Date.now() - 3 * DAY);

      await reconciler.ensureTable(entityId, db);
    });

    expect(await hasWideRow(left)).toBe(false);
    expect(await hasWideRow(live)).toBe(true);
  });

  it("within the retention period and a day after the release, ensureTable still removes the row a previous release left", async () => {
    const left = generateId();
    const live = generateId();
    await seedTwoWideRows(left, live);
    const appliedAt = Date.now() - 2 * DAY - 12 * HOUR;
    await withRetentionDays(2, () =>
      asIfReleasedAt(db, appliedAt, async () => {
        await deleteRecord(left, appliedAt + HOUR);

        await reconciler.ensureTable(entityId, db);
      })
    );

    expect(await hasWideRow(left)).toBe(false);
    expect(await hasRecord(left)).toBe(true);
    expect(await hasWideRow(live)).toBe(true);
  });

  it("past the retention period and a day after the release, ensureTable's clear-up only reads the release time: no lock and no delete", async () => {
    const left = generateId();
    const live = generateId();
    await seedTwoWideRows(left, live);
    const appliedAt = Date.now() - 3 * DAY - HOUR;
    let counted!: Awaited<ReturnType<typeof countingClearUps>>;
    await withRetentionDays(2, () =>
      asIfReleasedAt(db, appliedAt, async () => {
        await deleteRecord(left, appliedAt + HOUR);

        counted = await countingClearUps(() =>
          reconciler.ensureTable(entityId, db)
        );
      })
    );

    expect(counted).toEqual({
      statements: 1,
      transactions: 0,
      outcomes: ["closed"],
    });
    expect(await hasWideRow(left)).toBe(true);
    expect(await hasWideRow(live)).toBe(true);
  });

  it("a clear-up that skips a held lock leaves the row while another transaction holds the entity, and removes it after", async () => {
    const left = generateId();
    const live = generateId();
    await seedTwoWideRows(left, live);
    const appliedAt = Date.now() - HOUR;
    const other = postgres(process.env.DATABASE_URL!, { max: 1 });
    const outcomes: string[] = [];
    try {
      const otherDb = drizzle(other) as unknown as DbClient;
      await asIfReleasedAt(db, appliedAt, async () => {
        await deleteRecord(left, Date.now());
        await withEntityLock(otherDb, entityId, async () => {
          outcomes.push(
            await repo.clearRowsOfDeletedRecords(entityId, db, {
              windowMs: untilPurgedClearUpWindowMs(),
              lock: "skip",
            })
          );
          expect(await hasWideRow(left)).toBe(true);
        });
        outcomes.push(
          await repo.clearRowsOfDeletedRecords(entityId, db, {
            windowMs: untilPurgedClearUpWindowMs(),
            lock: "skip",
          })
        );
      });
    } finally {
      await other.end();
    }

    expect(outcomes).toEqual(["busy", "cleared"]);
    expect(await hasWideRow(left)).toBe(false);
    expect(await hasWideRow(live)).toBe(true);
  });

  it("a clear-up over an entity with no table reports that it found no table, not that it cleared one", async () => {
    await db.execute(
      sql`DROP TABLE IF EXISTS ${sql.identifier(`er__${entityId}`)}`
    );
    const outcomes: string[] = [];
    await asIfReleasedAt(db, Date.now() - HOUR, async () => {
      for (const lock of ["wait", "skip"] as const) {
        outcomes.push(
          await repo.clearRowsOfDeletedRecords(entityId, db, {
            windowMs: untilPurgedClearUpWindowMs(),
            lock,
          })
        );
      }
    });

    expect(outcomes).toEqual(["no-table", "no-table"]);
  });

  it("more than a day after the release, a clear-up limited to the day after the release only reads the release time: no lock and no delete", async () => {
    const left = generateId();
    const live = generateId();
    await seedTwoWideRows(left, live);
    const counting = countingClient();
    const appliedAt = Date.now() - 25 * HOUR;
    await asIfReleasedAt(db, appliedAt, async () => {
      await deleteRecord(left, appliedAt + 2 * HOUR);

      await repo.clearRowsOfDeletedRecords(entityId, counting.client, {
        windowMs: REAP_CLEAR_UP_WINDOW_MS,
      });
    });

    expect(counting.statements()).toBe(1);
    expect(counting.transactions()).toBe(0);
    expect(await hasWideRow(left)).toBe(true);
  });

  it("without a recorded release time, a clear-up only reads it and removes nothing", async () => {
    const left = generateId();
    const live = generateId();
    await seedTwoWideRows(left, live);
    await deleteRecord(left, Date.now() - HOUR);
    const counting = countingClient();
    await asIfReleasedAt(db, null, async () => {
      await repo.clearRowsOfDeletedRecords(entityId, counting.client, {
        windowMs: untilPurgedClearUpWindowMs(),
      });
    });

    expect(counting.statements()).toBe(1);
    expect(counting.transactions()).toBe(0);
    expect(await hasWideRow(left)).toBe(true);
  });

  it("within a day of the release, a reap first removes the row a previous release left", async () => {
    const left = generateId();
    const live = generateId();
    await seedTwoWideRows(left, live);
    const appliedAt = Date.now() - 3 * HOUR;
    let out!: { reaped: string[]; degraded: boolean };
    await asIfReleasedAt(db, appliedAt, async () => {
      await deleteRecord(left, appliedAt + HOUR);

      out = await new EntityRecordsRepository().reapBeforeWatermark(
        entityId,
        Date.now() - DAY,
        "test-system",
        db
      );
    });

    expect(out).toEqual({ reaped: [], degraded: false });
    expect(await hasWideRow(left)).toBe(false);
    expect(await hasWideRow(live)).toBe(true);
  });

  it("more than a day after the release, a reap leaves a row a previous release left", async () => {
    const left = generateId();
    const live = generateId();
    await seedTwoWideRows(left, live);
    const appliedAt = Date.now() - 2 * DAY;
    await asIfReleasedAt(db, appliedAt, async () => {
      await deleteRecord(left, Date.now() - HOUR);

      await new EntityRecordsRepository().reapBeforeWatermark(
        entityId,
        Date.now() - DAY,
        "test-system",
        db
      );
    });

    expect(await hasWideRow(left)).toBe(true);
    expect(await hasWideRow(live)).toBe(true);
  });

  it("a clear-up writes no comment on the entity's table", async () => {
    const left = generateId();
    const live = generateId();
    await seedTwoWideRows(left, live);
    const appliedAt = Date.now() - HOUR;
    await asIfReleasedAt(db, appliedAt, async () => {
      await deleteRecord(left, Date.now());

      await reconciler.ensureTable(entityId, db);
      await new EntityRecordsRepository().reapBeforeWatermark(
        entityId,
        Date.now() - DAY,
        "test-system",
        db
      );
    });

    expect(await hasWideRow(left)).toBe(false);
    expect(await tableComment()).toBeNull();
  });

  it("ensureTable waits for a record being brought back and keeps its row", async () => {
    const back = generateId();
    const live = generateId();
    await seedTwoWideRows(back, live);
    await deleteRecord(back, Date.now());

    const other = postgres(process.env.DATABASE_URL!, { max: 1 });
    let ensured!: Promise<void>;
    try {
      const otherDb = drizzle(other) as unknown as DbClient;
      await asIfReleasedAt(db, Date.now() - HOUR, async () => {
        await withEntityLock(otherDb, entityId, async (tx) => {
          await tx.execute(
            sql`UPDATE "entity_records" SET "deleted" = NULL WHERE "id" = ${back}`
          );
          ensured = reconciler.ensureTable(entityId, db);
          const deadline = Date.now() + 10_000;
          for (;;) {
            const [w] = (await tx.execute(
              sql`SELECT count(*)::int AS c FROM pg_stat_activity
                  WHERE wait_event = 'advisory' AND pid <> pg_backend_pid()
                    AND datname = current_database()`
            )) as unknown as Array<{ c: number }>;
            if (w.c > 0) break;
            if (Date.now() > deadline)
              throw new Error("ensureTable never waited");
            await new Promise((r) => setTimeout(r, 20));
          }
        });
        await ensured;
      });
    } finally {
      await other.end();
    }

    expect(await hasRecord(back)).toBe(true);
    expect(await hasWideRow(back)).toBe(true);
  });

  it("deleteByConnectorEntity with a since bound removes only rows of records deleted since then", async () => {
    const recent = generateId();
    const older = generateId();
    await seedTwoWideRows(recent, older);
    const since = Date.now() - 2 * HOUR;
    await db.execute(
      sql`UPDATE "entity_records" SET "deleted" = ${since + HOUR} WHERE "id" = ${recent}`
    );
    await db.execute(
      sql`UPDATE "entity_records" SET "deleted" = ${since - HOUR} WHERE "id" = ${older}`
    );

    await repo.deleteByConnectorEntity(entityId, db, { deletedSince: since });

    expect(await hasWideRow(recent)).toBe(false);
    expect(await hasWideRow(older)).toBe(true);
  });

  it("selectMissingWideRowIds names only live records with no row", async () => {
    const live = generateId();
    const gone = generateId();
    await insertEntityRecord(live, "src-live");
    await insertEntityRecord(gone, "src-gone", { deleted: Date.now() });

    await expect(
      repo.selectMissingWideRowIds(entityId, [live, gone], db)
    ).resolves.toEqual([live]);
  });

  it("upsertMany writes no row for a deleted record, and writes the live ones", async () => {
    const live = generateId();
    const gone = generateId();
    await insertEntityRecord(live, "src-live");
    await insertEntityRecord(gone, "src-gone", { deleted: Date.now() });
    const now = Date.now();

    await repo.upsertMany(entityId, [
      {
        entity_record_id: live,
        organization_id: orgId,
        synced_at: now,
        is_valid: true,
        source_id: "src-live",
      },
      {
        entity_record_id: gone,
        organization_id: orgId,
        synced_at: now,
        is_valid: true,
        source_id: "src-gone",
      },
    ]);

    expect(await hasWideRow(live)).toBe(true);
    expect(await hasWideRow(gone)).toBe(false);
  });

  /** `n` records below the watermark with their wide rows, oldest first. */
  async function seedStale(n: number): Promise<string[]> {
    const ids = Array.from({ length: n }, () => generateId());
    const base = Date.now() - 600_000;
    for (const [i, id] of ids.entries()) {
      await insertEntityRecord(id, `src-${i}`, { syncedAt: base + i });
    }
    await repo.upsertMany(
      entityId,
      ids.map((id, i) => ({
        entity_record_id: id,
        organization_id: orgId,
        synced_at: base + i,
        is_valid: true,
        source_id: `src-${i}`,
      }))
    );
    return ids;
  }

  /** Runs `fn` while a trigger refuses deleting `recordId`'s wide row. */
  async function refusingDeleteOf<T>(
    recordId: string,
    fn: () => Promise<T>
  ): Promise<T> {
    const table = `"er__${entityId}"`;
    const fn_ = `refuse_delete_${generateId().replace(/-/g, "")}`;
    await db.execute(
      sql.raw(
        `CREATE FUNCTION ${fn_}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF OLD.entity_record_id = '${recordId}' THEN RAISE EXCEPTION 'refused'; END IF; RETURN OLD; END $$`
      )
    );
    await db.execute(
      sql.raw(
        `CREATE TRIGGER refuse_delete BEFORE DELETE ON ${table} FOR EACH ROW EXECUTE FUNCTION ${fn_}()`
      )
    );
    try {
      return await fn();
    } finally {
      await db.execute(sql.raw(`DROP TRIGGER refuse_delete ON ${table}`));
      await db.execute(sql.raw(`DROP FUNCTION ${fn_}()`));
    }
  }

  it("a reap that fails in a later chunk keeps the chunks before it, and leaves the rest live with their rows", async () => {
    const ids = await seedStale(6);

    const out = await refusingDeleteOf(ids[5]!, () =>
      new EntityRecordsRepository().reapBeforeWatermark(
        entityId,
        Date.now(),
        "test-system",
        db,
        { chunkSize: 2 }
      )
    );

    expect(out.degraded).toBe(true);
    expect([...out.reaped].sort()).toEqual(ids.slice(0, 4).sort());
    for (const id of ids.slice(0, 4)) {
      expect(await deletedAt(id)).not.toBeNull();
      expect(await hasWideRow(id)).toBe(false);
    }
    for (const id of ids.slice(4)) {
      expect(await deletedAt(id)).toBeNull();
      expect(await hasWideRow(id)).toBe(true);
    }
  });

  it("a reap forgets the record count after each chunk it commits, never before", async () => {
    const ids = await seedStale(5);
    const committedAtInvalidate: number[] = [];
    const spy = jest
      .spyOn(EntityRecordCountCache, "invalidate")
      .mockImplementation(async () => {
        const rows = (await db.execute(
          sql`SELECT count(*)::int AS n FROM "entity_records" WHERE "connector_entity_id" = ${entityId} AND "deleted" IS NOT NULL`
        )) as unknown as Array<{ n: number }>;
        committedAtInvalidate.push(rows[0]!.n);
      });
    try {
      const out = await refusingDeleteOf(ids[4]!, () =>
        new EntityRecordsRepository().reapBeforeWatermark(
          entityId,
          Date.now(),
          "test-system",
          db,
          { chunkSize: 2 }
        )
      );
      expect(out.reaped).toHaveLength(4);
    } finally {
      spy.mockRestore();
    }
    // Once per committed chunk, each seeing that chunk's deletes committed.
    expect(committedAtInvalidate).toEqual([2, 4]);
  });

  it("a reap and a wide-table write over the same records, run together, both finish without a deadlock", async () => {
    const n = 400;
    // Ids ascending while their sync times descend, so an id-ordered and a
    // time-ordered pass meet head on.
    const ids = Array.from({ length: n }, () => generateId()).sort();
    const base = Date.now() - 600_000;
    const now = Date.now();
    const typed = db as ReturnType<typeof drizzle>;
    for (let round = 0; round < 8; round++) {
      const roundIds = ids
        .map((id) => `${id.slice(0, -4)}${String(round).padStart(4, "0")}`)
        .sort();
      await typed.insert(schema.entityRecords).values(
        roundIds.map((id, i) => ({
          id,
          organizationId: orgId,
          connectorEntityId: entityId,
          sourceId: `src-${round}-${i}`,
          isValid: true,
          validationErrors: null,
          normalizedData: {},
          syncedAt: base + (n - i),
          data: {},
          checksum: `c-${round}-${i}`,
          origin: "sync" as const,
          created: now,
          createdBy: "test-system",
          updated: null,
          updatedBy: null,
          deleted: null,
          deletedBy: null,
        })) as never
      );
      const rows = roundIds.map((id, i) => ({
        entity_record_id: id,
        organization_id: orgId,
        synced_at: base + (n - i),
        is_valid: true,
        source_id: `src-${round}-${i}`,
      }));
      const results = await Promise.allSettled([
        new EntityRecordsRepository().reapBeforeWatermark(
          entityId,
          Date.now(),
          "test-system",
          db,
          { chunkSize: n }
        ),
        repo.upsertMany(entityId, rows, db),
      ]);
      const outcome = (r: PromiseSettledResult<unknown>) => {
        if (r.status === "fulfilled") return "ok";
        const err = r.reason as { code?: string; cause?: { code?: string } };
        return err.cause?.code ?? err.code ?? String(r.reason);
      };
      expect(results.map(outcome)).toEqual(["ok", "ok"]);
      const reap = (results[0] as PromiseFulfilledResult<{ degraded: boolean }>)
        .value;
      expect(reap.degraded).toBe(false);
      // Whichever ran first, the records end deleted with no wide rows.
      const left = (await db.execute(
        sql`SELECT count(*)::int AS n FROM ${sql.raw(`"er__${entityId}"`)}`
      )) as unknown as Array<{ n: number }>;
      expect(left[0]!.n).toBe(0);
    }
  });

  // ── Case 6e — deleteByConnectorEntity: bounded delete-all cascade (#451) ──

  it("deleteByConnectorEntity removes every wide row whose record is deleted", async () => {
    const r1 = generateId();
    const r2 = generateId();
    await seedTwoWideRows(r1, r2);
    // Both records soft-deleted, as softDeleteByConnectorEntityId leaves them.
    await db.execute(
      sql`UPDATE "entity_records" SET "deleted" = 1000 WHERE "id" = ${r1}`
    );
    await db.execute(
      sql`UPDATE "entity_records" SET "deleted" = 2000 WHERE "id" = ${r2}`
    );

    await repo.deleteByConnectorEntity(entityId, db);

    expect(await hasWideRow(r1)).toBe(false);
    expect(await hasWideRow(r2)).toBe(false);
    expect(await hasRecord(r1)).toBe(true);
  });

  it("deleteByConnectorEntity is a no-op while the records are live", async () => {
    const r1 = generateId();
    const r2 = generateId();
    await seedTwoWideRows(r1, r2);

    await repo.deleteByConnectorEntity(entityId, db);

    expect(await hasWideRow(r1)).toBe(true);
    expect(await hasWideRow(r2)).toBe(true);
  });

  // ── Case 6d — retention purge leaves no wide row behind ──

  it("retention purge of a deleted record leaves no wide row", async () => {
    const r1 = generateId();
    // An entity_records tombstone deleted long ago (past any window).
    await insertEntityRecord(r1, "src-1", { deleted: 1000, deletedBy: "test" });
    await repo.upsertMany(entityId, [
      {
        entity_record_id: r1,
        organization_id: orgId,
        synced_at: Date.now(),
        is_valid: true,
        source_id: "src-1",
      },
    ]);
    await repo.deleteByEntityRecordIds(entityId, [r1]);

    const { entityRecordsRepo } =
      await import("../../../../db/repositories/entity-records.repository.js");
    const purged = await entityRecordsRepo.purgeTombstonedBefore(
      Date.now(),
      100,
      "live",
      db
    );
    expect(purged).toBeGreaterThanOrEqual(1);
    expect(await hasRecord(r1)).toBe(false);
    expect(await hasWideRow(r1)).toBe(false);
  });

  // ── Case 8 — selectByEntityRecordIds returns the requested set ───

  it("selectByEntityRecordIds returns one row per requested id", async () => {
    const r1 = generateId();
    const r2 = generateId();
    const r3 = generateId();
    await insertEntityRecord(r1, "src-1");
    await insertEntityRecord(r2, "src-2");
    await insertEntityRecord(r3, "src-3");
    const now = Date.now();
    await repo.upsertMany(entityId, [
      {
        entity_record_id: r1,
        organization_id: orgId,
        synced_at: now,
        is_valid: true,
        source_id: "src-1",
      },
      {
        entity_record_id: r2,
        organization_id: orgId,
        synced_at: now,
        is_valid: true,
        source_id: "src-2",
      },
      {
        entity_record_id: r3,
        organization_id: orgId,
        synced_at: now,
        is_valid: true,
        source_id: "src-3",
      },
    ]);

    const rows = (await repo.selectByEntityRecordIds(entityId, [
      r1,
      r3,
    ])) as Array<Record<string, unknown>>;
    expect(rows).toHaveLength(2);
    const ids = new Set(rows.map((r) => r.entity_record_id as string));
    expect(ids).toEqual(new Set([r1, r3]));
  });

  // ── Case 9 — FK cascade: hard-delete entity_records → wide row ───

  it("dropping an entity_records row cascades to the wide table", async () => {
    const r1 = generateId();
    await insertEntityRecord(r1, "src-1");
    const now = Date.now();
    await repo.upsertMany(entityId, [
      {
        entity_record_id: r1,
        organization_id: orgId,
        synced_at: now,
        is_valid: true,
        source_id: "src-1",
      },
    ]);

    await db.execute(sql`DELETE FROM entity_records WHERE id = ${r1}`);

    const rows = (await repo.selectAll(entityId, db)) as Array<
      Record<string, unknown>
    >;
    expect(rows).toHaveLength(0);
  });

  // ── JSON encoding for jsonb columns ──────────────────────────────
  //
  // Wide-table columns derived from `array` / `json` column-definitions
  // resolve to a Postgres `jsonb` column. The bound text is cast to
  // jsonb on the server, so a bare JS string like `"Language"` used to
  // bind as `Language` (no surrounding quotes) and Postgres rejected it
  // with `invalid input syntax for type json | Token "Language" is invalid`.
  // `upsertMany` now JSON.stringifies the value before binding so every
  // JS value type encodes to valid JSON.
  //
  // This test seeds its own entity with a `tag` column-def (`type: "array"`,
  // i.e. jsonb on the wide table) and writes both a scalar-string value
  // and an actual array value through the same upsert call.

  it("upsertMany JSON-encodes jsonb-column values (string + array)", async () => {
    const dbTyped = db as ReturnType<typeof drizzle>;
    const now = Date.now();

    // Build a sibling entity with a single `tag` (array → jsonb) column.
    const jsonEntityId = generateId();
    await dbTyped.insert(schema.connectorEntities).values({
      id: jsonEntityId,
      organizationId: orgId,
      connectorInstanceId: (
        await dbTyped.select().from(schema.connectorEntities).limit(1)
      )[0]!.connectorInstanceId,
      key: "json_rows",
      label: "JSON Rows",
      created: now,
      createdBy: "test-system",
      updated: null,
      updatedBy: null,
      deleted: null,
      deletedBy: null,
    } as never);
    const cdTagId = generateId();
    await dbTyped.insert(schema.columnDefinitions).values({
      id: cdTagId,
      organizationId: orgId,
      key: "tag",
      label: "Tag",
      type: "array",
      description: null,
      validationPattern: null,
      validationMessage: null,
      canonicalFormat: null,
      system: false,
      created: now,
      createdBy: "test-system",
      updated: null,
      updatedBy: null,
      deleted: null,
      deletedBy: null,
    } as never);
    await dbTyped.insert(schema.fieldMappings).values({
      id: generateId(),
      organizationId: orgId,
      connectorEntityId: jsonEntityId,
      columnDefinitionId: cdTagId,
      sourceField: "Tag",
      isPrimaryKey: false,
      normalizedKey: "tag",
      required: false,
      defaultValue: null,
      format: null,
      enumValues: null,
      refNormalizedKey: null,
      refEntityKey: null,
      created: now,
      createdBy: "test-system",
      updated: null,
      updatedBy: null,
      deleted: null,
      deletedBy: null,
    } as never);

    await reconciler.reconcileEntity(jsonEntityId, db);

    const r1 = generateId();
    const r2 = generateId();
    const r3 = generateId();
    for (const [id, sid] of [
      [r1, "json-1"],
      [r2, "json-2"],
      [r3, "json-3"],
    ]) {
      await dbTyped.insert(schema.entityRecords).values({
        id,
        organizationId: orgId,
        connectorEntityId: jsonEntityId,
        sourceId: sid,
        isValid: true,
        validationErrors: null,
        normalizedData: {},
        syncedAt: now,
        data: {},
        checksum: `c-${id}`,
        origin: "sync",
        created: now,
        createdBy: "test-system",
        updated: null,
        updatedBy: null,
        deleted: null,
        deletedBy: null,
      } as never);
    }

    await repo.upsertMany(jsonEntityId, [
      // Scalar string — the originally-failing case. LLM bound a
      // single-value tag (`"Language"`) for a column-definition typed
      // as `array`.
      {
        entity_record_id: r1,
        organization_id: orgId,
        synced_at: now,
        is_valid: true,
        source_id: "json-1",
        c_tag: "Language",
      },
      // Actual array — exercises the array branch.
      {
        entity_record_id: r2,
        organization_id: orgId,
        synced_at: now,
        is_valid: true,
        source_id: "json-2",
        c_tag: ["Language", "Vision"],
      },
      // Null → SQL NULL (not JSON null).
      {
        entity_record_id: r3,
        organization_id: orgId,
        synced_at: now,
        is_valid: true,
        source_id: "json-3",
        c_tag: null,
      },
    ]);

    try {
      const rows = (await repo.selectAll(jsonEntityId, db)) as Array<
        Record<string, unknown>
      >;
      const byId = new Map(rows.map((r) => [r.entity_record_id as string, r]));
      // postgres-js returns jsonb cells parsed back to JS values.
      expect(byId.get(r1)!.c_tag).toBe("Language");
      expect(byId.get(r2)!.c_tag).toEqual(["Language", "Vision"]);
      expect(byId.get(r3)!.c_tag).toBeNull();
    } finally {
      await reconciler.dropTable(jsonEntityId, db).catch(() => undefined);
    }
  });

  // ── Large-batch chunking ─────────────────────────────────────────
  //
  // A single 13k-row INSERT used to build a Drizzle `sql` AST whose
  // join tree overflowed V8's call stack at execute time
  // ("Maximum call stack size exceeded"). `upsertMany` now chunks at
  // 500 rows per statement; this test seeds 1,200 rows to exercise
  // the chunk boundary (2 full chunks + 1 partial).

  it("upsertMany chunks large batches and writes every row", async () => {
    const ROW_COUNT = 1_200;
    const now = Date.now();
    const rows: Record<string, unknown>[] = [];
    for (let i = 0; i < ROW_COUNT; i++) {
      const id = generateId();
      await insertEntityRecord(id, `src-batch-${i}`);
      rows.push({
        entity_record_id: id,
        organization_id: orgId,
        synced_at: now,
        is_valid: true,
        source_id: `src-batch-${i}`,
        c_amount: i,
        c_stage: `s-${i % 4}`,
      });
    }

    await repo.upsertMany(entityId, rows);

    const all = (await repo.selectAll(entityId, db)) as Array<
      Record<string, unknown>
    >;
    expect(all).toHaveLength(ROW_COUNT);
  }, 60_000);

  // ── Phase 3 Slice 1 — fetchProjectedRows ─────────────────────────

  it("fetchProjectedRows returns the requested columns keyed by normalizedKey", async () => {
    const r1 = generateId();
    const r2 = generateId();
    await insertEntityRecord(r1, "src-1");
    await insertEntityRecord(r2, "src-2");
    const now = Date.now();
    await repo.upsertMany(entityId, [
      {
        entity_record_id: r1,
        organization_id: orgId,
        synced_at: now,
        is_valid: true,
        source_id: "src-1",
        c_amount: 100,
        c_stage: "open",
      },
      {
        entity_record_id: r2,
        organization_id: orgId,
        synced_at: now,
        is_valid: true,
        source_id: "src-2",
        c_amount: 250,
        c_stage: "won",
      },
    ]);

    const rows = await repo.fetchProjectedRows(entityId, ["amount"], {
      organizationId: orgId,
      limit: 10,
    });
    expect(rows).toHaveLength(2);
    // Each row keyed by _record_id + the requested normalizedKeys.
    expect(rows[0]).toHaveProperty("_record_id");
    expect(rows[0]).toHaveProperty("amount");
    // Numeric column comes back as a stringified number from Postgres.
    const amounts = new Set(rows.map((r) => String(r.amount)));
    expect(amounts).toEqual(new Set(["100", "250"]));
  });

  it("fetchProjectedRows accepts a `where` filter on a typed column", async () => {
    const r1 = generateId();
    const r2 = generateId();
    await insertEntityRecord(r1, "src-1");
    await insertEntityRecord(r2, "src-2");
    const now = Date.now();
    await repo.upsertMany(entityId, [
      {
        entity_record_id: r1,
        organization_id: orgId,
        synced_at: now,
        is_valid: true,
        source_id: "src-1",
        c_amount: 100,
      },
      {
        entity_record_id: r2,
        organization_id: orgId,
        synced_at: now,
        is_valid: true,
        source_id: "src-2",
        c_amount: 250,
      },
    ]);

    const rows = await repo.fetchProjectedRows(entityId, ["amount"], {
      organizationId: orgId,
      where: sql`w."c_amount" > 200`,
    });
    expect(rows).toHaveLength(1);
    expect(String(rows[0]!.amount)).toBe("250");
  });

  it("fetchProjectedRows excludes soft-deleted rows", async () => {
    const r1 = generateId();
    await insertEntityRecord(r1, "src-1");
    const now = Date.now();
    await repo.upsertMany(entityId, [
      {
        entity_record_id: r1,
        organization_id: orgId,
        synced_at: now,
        is_valid: true,
        source_id: "src-1",
        c_amount: 100,
      },
    ]);
    // Soft-delete the entity_records row AND remove the wide row, as the real
    // delete paths do.
    const { entityRecords: entityRecordsTable } =
      await import("../../../../db/schema/index.js");
    const drizzleSql = (await import("drizzle-orm")).sql;
    await db.execute(
      drizzleSql`UPDATE ${entityRecordsTable} SET deleted = ${now}, deleted_by = 'test' WHERE id = ${r1}`
    );
    await repo.deleteByEntityRecordIds(entityId, [r1]);

    const rows = await repo.fetchProjectedRows(entityId, ["amount"], {
      organizationId: orgId,
    });
    expect(rows).toHaveLength(0);
  });

  it("fetchProjectedRows throws on unknown normalizedKey", async () => {
    await expect(
      repo.fetchProjectedRows(entityId, ["does_not_exist"], {
        organizationId: orgId,
      })
    ).rejects.toThrow(/unknown columns/);
  });

  // ── #761 — batch partial update ─────────────────────────────────

  describe("typed columns: updateMany (#761), upsertMany (#766)", () => {
    const TYPED = [
      ["s", "string"],
      ["n", "number"],
      ["b", "boolean"],
      ["d", "date"],
      ["dt", "datetime"],
      ["refs", "reference-array"],
      ["j", "json"],
    ] as const;

    /** A sibling entity with one column of every non-geometry type. */
    async function seedTypedEntity() {
      const dbTyped = db as ReturnType<typeof drizzle>;
      const now = Date.now();
      const typedId = generateId();
      await dbTyped.insert(schema.connectorEntities).values({
        id: typedId,
        organizationId: orgId,
        connectorInstanceId: (
          await dbTyped.select().from(schema.connectorEntities).limit(1)
        )[0]!.connectorInstanceId,
        key: `typed_${typedId.slice(0, 8)}`,
        label: "Typed",
        created: now,
        createdBy: "test-system",
        updated: null,
        updatedBy: null,
        deleted: null,
        deletedBy: null,
      } as never);
      for (const [i, [key, type]] of TYPED.entries()) {
        const cdId = generateId();
        await dbTyped.insert(schema.columnDefinitions).values({
          id: cdId,
          organizationId: orgId,
          key: `${key}_${typedId.slice(0, 8)}`,
          label: key,
          type,
          description: null,
          validationPattern: null,
          validationMessage: null,
          canonicalFormat: null,
          system: false,
          created: now,
          createdBy: "test-system",
          updated: null,
          updatedBy: null,
          deleted: null,
          deletedBy: null,
        } as never);
        await dbTyped.insert(schema.fieldMappings).values({
          id: generateId(),
          organizationId: orgId,
          connectorEntityId: typedId,
          columnDefinitionId: cdId,
          sourceField: key,
          isPrimaryKey: false,
          normalizedKey: key,
          required: false,
          defaultValue: null,
          format: null,
          enumValues: null,
          refNormalizedKey: null,
          refEntityKey: null,
          created: now + i,
          createdBy: "test-system",
          updated: null,
          updatedBy: null,
          deleted: null,
          deletedBy: null,
        } as never);
      }
      await reconciler.reconcileEntity(typedId, db);
      const stmt = await statementCache.get(typedId, db);
      const col = new Map(
        stmt.columns.map((c) => [c.normalizedKey, c.columnName])
      );

      /** Records with empty wide rows. */
      async function seedRows(n: number): Promise<string[]> {
        const ids: string[] = [];
        for (let i = 0; i < n; i++) {
          const id = generateId();
          await dbTyped.insert(schema.entityRecords).values({
            id,
            organizationId: orgId,
            connectorEntityId: typedId,
            sourceId: `typed-${id}`,
            isValid: true,
            validationErrors: null,
            normalizedData: {},
            syncedAt: now,
            data: {},
            checksum: `c-${id}`,
            origin: "sync",
            created: now,
            createdBy: "test-system",
            updated: null,
            updatedBy: null,
            deleted: null,
            deletedBy: null,
          } as never);
          ids.push(id);
        }
        for (let i = 0; i < ids.length; i += 500) {
          await repo.upsertMany(
            typedId,
            ids.slice(i, i + 500).map((id) => ({
              entity_record_id: id,
              organization_id: orgId,
              synced_at: now,
              is_valid: true,
              source_id: `typed-${id}`,
            })),
            db
          );
        }
        return ids;
      }

      async function read(): Promise<Map<string, Record<string, unknown>>> {
        const rows = (await repo.selectAll(typedId, db)) as Array<
          Record<string, unknown>
        >;
        return new Map(rows.map((r) => [r.entity_record_id as string, r]));
      }

      return { typedId, col, seedRows, read };
    }

    const VALUES = {
      s: "hello",
      n: 42.5,
      b: true,
      d: "2026-10-12",
      dt: "2026-10-12T15:17:18.000Z",
      refs: ["a", "b"],
      j: { nested: ["x", 1] },
    };

    it("stores every column type as upsertMany does", async () => {
      const { typedId, col, seedRows, read } = await seedTypedEntity();
      try {
        const [viaUpsert, viaUpdate] = await seedRows(2);
        await repo.upsertMany(
          typedId,
          [
            {
              entity_record_id: viaUpsert,
              organization_id: orgId,
              synced_at: 1,
              is_valid: true,
              source_id: `typed-${viaUpsert}`,
              ...Object.fromEntries(
                Object.entries(VALUES).map(([k, v]) => [col.get(k)!, v])
              ),
            },
          ],
          db
        );
        await repo.updateMany(
          typedId,
          [{ entityRecordId: viaUpdate, normalizedData: VALUES }],
          db
        );

        const rows = await read();
        for (const k of Object.keys(VALUES)) {
          expect([k, rows.get(viaUpdate)![col.get(k)!]]).toEqual([
            k,
            rows.get(viaUpsert)![col.get(k)!],
          ]);
        }
      } finally {
        await reconciler.dropTable(typedId, db).catch(() => undefined);
      }
    });

    it("writes each row its own values, and only the keys it sends", async () => {
      const { typedId, col, seedRows, read } = await seedTypedEntity();
      try {
        const [a, b] = await seedRows(2);
        await repo.updateMany(
          typedId,
          [
            { entityRecordId: a, normalizedData: { s: "A", n: 1 } },
            { entityRecordId: b, normalizedData: { s: "B" } },
          ],
          db
        );
        await repo.updateMany(
          typedId,
          [
            { entityRecordId: a, normalizedData: { n: 2 }, isValid: false },
            { entityRecordId: b, normalizedData: { s: "B2" }, syncedAt: 7 },
          ],
          db
        );

        const rows = await read();
        expect(rows.get(a)).toMatchObject({
          [col.get("s")!]: "A",
          [col.get("n")!]: "2",
          is_valid: false,
        });
        expect(rows.get(b)).toMatchObject({
          [col.get("s")!]: "B2",
          [col.get("n")!]: null,
          is_valid: true,
          synced_at: "7",
        });
      } finally {
        await reconciler.dropTable(typedId, db).catch(() => undefined);
      }
    });

    it("writes null as NULL and drops unknown keys", async () => {
      const { typedId, col, seedRows, read } = await seedTypedEntity();
      try {
        const [a] = await seedRows(1);
        await repo.updateMany(
          typedId,
          [{ entityRecordId: a, normalizedData: VALUES }],
          db
        );
        await repo.updateMany(
          typedId,
          [
            {
              entityRecordId: a,
              normalizedData: { s: null, refs: null, j: null, nope: 1 },
            },
          ],
          db
        );

        const row = (await read()).get(a)!;
        expect(row[col.get("s")!]).toBeNull();
        expect(row[col.get("refs")!]).toBeNull();
        expect(row[col.get("j")!]).toBeNull();
        expect(row[col.get("n")!]).toBe("42.5");
      } finally {
        await reconciler.dropTable(typedId, db).catch(() => undefined);
      }
    });

    it("writes a batch over one chunk, every row to its own value", async () => {
      const { typedId, col, seedRows, read } = await seedTypedEntity();
      try {
        const ids = await seedRows(1_200);
        await repo.updateMany(
          typedId,
          ids.map((id, i) => ({
            entityRecordId: id,
            normalizedData: { n: i },
            isValid: i % 2 === 0,
          })),
          db
        );

        const rows = await read();
        ids.forEach((id, i) => {
          expect(rows.get(id)![col.get("n")!]).toBe(String(i));
          expect(rows.get(id)!.is_valid).toBe(i % 2 === 0);
        });
      } finally {
        await reconciler.dropTable(typedId, db).catch(() => undefined);
      }
    }, 60_000);

    it("two updates for one record merge in order, the later winning", async () => {
      const { typedId, col, seedRows, read } = await seedTypedEntity();
      try {
        const [a] = await seedRows(1);
        await repo.updateMany(
          typedId,
          [
            { entityRecordId: a, normalizedData: { s: "first", n: 1 } },
            {
              entityRecordId: a,
              normalizedData: { s: "second" },
              isValid: false,
            },
          ],
          db
        );

        expect((await read()).get(a)).toMatchObject({
          [col.get("s")!]: "second",
          [col.get("n")!]: "1",
          is_valid: false,
        });
      } finally {
        await reconciler.dropTable(typedId, db).catch(() => undefined);
      }
    });

    it("#766: updateMany writes text[] cells whose elements would pass Postgres's bind limit", async () => {
      const { typedId, col, seedRows, read } = await seedTypedEntity();
      try {
        // 500 rows × 150 elements = 75,000 parameters in one statement.
        const ids = await seedRows(500);
        const refsOf = (id: string) =>
          Array.from({ length: 150 }, (_, i) => `${id}-${i}`);
        await repo.updateMany(
          typedId,
          ids.map((id) => ({
            entityRecordId: id,
            normalizedData: { refs: refsOf(id) },
          })),
          db
        );

        const rows = await read();
        for (const id of ids) {
          expect(rows.get(id)![col.get("refs")!]).toEqual(refsOf(id));
        }
      } finally {
        await reconciler.dropTable(typedId, db).catch(() => undefined);
      }
    }, 60_000);

    it("#766: upsertMany writes text[] cells whose elements would pass Postgres's bind limit", async () => {
      const { typedId, col, seedRows, read } = await seedTypedEntity();
      try {
        // 500 rows × (5 metadata + 150 elements) = 77,500 parameters.
        const ids = await seedRows(500);
        const refsOf = (id: string) =>
          Array.from({ length: 150 }, (_, i) => `${id}-${i}`);
        await repo.upsertMany(
          typedId,
          ids.map((id) => ({
            entity_record_id: id,
            organization_id: orgId,
            synced_at: 2,
            is_valid: true,
            source_id: `typed-${id}`,
            [col.get("refs")!]: refsOf(id),
          })),
          db
        );

        const rows = await read();
        for (const id of ids) {
          expect(rows.get(id)![col.get("refs")!]).toEqual(refsOf(id));
        }
      } finally {
        await reconciler.dropTable(typedId, db).catch(() => undefined);
      }
    }, 60_000);

    it("#766: a text[] cell keeps every element exactly, in order", async () => {
      const { typedId, col, seedRows, read } = await seedTypedEntity();
      try {
        const [viaUpsert, viaUpdate, huge] = await seedRows(3);
        const awkward = [
          "plain",
          'with "quotes"',
          "comma, inside",
          "{braces}",
          "back\\slash",
          "naïve ✓",
          "",
          "null",
          "  spaced  ",
        ];
        await repo.upsertMany(
          typedId,
          [
            {
              entity_record_id: viaUpsert,
              organization_id: orgId,
              synced_at: 1,
              is_valid: true,
              source_id: `typed-${viaUpsert}`,
              [col.get("refs")!]: awkward,
            },
          ],
          db
        );
        // One row past the old per-element limit on its own.
        const many = Array.from({ length: 70_000 }, (_, i) => `r${i}`);
        await repo.updateMany(
          typedId,
          [
            { entityRecordId: viaUpdate, normalizedData: { refs: awkward } },
            { entityRecordId: huge, normalizedData: { refs: many } },
          ],
          db
        );

        const rows = await read();
        expect(rows.get(viaUpsert)![col.get("refs")!]).toEqual(awkward);
        expect(rows.get(viaUpdate)![col.get("refs")!]).toEqual(awkward);
        expect(rows.get(huge)![col.get("refs")!]).toEqual(many);
      } finally {
        await reconciler.dropTable(typedId, db).catch(() => undefined);
      }
    }, 60_000);

    it("an empty call is a no-op", async () => {
      await expect(repo.updateMany(entityId, [], db)).resolves.toEqual([]);
    });
  });
});
