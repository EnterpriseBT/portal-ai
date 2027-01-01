/**
 * #644: a curated view with an advanced (SQL) row filter, served through the
 * per-user reader-role session.
 *
 * Such a view is a pair of temp views: a server-built source view over the
 * wide table (org + soft-delete guard, no user text) and the curated view
 * itself, declared `security_invoker` so its body — the author's fragment
 * included — runs with the reader role's privileges. The reader holds
 * column-level SELECT on the source view's needed columns and nothing else, so
 * a fragment that reached Postgres without validation still couldn't read
 * another relation, another org's rows or a privileged function. These pin
 * that boundary end to end, and that one broken view never breaks a session.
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
import { eq, sql } from "drizzle-orm";

import {
  OPERATORS_BY_COLUMN_TYPE,
  type FilterGroup,
} from "@portalai/core/contracts";

import { ApiCode } from "../../../constants/api-codes.constants.js";
import {
  ShapeCheckGuard,
  WideTableReconcilerService,
  trgmIndexName,
} from "../../../services/wide-table-reconciler.service.js";
import {
  WideTableStatementCache,
  wideTableStatementCache as singletonStatementCache,
} from "../../../services/wide-table-statement.cache.js";
import {
  PortalSqlServiceImpl,
  buildGuardedViewStatements,
  openSqlSession,
  resolveScopeHash,
  userPrincipal,
  stationScope,
} from "../../../services/portal-sql.service.js";
import { PortalMapTileService } from "../../../services/portal-map-tile.service.js";
import { PortalSqlReaderRoleService } from "../../../services/portal-sql-reader-role.service.js";
import { SpatialPredicateCheckService } from "../../../services/spatial-predicate-check.service.js";
import * as schema from "../../../db/schema/index.js";
import { wideTableRepo } from "../../../db/repositories/wide-table.repository.js";
import { logger } from "../../../utils/logger.util.js";
import type { DbClient } from "../../../db/repositories/base.repository.js";
import {
  generateId,
  teardownOrg,
  createUser,
  createOrganization,
  createOrganizationUser,
  attachCuratedView,
} from "../utils/application.util.js";

type Db = ReturnType<typeof drizzle>;

const base = (now: number) => ({
  created: now,
  createdBy: "SYSTEM_TEST",
  updated: null,
  updatedBy: null,
  deleted: null,
  deletedBy: null,
});

describe("curated views with a SQL filter in the reader session (#644)", () => {
  let connection!: ReturnType<typeof postgres>;
  let db!: DbClient;
  let reconciler!: WideTableReconcilerService;
  let portalSql!: PortalSqlServiceImpl;

  let orgId!: string;
  let otherOrgId!: string;
  let userId!: string;
  let stationId!: string;
  let parcelsEntityId!: string;
  let secretsEntityId!: string;
  let parcelsViewId!: string;
  const mappingIdByKey = new Map<string, string>();

  beforeEach(async () => {
    if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL not set");
    connection = postgres(process.env.DATABASE_URL, { max: 4 });
    db = drizzle(connection, { schema });
    const typed = db as Db;
    reconciler = new WideTableReconcilerService(
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      new WideTableStatementCache()
    );
    singletonStatementCache.clear();
    portalSql = new PortalSqlServiceImpl();
    await teardownOrg(typed);
    const now = Date.now();

    const user = createUser(`auth0|${generateId()}`);
    userId = user.id;
    await typed.insert(schema.users).values(user as never);
    const org = createOrganization(user.id);
    orgId = org.id;
    await typed.insert(schema.organizations).values(org as never);
    const otherOrg = createOrganization(user.id, { name: "Other org" });
    otherOrgId = otherOrg.id;
    await typed.insert(schema.organizations).values(otherOrg as never);

    const definitionId = generateId();
    await typed.insert(schema.connectorDefinitions).values({
      ...base(now),
      id: definitionId,
      slug: `test-sql-filter-${generateId().slice(0, 8)}`,
      display: "Readable Connector",
      category: "crm",
      authType: "oauth2",
      configSchema: {},
      capabilityFlags: { read: true, write: true, sync: true },
      isActive: true,
      version: "1.0.0",
    } as never);
    const instanceId = generateId();
    await typed.insert(schema.connectorInstances).values({
      ...base(now),
      id: instanceId,
      connectorDefinitionId: definitionId,
      organizationId: orgId,
      name: "Instance",
      status: "active",
      config: {},
      credentials: null,
      lastSyncAt: null,
      lastErrorMessage: null,
      enabledCapabilityFlags: { read: true, write: true, sync: true },
    } as never);
    stationId = generateId();
    await typed.insert(schema.stations).values({
      ...base(now),
      id: stationId,
      organizationId: orgId,
      name: "Station",
      description: null,
      toolPacks: ["data_query"],
    } as never);
    await typed.insert(schema.stationInstances).values({
      ...base(now),
      id: generateId(),
      stationId,
      connectorInstanceId: instanceId,
    } as never);

    parcelsEntityId = generateId();
    secretsEntityId = generateId();
    await typed.insert(schema.connectorEntities).values([
      {
        ...base(now),
        id: parcelsEntityId,
        organizationId: orgId,
        connectorInstanceId: instanceId,
        key: "parcels",
        label: "Parcels",
      },
      {
        ...base(now),
        id: secretsEntityId,
        organizationId: orgId,
        connectorInstanceId: instanceId,
        key: "secrets",
        label: "Secrets",
      },
    ] as never);

    const columns: Array<[string, string, string]> = [
      [parcelsEntityId, "name", "string"],
      [parcelsEntityId, "amount", "number"],
      [parcelsEntityId, "cost", "number"],
      [parcelsEntityId, "payload", "json"],
      [parcelsEntityId, "location", "geometry"],
      [parcelsEntityId, "sold", "date"],
      [parcelsEntityId, "seen", "datetime"],
      [parcelsEntityId, "active", "boolean"],
      [parcelsEntityId, "links", "reference-array"],
      [secretsEntityId, "secret", "string"],
    ];
    mappingIdByKey.clear();
    for (const [i, [entityId, key, type]] of columns.entries()) {
      const columnDefinitionId = generateId();
      await typed.insert(schema.columnDefinitions).values({
        ...base(now),
        id: columnDefinitionId,
        organizationId: orgId,
        key: `${key}_${i}`,
        label: key,
        type,
        description: null,
        validationPattern: null,
        validationMessage: null,
        canonicalFormat: null,
        system: false,
      } as never);
      const mappingId = generateId();
      mappingIdByKey.set(key, mappingId);
      await typed.insert(schema.fieldMappings).values({
        ...base(now + i),
        id: mappingId,
        organizationId: orgId,
        connectorEntityId: entityId,
        columnDefinitionId,
        sourceField: key,
        isPrimaryKey: false,
        normalizedKey: key,
        required: false,
        defaultValue: null,
        format: null,
        enumValues: null,
        refNormalizedKey: null,
        refEntityKey: null,
      } as never);
    }
    await reconciler.reconcileEntity(parcelsEntityId, db);
    await reconciler.reconcileEntity(secretsEntityId, db);

    // Every wide-table row hangs off an `entity_records` row (FK).
    const record = async (entityId: string, org: string, sourceId: string) => {
      const id = generateId();
      await typed.insert(schema.entityRecords).values({
        ...base(now),
        id,
        organizationId: org,
        connectorEntityId: entityId,
        sourceId,
        isValid: true,
        validationErrors: null,
        normalizedData: {},
        syncedAt: now,
        data: {},
        checksum: `checksum-${sourceId}`,
        origin: "sync",
      } as never);
      return id;
    };

    // Parcels: three live in this org (near the point, far from it, and a
    // loss-maker). A soft-deleted record has no wide row, and the table
    // refuses another org's row (#1470).
    const parcel = async (
      org: string,
      sourceId: string,
      name: string,
      amount: number,
      cost: number,
      status: string,
      lng: number
    ) =>
      sql`(${await record(parcelsEntityId, org, sourceId)}, ${org}, ${now}, true, ${sourceId}, ${name}, ${amount}, ${cost}, ${JSON.stringify({ status })}::jsonb, ST_SetSRID(ST_MakePoint(${lng}, 0), 4326))`;
    await typed
      .update(schema.entityRecords)
      .set({ deleted: now, deletedBy: "test" } as never)
      .where(
        eq(
          schema.entityRecords.id,
          await record(parcelsEntityId, orgId, "p-deleted")
        )
      );
    await db.execute(
      sql`INSERT INTO ${sql.raw(`"er__${parcelsEntityId}"`)} ("entity_record_id", "organization_id", "synced_at", "is_valid", "source_id", "c_name", "c_amount", "c_cost", "c_payload", "c_location") VALUES ${sql.join(
        [
          await parcel(orgId, "p-near", "near", 100, 40, "active", 0.001),
          await parcel(orgId, "p-far", "far", 100, 40, "active", 5),
          await parcel(orgId, "p-loss", "loss", 10, 40, "closed", 0.001),
        ],
        sql`, `
      )}`
    );
    await db.execute(
      sql`INSERT INTO ${sql.raw(`"er__${secretsEntityId}"`)} ("entity_record_id", "organization_id", "synced_at", "is_valid", "source_id", "c_secret") VALUES (${await record(secretsEntityId, orgId, "s-1")}, ${orgId}, ${now}, true, ${"s-1"}, ${"top secret"})`
    );

    parcelsViewId = await attachCuratedView(typed, {
      stationId,
      organizationId: orgId,
      connectorEntityId: parcelsEntityId,
      key: "parcels_view",
      label: "Parcels",
      createdBy: userId,
      grantToUserId: userId,
    });
  });

  afterEach(async () => {
    for (const id of [parcelsEntityId, secretsEntityId]) {
      try {
        await reconciler.dropTable(id, db);
      } catch {
        /* ignore */
      }
    }
    singletonStatementCache.clear();
    await connection.end();
  });

  async function setFilterSql(filterSql: string, keys: string[]) {
    await (db as Db)
      .update(schema.curatedViews)
      .set({
        filter: null,
        filterSql,
        filterSqlKeys: keys,
        updated: Date.now(),
      })
      .where(eq(schema.curatedViews.id, parcelsViewId));
  }

  async function project(keys: string[]) {
    const now = Date.now();
    await (db as Db).insert(schema.curatedViewFieldMappings).values(
      keys.map((key) => ({
        ...base(now),
        id: generateId(),
        organizationId: orgId,
        curatedViewId: parcelsViewId,
        fieldMappingId: mappingIdByKey.get(key)!,
      })) as never
    );
  }

  async function query(sqlText: string) {
    const res = await portalSql.runSqlQuery({
      userId,
      sql: sqlText,
      stationId,
      organizationId: orgId,
    });
    return ("rows" in res ? res.rows : []) as Array<Record<string, unknown>>;
  }

  /** A live parcel in the caller's org, with its wide row. */
  async function insertParcel(sourceId: string, name: string) {
    const now = Date.now();
    const id = generateId();
    await (db as Db).insert(schema.entityRecords).values({
      ...base(now),
      id,
      organizationId: orgId,
      connectorEntityId: parcelsEntityId,
      sourceId,
      isValid: true,
      validationErrors: null,
      normalizedData: {},
      syncedAt: now,
      data: {},
      checksum: `checksum-${sourceId}`,
      origin: "sync",
    } as never);
    await db.execute(
      sql`INSERT INTO ${sql.raw(`"er__${parcelsEntityId}"`)} ("entity_record_id", "organization_id", "synced_at", "is_valid", "source_id", "c_name", "c_amount", "c_cost") VALUES (${id}, ${orgId}, ${now}, true, ${sourceId}, ${name}, 100, 40)`
    );
    return id;
  }

  /** Open a session on a hand-built build and run `probe` as the reader. */
  async function probeRole(
    build: Parameters<typeof openSqlSession>[1],
    probe: string
  ): Promise<{ degraded: ReadonlySet<string>; rows: unknown[] }> {
    await PortalSqlReaderRoleService.assertUsable();
    let captured: { degraded: ReadonlySet<string>; rows: unknown[] } | null =
      null;
    try {
      await db.transaction(async (tx) => {
        const opened = await openSqlSession(tx as never, build, {
          statementTimeoutMs: 10_000,
          timeZone: null,
          organizationId: orgId,
        });
        const rows = (await tx.execute(sql.raw(probe))) as unknown as unknown[];
        captured = { degraded: opened.degradedViewKeys, rows };
        throw new Error("__probe_done__");
      });
    } catch (err) {
      if ((err as Error).message !== "__probe_done__") throw err;
    }
    return captured!;
  }

  it("a spatial ST_DWithin filter returns exactly the near parcels", async () => {
    await setFilterSql(
      "ST_DWithin(location, ST_SetSRID(ST_MakePoint(0, 0), 4326), 0.01)",
      ["location"]
    );
    const rows = await query(
      `SELECT "c_name" FROM parcels_view ORDER BY "c_name"`
    );
    expect(rows.map((r) => r.c_name)).toEqual(["loss", "near"]);
  });

  it("a JSON-path and column-vs-column filter returns exactly the matching parcels", async () => {
    await setFilterSql("payload->>'status' = 'active' AND amount > cost", [
      "amount",
      "cost",
      "payload",
    ]);
    const rows = await query(
      `SELECT "c_name" FROM parcels_view ORDER BY "c_name"`
    );
    expect(rows.map((r) => r.c_name)).toEqual(["far", "near"]);
  });

  it("returns only the projected columns, even when the filter reads others", async () => {
    await project(["name"]);
    await setFilterSql("amount > cost", ["amount", "cost"]);
    const rows = await query(`SELECT * FROM parcels_view ORDER BY "c_name"`);
    expect(rows.map((r) => r.c_name)).toEqual(["far", "near"]);
    expect(Object.keys(rows[0]!).sort()).toEqual(
      ["_connector_entity_id", "_record_id", "c_name", "source_id"].sort()
    );
  });

  it("never returns another org's or a soft-deleted row", async () => {
    // Another org's row can't enter the table at all (#1470).
    const now = Date.now();
    const otherId = generateId();
    await (db as Db).insert(schema.entityRecords).values({
      ...base(now),
      id: otherId,
      organizationId: otherOrgId,
      connectorEntityId: parcelsEntityId,
      sourceId: "p-other",
      isValid: true,
      validationErrors: null,
      normalizedData: {},
      syncedAt: now,
      data: {},
      checksum: "checksum-p-other",
      origin: "sync",
    } as never);
    await expect(
      db.execute(
        sql`INSERT INTO ${sql.raw(`"er__${parcelsEntityId}"`)} ("entity_record_id", "organization_id", "synced_at", "is_valid", "source_id", "c_name", "c_amount") VALUES (${otherId}, ${otherOrgId}, ${now}, true, ${"p-other"}, ${"other-org"}, 100)`
      )
    ).rejects.toMatchObject({ cause: { code: "23514" } });
    await setFilterSql("amount > 0", ["amount"]);
    const rows = await query(`SELECT "c_name" FROM parcels_view`);
    const names = rows.map((r) => r.c_name);
    expect(names).not.toContain("other-org");
    expect(names).not.toContain("deleted");
    expect(names).toHaveLength(3);
  });

  // #1470: a wide table holds its own entity's organization's rows, so a
  // view is read only while its entity is in the view's organization.
  it("serves no view whose entity belongs to another organization", async () => {
    await db.execute(
      sql`UPDATE "connector_entities" SET "organization_id" = ${otherOrgId} WHERE "id" = ${secretsEntityId}`
    );
    await db.execute(
      sql`UPDATE "curated_views" SET "connector_entity_id" = ${secretsEntityId} WHERE "id" = ${parcelsViewId}`
    );
    await expect(query(`SELECT * FROM parcels_view`)).rejects.toMatchObject({
      code: ApiCode.PORTAL_SQL_FORBIDDEN,
    });
    expect(
      await portalSql.queryCuratedViewRecords(parcelsViewId, orgId, userId, {
        limit: 10,
        offset: 0,
      })
    ).toBeNull();
  });

  it("the filter check, preview and JSON key sample refuse an entity in another organization", async () => {
    await db.execute(
      sql`UPDATE "connector_entities" SET "organization_id" = ${otherOrgId} WHERE "id" = ${secretsEntityId}`
    );
    const draft = { connectorEntityId: secretsEntityId, filterSql: "true" };
    const notFound = {
      status: 404,
      code: ApiCode.CONNECTOR_ENTITY_NOT_FOUND,
    };
    await expect(
      portalSql.dryRunViewFilterSql(draft, orgId, db)
    ).rejects.toMatchObject(notFound);
    await expect(
      portalSql.previewViewFilterSql(draft, orgId, db)
    ).rejects.toMatchObject(notFound);
    await expect(
      portalSql.sampleJsonKeys(secretsEntityId, orgId, ["secret"], {}, db)
    ).rejects.toMatchObject(notFound);
  });

  it("a station that has another organization's view attached serves nothing from it, and says so in the log", async () => {
    const foreignViewId = await attachCuratedView(db as Db, {
      stationId,
      organizationId: orgId,
      connectorEntityId: secretsEntityId,
      key: "foreign_view",
      label: "Foreign",
      createdBy: userId,
      grantToUserId: userId,
    });
    await db.execute(
      sql`UPDATE "connector_entities" SET "organization_id" = ${otherOrgId} WHERE "id" = ${secretsEntityId}`
    );
    await db.execute(
      sql`UPDATE "curated_views" SET "organization_id" = ${otherOrgId} WHERE "id" = ${foreignViewId}`
    );
    const logged: unknown[] = [];
    const child = logger.child.bind(logger);
    const spy = jest.spyOn(logger, "child").mockImplementation(((
      ...args: Parameters<typeof logger.child>
    ) => {
      const c = child(...args);
      const error = c.error.bind(c);
      c.error = ((obj: unknown, ...rest: unknown[]) => {
        logged.push(obj);
        return (error as (...a: unknown[]) => void)(obj, ...rest);
      }) as typeof c.error;
      return c;
    }) as typeof logger.child);
    try {
      await expect(query(`SELECT * FROM foreign_view`)).rejects.toMatchObject({
        code: ApiCode.PORTAL_SQL_FORBIDDEN,
      });
    } finally {
      spy.mockRestore();
    }
    expect(logged).toContainEqual(
      expect.objectContaining({
        event: "portal-sql.view-entity-org-mismatch",
        viewId: foreignViewId,
      })
    );
  });

  it("agent SQL can't read the source view by name", async () => {
    await setFilterSql("amount > cost", ["amount", "cost"]);
    const build = await portalSql.resolveViewsForSession(
      stationScope(stationId),
      orgId,
      userPrincipal(userId),
      db
    );
    const source = build.guardedViews?.[0]?.sourceGrants[0]?.relation;
    expect(source).toMatch(/^__src_/);
    await expect(query(`SELECT * FROM "${source}"`)).rejects.toMatchObject({
      code: ApiCode.PORTAL_SQL_FORBIDDEN,
    });
  });

  it("a source-view name never collides with a curated view key in the session", async () => {
    await setFilterSql("amount > cost", ["amount", "cost"]);
    await attachCuratedView(db as Db, {
      stationId,
      organizationId: orgId,
      connectorEntityId: parcelsEntityId,
      key: "__src_0",
      label: "Squatter",
      createdBy: userId,
      grantToUserId: userId,
    });
    const build = await portalSql.resolveViewsForSession(
      stationScope(stationId),
      orgId,
      userPrincipal(userId),
      db
    );
    expect(build.guardedViews?.[0]?.sourceGrants[0]?.relation).not.toBe(
      "__src_0"
    );
    // The squatter is the plain, unfiltered view it claims to be.
    expect(await query(`SELECT "c_name" FROM "__src_0"`)).toHaveLength(3);
    expect(await query(`SELECT "c_name" FROM parcels_view`)).toHaveLength(2);
  });

  it("a stored filter whose types no longer fit degrades only its own view", async () => {
    // Valid to the static gate (name is a key) but a type error for Postgres,
    // as after a referenced column changed type.
    await setFilterSql("name > 5", ["name"]);
    await attachCuratedView(db as Db, {
      stationId,
      organizationId: orgId,
      connectorEntityId: secretsEntityId,
      key: "secrets_view",
      label: "Secrets",
      createdBy: userId,
      grantToUserId: userId,
    });
    expect(await query(`SELECT * FROM parcels_view`)).toEqual([]);
    expect(await query(`SELECT "c_secret" FROM secrets_view`)).toEqual([
      { c_secret: "top secret" },
    ]);
  });

  it("re-keys the scope hash when the SQL filter changes", async () => {
    await setFilterSql("amount > cost", ["amount", "cost"]);
    const before = resolveScopeHash(
      await portalSql.resolveViewsForSession(
        stationScope(stationId),
        orgId,
        userPrincipal(userId),
        db
      )
    );
    await setFilterSql("amount < cost", ["amount", "cost"]);
    const after = resolveScopeHash(
      await portalSql.resolveViewsForSession(
        stationScope(stationId),
        orgId,
        userPrincipal(userId),
        db
      )
    );
    expect(after).not.toBe(before);
  });

  // #1419: Postgres orders conditions by cost, so a cheap one from the
  // caller could run before the view's own filter and fail on a row that
  // filter hides, which says something about the row. `loss` is the hidden
  // row here, and the only one with a zero amount.
  describe("a caller's condition never runs on a row the view hides (#1419)", () => {
    /** Hides `loss`, and costs more than any condition below. */
    const FORM_FILTER: FilterGroup = {
      combinator: "or",
      conditions: ["near", "far", "x1", "x2", "x3", "x4", "x5", "x6"].map(
        (value) => ({ field: "name", operator: "eq" as const, value })
      ),
    };
    const SQL_FILTER = ["near", "far", "x1", "x2", "x3", "x4", "x5", "x6"]
      .map((name) => `name = '${name}'`)
      .join(" OR ");

    beforeEach(async () => {
      await db.execute(
        sql`UPDATE ${sql.raw(`"er__${parcelsEntityId}"`)} SET "c_amount" = 0 WHERE "c_name" = 'loss'`
      );
    });

    async function setFormFilter(filter: FilterGroup, viewId = parcelsViewId) {
      await (db as Db)
        .update(schema.curatedViews)
        .set({ filter, filterSql: null, filterSqlKeys: [] } as never)
        .where(eq(schema.curatedViews.id, viewId));
    }

    const PROBES: Array<[string, string]> = [
      ["a division", `1 / "c_amount" > 0`],
      ["a function outside its domain", `SQRT("c_amount" - 1) > 0`],
      ["a LIKE with a dangling escape", `"c_name" NOT LIKE 'los\\'`],
    ];

    it.each(PROBES)("%s, under a form-built filter", async (_label, probe) => {
      await setFormFilter(FORM_FILTER);
      const rows = await query(
        `SELECT "c_name" FROM parcels_view WHERE ${probe} ORDER BY "c_name"`
      );
      expect(rows.map((r) => r.c_name)).toEqual(["far", "near"]);
    });

    it.each(PROBES)("%s, under a SQL filter", async (_label, probe) => {
      await setFilterSql(SQL_FILTER, ["name"]);
      const rows = await query(
        `SELECT "c_name" FROM parcels_view WHERE ${probe} ORDER BY "c_name"`
      );
      expect(rows.map((r) => r.c_name)).toEqual(["far", "near"]);
    });

    it.each([
      ["form-built", false],
      ["SQL", true],
    ])(
      "a division, over a pinned view composed with a %s base filter",
      async (_label, baseIsSql) => {
        const pinnedViewId = await attachCuratedView(db as Db, {
          stationId,
          organizationId: orgId,
          connectorEntityId: parcelsEntityId,
          key: "pinned_view",
          label: "Pinned",
          createdBy: userId,
          grantToUserId: userId,
        });
        if (baseIsSql) await setFilterSql(SQL_FILTER, ["name"]);
        else await setFormFilter(FORM_FILTER);
        const res = await portalSql.runSqlQuery({
          userId,
          sql: `SELECT "c_name" FROM source WHERE 1 / "c_amount" > 0 ORDER BY "c_name"`,
          stationId: null,
          organizationId: orgId,
          session: {
            source: {
              source: { kind: "curated_view", curatedViewId: pinnedViewId },
              base: { kind: "curated_view", curatedViewId: parcelsViewId },
            },
          },
        } as never);
        expect(
          ("rows" in res ? res.rows : []).map(
            (r) => (r as Record<string, unknown>).c_name
          )
        ).toEqual(["far", "near"]);
      }
    );

    // The pinned view's filter belongs to its author, not the reader, so it
    // must not run on a row the reader's own view hides either.
    it.each([
      ["form-built", false],
      ["SQL", true],
    ])(
      "a pinned view's own SQL filter never runs on a row a %s base filter hides",
      async (_label, baseIsSql) => {
        const pinnedViewId = await attachCuratedView(db as Db, {
          stationId,
          organizationId: orgId,
          connectorEntityId: parcelsEntityId,
          key: "pinned_view",
          label: "Pinned",
          createdBy: userId,
          grantToUserId: userId,
        });
        await (db as Db)
          .update(schema.curatedViews)
          .set({
            filterSql: "100 / amount > 0",
            filterSqlKeys: ["amount"],
          } as never)
          .where(eq(schema.curatedViews.id, pinnedViewId));
        if (baseIsSql) await setFilterSql(SQL_FILTER, ["name"]);
        else await setFormFilter(FORM_FILTER);
        const res = await portalSql.runSqlQuery({
          userId,
          sql: `SELECT "c_name" FROM source ORDER BY "c_name"`,
          stationId: null,
          organizationId: orgId,
          session: {
            source: {
              source: { kind: "curated_view", curatedViewId: pinnedViewId },
              base: { kind: "curated_view", curatedViewId: parcelsViewId },
            },
          },
        } as never);
        expect(
          ("rows" in res ? res.rows : []).map(
            (r) => (r as Record<string, unknown>).c_name
          )
        ).toEqual(["far", "near"]);
      }
    );

    it.each([
      ["both have a filter and the pinned one is SQL", "SQL", true, true],
      ["the pinned filter is form-built", "form", true, false],
      ["the base has no filter", "SQL", false, false],
    ])(
      "the base gets its own barrier only when needed: %s",
      async (_label, pinnedKind, baseFiltered, expected) => {
        const pinnedViewId = await attachCuratedView(db as Db, {
          stationId,
          organizationId: orgId,
          connectorEntityId: parcelsEntityId,
          key: "pinned_view",
          label: "Pinned",
          createdBy: userId,
          grantToUserId: userId,
        });
        if (pinnedKind === "form") {
          await setFormFilter(FORM_FILTER, pinnedViewId);
        } else {
          await (db as Db)
            .update(schema.curatedViews)
            .set({
              filterSql: "amount > 50",
              filterSqlKeys: ["amount"],
            } as never)
            .where(eq(schema.curatedViews.id, pinnedViewId));
        }
        if (baseFiltered) await setFilterSql(SQL_FILTER, ["name"]);
        const scope = {
          source: { kind: "curated_view", curatedViewId: pinnedViewId },
          base: { kind: "curated_view", curatedViewId: parcelsViewId },
        } as const;
        const build = await portalSql.resolveViewsForSession(
          { kind: "source", ...scope },
          orgId,
          userPrincipal(userId),
          db
        );
        const guarded = build.guardedViews![0]!;
        expect(guarded.sourceGrants).toHaveLength(expected ? 2 : 1);
        expect(
          guarded.statements.filter((s) => s.includes("security_barrier"))
        ).toHaveLength(expected ? 2 : 1);
        const res = await portalSql.runSqlQuery({
          userId,
          sql: `SELECT "c_name" FROM source ORDER BY "c_name"`,
          stationId: null,
          organizationId: orgId,
          session: { source: scope },
        } as never);
        expect(
          ("rows" in res ? res.rows : []).map(
            (r) => (r as Record<string, unknown>).c_name
          )
        ).toEqual(["far", "near"]);
      }
    );

    it("puts a barrier on every filtered view and the meta views, and none on an unfiltered view", async () => {
      const ddlFor = async () => {
        const build = await portalSql.resolveViewsForSession(
          stationScope(stationId),
          orgId,
          userPrincipal(userId),
          db
        );
        const all = [
          ...build.views,
          ...(build.guardedViews ?? []).flatMap((g) => g.statements),
        ];
        return (name: string) =>
          all.find((d) => d.startsWith(`CREATE TEMP VIEW "${name}"`))!;
      };
      let ddl = await ddlFor();
      // An unfiltered view hides no row (#1470): no condition, no barrier.
      expect(ddl("parcels_view")).not.toContain("security_barrier");
      expect(ddl("parcels_view")).not.toMatch(/\bWHERE\b/);
      expect(ddl("_meta_entities")).toContain("security_barrier = true");
      expect(ddl("_meta_columns")).toContain("security_barrier = true");
      await setFormFilter(FORM_FILTER);
      ddl = await ddlFor();
      expect(ddl("parcels_view")).toContain("security_barrier = true");
      await setFilterSql(SQL_FILTER, ["name"]);
      ddl = await ddlFor();
      expect(ddl("parcels_view")).toMatch(
        /security_invoker = true, security_barrier = true/
      );
    });

    /** Run `fn`, recording the statements its sessions ran and the views
     *  whose barrier they lifted, in order. */
    async function recordingSession<T>(fn: () => Promise<T>) {
      const { db: appDb } = await import("../../../db/client.js");
      const statements: string[] = [];
      const original = appDb.transaction.bind(appDb);
      const spy = jest.spyOn(appDb, "transaction").mockImplementation(((
        run: (tx: unknown) => unknown,
        cfg?: never
      ) =>
        original(async (tx) => {
          const exec = tx.execute.bind(tx);
          (tx as { execute: unknown }).execute = (q: unknown) => {
            statements.push(JSON.stringify(q));
            return exec(q as never);
          };
          return run(tx);
        }, cfg)) as never);
      try {
        const result = await fn();
        const lifted = statements.flatMap((s) => {
          const m = /pg_temp\.\\"([^"\\]+)\\" RESET \(security_barrier\)/.exec(
            s
          );
          return m ? [m[1]!] : [];
        });
        return { result, statements, lifted };
      } finally {
        spy.mockRestore();
      }
    }

    // #1470: a join of two views on one spatial condition can't fail on a
    // row, so once the spatial check has passed it runs without the views'
    // barriers and its condition can use the views' spatial index. A view's
    // filter still decides which rows it shows.
    describe("a spatial join of views (#1470)", () => {
      let otherViewId: string;

      beforeEach(async () => {
        otherViewId = await attachCuratedView(db as Db, {
          stationId,
          organizationId: orgId,
          connectorEntityId: parcelsEntityId,
          key: "parcels_b",
          label: "Parcels B",
          createdBy: userId,
          grantToUserId: userId,
        });
        await expect(
          SpatialPredicateCheckService.checkAtBoot()
        ).resolves.toMatchObject({ ok: true });
      });

      afterEach(() => SpatialPredicateCheckService.resetForTests());

      const pairs = (rows: Array<Record<string, unknown>>) =>
        rows.map((r) => `${r.a_name}-${r.b_name}`).sort();

      async function run(sqlText: string) {
        const { result, lifted } = await recordingSession(() =>
          portalSql.runSqlQuery({
            userId,
            sql: sqlText,
            stationId,
            organizationId: orgId,
          })
        );
        return {
          rows: ("rows" in result ? result.rows : []) as Array<
            Record<string, unknown>
          >,
          lifted: [...lifted].sort(),
        };
      }

      const JOINS: Array<[string, string]> = [
        [
          "ST_Intersects",
          `SELECT a."c_name" AS a_name, b."c_name" AS b_name FROM parcels_view a JOIN parcels_b b ON ST_Intersects(a."c_location", b."c_location")`,
        ],
        [
          "ST_DWithin",
          `SELECT a."c_name" AS a_name, b."c_name" AS b_name FROM parcels_view a JOIN parcels_b b ON ST_DWithin(a."c_location", b."c_location", 0.01)`,
        ],
      ];

      it.each(JOINS)(
        "an %s join of two filtered views returns only rows both show, and lifts both",
        async (_label, joinSql) => {
          await setFormFilter(FORM_FILTER);
          await setFormFilter(FORM_FILTER, otherViewId);
          const { rows, lifted } = await run(joinSql);
          expect(pairs(rows)).toEqual(["far-far", "near-near"]);
          expect(lifted).toEqual(["parcels_b", "parcels_view"]);
        }
      );

      /** The constraint holding `suffix` on the parcels geometry column. */
      async function shapeCheck(suffix: string): Promise<string> {
        const rows = (await db.execute(
          sql`SELECT k.conname AS name FROM pg_constraint k
              WHERE k.conrelid = ${`"er__${parcelsEntityId}"`}::regclass
                AND k.contype = 'c' AND k.conname LIKE ${`%${suffix}`}`
        )) as unknown as Array<{ name: string }>;
        expect(rows).toHaveLength(1);
        return rows[0]!.name;
      }

      it.each(["_finite", "_kind"])(
        "a spatial join keeps every barrier while a table it reads has a geometry column without its %s check, and still hides the row",
        async (suffix) => {
          await setFormFilter(FORM_FILTER);
          await setFormFilter(FORM_FILTER, otherViewId);
          await db.execute(
            sql.raw(
              `ALTER TABLE "er__${parcelsEntityId}" DROP CONSTRAINT "${await shapeCheck(suffix)}"`
            )
          );
          const { rows, lifted } = await run(JOINS[0]![1]);
          expect(pairs(rows)).toEqual(["far-far", "near-near"]);
          expect(lifted).toEqual([]);
        }
      );

      it("a spatial join keeps every barrier while a shape check has the right name but a weaker rule", async () => {
        await setFormFilter(FORM_FILTER);
        await setFormFilter(FORM_FILTER, otherViewId);
        const name = await shapeCheck("_kind");
        const table = `"er__${parcelsEntityId}"`;
        await db.execute(
          sql.raw(`ALTER TABLE ${table} DROP CONSTRAINT "${name}"`)
        );
        await db.execute(
          sql.raw(
            `ALTER TABLE ${table} ADD CONSTRAINT "${name}" CHECK (ST_IsEmpty("c_location") OR TRUE) NOT VALID`
          )
        );
        const { rows, lifted } = await run(JOINS[0]![1]);
        expect(pairs(rows)).toEqual(["far-far", "near-near"]);
        expect(lifted).toEqual([]);
      });

      it("a spatial join lifts its barriers again once reconciling restores a table's shape checks", async () => {
        await setFormFilter(FORM_FILTER);
        await setFormFilter(FORM_FILTER, otherViewId);
        await db.execute(
          sql.raw(
            `ALTER TABLE "er__${parcelsEntityId}" DROP CONSTRAINT "${await shapeCheck("_kind")}"`
          )
        );
        expect((await run(JOINS[0]![1])).lifted).toEqual([]);
        await reconciler.reconcileEntity(parcelsEntityId, db);
        const { rows, lifted } = await run(JOINS[0]![1]);
        expect(pairs(rows)).toEqual(["far-far", "near-near"]);
        expect(lifted).toEqual(["parcels_b", "parcels_view"]);
      });

      it("a spatial join sees a shape check removed after an earlier join, on its next statement", async () => {
        await setFormFilter(FORM_FILTER);
        await setFormFilter(FORM_FILTER, otherViewId);
        expect((await run(JOINS[0]![1])).lifted).toEqual([
          "parcels_b",
          "parcels_view",
        ]);
        await db.execute(
          sql.raw(
            `ALTER TABLE "er__${parcelsEntityId}" DROP CONSTRAINT "${await shapeCheck("_kind")}"`
          )
        );
        const { rows, lifted } = await run(JOINS[0]![1]);
        expect(pairs(rows)).toEqual(["far-far", "near-near"]);
        expect(lifted).toEqual([]);
      });

      it("concurrent shape checks return promptly while another transaction holds a table they read locked", async () => {
        let release!: () => void;
        const released = new Promise<void>((r) => (release = r));
        let locked!: () => void;
        const isLocked = new Promise<void>((r) => (locked = r));
        const holder = db.transaction(async (t) => {
          await t.execute(
            sql.raw(
              `LOCK TABLE "er__${parcelsEntityId}" IN ACCESS EXCLUSIVE MODE`
            )
          );
          locked();
          await released;
        });
        await isLocked;
        const check = () =>
          db.transaction((t) =>
            ShapeCheckGuard.tablesHeld([parcelsEntityId], t)
          );
        let timer: ReturnType<typeof setTimeout> | undefined;
        const timedOut = new Promise<string>((r) => {
          timer = setTimeout(() => r("timed out"), 5000);
        });
        try {
          const verdicts = await Promise.race([
            Promise.all([check(), check()]),
            timedOut,
          ]);
          expect(verdicts).toEqual([true, true]);
        } finally {
          clearTimeout(timer);
          release();
          await holder;
        }
      });

      it("a shape check that can't be read keeps the barriers, and is logged once", async () => {
        const failing = {
          transaction: async () => {
            throw new Error("unreachable");
          },
        } as unknown as Parameters<typeof ShapeCheckGuard.tablesHeld>[1];
        const logged: Array<{ event?: string }> = [];
        const child = logger.child.bind(logger);
        const spy = jest.spyOn(logger, "child").mockImplementation(((
          ...args: Parameters<typeof logger.child>
        ) => {
          const c = child(...args);
          for (const level of ["warn", "error"] as const) {
            const original = c[level].bind(c);
            c[level] = ((obj: unknown, ...rest: unknown[]) => {
              logged.push(obj as { event?: string });
              return (original as (...a: unknown[]) => void)(obj, ...rest);
            }) as (typeof c)[typeof level];
          }
          return c;
        }) as typeof logger.child);
        try {
          expect(
            await ShapeCheckGuard.tablesHeld([parcelsEntityId], failing)
          ).toBe(false);
          expect(
            await ShapeCheckGuard.tablesHeld([parcelsEntityId], failing)
          ).toBe(false);
        } finally {
          spy.mockRestore();
        }
        expect(
          logged.filter((l) => l.event === "wide-table.shape-guard-unreadable")
        ).toHaveLength(1);
      });

      it("lifts nothing until the spatial check has passed", async () => {
        await setFormFilter(FORM_FILTER);
        await setFormFilter(FORM_FILTER, otherViewId);
        SpatialPredicateCheckService.resetForTests();
        const { rows, lifted } = await run(JOINS[0]![1]);
        expect(pairs(rows)).toEqual(["far-far", "near-near"]);
        expect(lifted).toEqual([]);
      });

      it.each([
        [
          "a shape from text",
          `ST_GeomFromText('POINT(0.001 0)', 4326)`,
          [] as string[],
        ],
        [
          "an EWKT shape",
          `'SRID=4326;POINT(0.001 0)'::geometry`,
          [] as string[],
        ],
        [
          "a point built from numbers",
          `ST_SetSRID(ST_MakePoint(0.001, 0), 4326)`,
          ["parcels_view"],
        ],
      ])(
        "a match against %s lifts the filtered view only when its shape is built from numbers, and still hides the row",
        async (_label, shape, expected) => {
          await setFilterSql(SQL_FILTER, ["name"]);
          const { rows, lifted } = await run(
            `SELECT "c_name" FROM parcels_view WHERE ST_Intersects("c_location", ${shape})`
          );
          expect(rows.map((r) => r.c_name)).toEqual(["near"]);
          expect(lifted).toEqual(expected);
        }
      );

      it("a join of a filtered and an unfiltered view lifts the filtered one", async () => {
        await setFormFilter(FORM_FILTER);
        const { rows, lifted } = await run(JOINS[0]![1]);
        expect(pairs(rows)).toEqual(["far-far", "near-loss", "near-near"]);
        expect(lifted).toEqual(["parcels_view"]);
      });

      it("a join whose condition can fail on a row keeps every barrier, and still hides the row", async () => {
        await setFormFilter(FORM_FILTER);
        await setFormFilter(FORM_FILTER, otherViewId);
        const { rows, lifted } = await run(
          `${JOINS[0]![1]} WHERE 1 / a."c_amount" > 0 AND 1 / b."c_amount" > 0`
        );
        expect(pairs(rows)).toEqual(["far-far", "near-near"]);
        expect(lifted).toEqual([]);
      });

      it("estimating a join lifts the same views as running it", async () => {
        await setFormFilter(FORM_FILTER);
        await setFilterSql(SQL_FILTER, ["name"]);
        await setFormFilter(FORM_FILTER, otherViewId);
        const ran = await run(JOINS[0]![1]);
        const { lifted } = await recordingSession(() =>
          portalSql.explainSqlQuery({
            userId,
            sql: JOINS[0]![1],
            stationId,
            organizationId: orgId,
          })
        );
        expect(ran.lifted).toEqual(["parcels_b", "parcels_view"]);
        expect([...lifted].sort()).toEqual(ran.lifted);
      });

      it("a re-read of a result through a reader's sort lifts nothing", async () => {
        await setFormFilter(FORM_FILTER);
        await setFormFilter(FORM_FILTER, otherViewId);
        const { result, lifted } = await recordingSession(() =>
          portalSql.runSqlQuery({
            userId,
            sql: JOINS[0]![1],
            stationId,
            organizationId: orgId,
            view: {
              view: { sort: { column: "a_name", direction: "desc" } },
              parentOrder: null,
              parentContinuable: false,
            },
          })
        );
        const rows = ("rows" in result ? result.rows : []) as Array<
          Record<string, unknown>
        >;
        expect(rows.map((r) => `${r.a_name}-${r.b_name}`)).toEqual([
          "near-near",
          "far-far",
        ]);
        expect(lifted).toEqual([]);
      });

      it("a map of a join of two filtered views lifts both, and still hides the row", async () => {
        await (db as Db)
          .insert(schema.organizationUsers)
          .values(
            createOrganizationUser(orgId, userId, { role: "member" }) as never
          );
        await setFormFilter(FORM_FILTER);
        await setFormFilter(FORM_FILTER, otherViewId);
        const pinId = generateId();
        await (db as Db).insert(schema.portalResults).values({
          ...base(Date.now()),
          id: pinId,
          organizationId: orgId,
          stationId,
          portalId: null,
          messageId: null,
          blockIndex: null,
          name: "Map",
          type: "geo",
          content: {
            spec: {
              layers: [{ kind: "points", source: { geometryColumn: "geom" } }],
              popup: { template: "{{a_name}}/{{b_name}}" },
            },
            pipeline: {
              sql: `SELECT a."c_name" AS a_name, b."c_name" AS b_name, a."c_location" AS geom FROM parcels_view a JOIN parcels_b b ON ST_Intersects(a."c_location", b."c_location")`,
              stationId,
              organizationId: orgId,
            },
            matchedCount: 2,
          },
          definerPrincipalType: "user",
          definerPrincipalId: userId,
        } as never);
        const { result, lifted } = await recordingSession(() =>
          PortalMapTileService.renderTile({
            ref: { kind: "pin", portalResultId: pinId },
            z: 0,
            x: 0,
            y: 0,
            organizationId: orgId,
            userId,
            authorizeSource: async () => true,
          })
        );
        const body =
          (result.body as Buffer | undefined)?.toString("latin1") ?? "";
        expect(result.status).toBe(200);
        expect(body).toContain("near");
        expect(body).not.toContain("loss");
        expect([...lifted].sort()).toEqual(["parcels_b", "parcels_view"]);
      });
    });

    describe("map tiles", () => {
      // A pin runs as its definer, who must be a member.
      beforeEach(async () => {
        await (db as Db)
          .insert(schema.organizationUsers)
          .values(
            createOrganizationUser(orgId, userId, { role: "member" }) as never
          );
      });

      /** Render the world tile of a map over `pipelineSql`; report the tile
       *  and the statements its session ran. */
      async function tile(pipelineSql: string) {
        const pinId = generateId();
        await (db as Db).insert(schema.portalResults).values({
          ...base(Date.now()),
          id: pinId,
          organizationId: orgId,
          stationId,
          portalId: null,
          messageId: null,
          blockIndex: null,
          name: "Map",
          type: "geo",
          content: {
            spec: {
              layers: [{ kind: "points", source: { geometryColumn: "geom" } }],
              popup: { template: "{{c_name}}" },
            },
            pipeline: { sql: pipelineSql, stationId, organizationId: orgId },
            matchedCount: 2,
          },
          definerPrincipalType: "user",
          definerPrincipalId: userId,
        } as never);
        const { result, statements, lifted } = await recordingSession(() =>
          PortalMapTileService.renderTile({
            ref: { kind: "pin", portalResultId: pinId },
            z: 0,
            x: 0,
            y: 0,
            organizationId: orgId,
            userId,
            authorizeSource: async () => true,
          })
        );
        const at = (text: string) =>
          statements.findIndex((s) => s.includes(text));
        return {
          status: result.status,
          body: (result.body as Buffer | undefined)?.toString("latin1") ?? "",
          liftedAt: at("RESET (security_barrier)"),
          lifted,
          // The last: the reader role's first-use probe also switches to it.
          roleAt: statements
            .map((s) => s.includes("SET LOCAL ROLE"))
            .lastIndexOf(true),
        };
      }

      const useFilter = {
        form: () => setFormFilter(FORM_FILTER),
        SQL: () => setFilterSql(SQL_FILTER, ["name"]),
      };

      it.each(["form", "SQL"] as const)(
        "a plain map over a %s-filtered view lifts the barrier before the reader role, and still hides the row",
        async (kind) => {
          await useFilter[kind]();
          const { status, body, liftedAt, roleAt } = await tile(
            `SELECT _q.*, _q."c_location" AS geom FROM (\nSELECT "c_name", "c_location" FROM parcels_view WHERE "c_cost" > 1\n) _q`
          );
          expect(status).toBe(200);
          expect(body).toContain("near");
          expect(body).toContain("far");
          expect(body).not.toContain("loss");
          expect(liftedAt).toBeGreaterThan(-1);
          expect(roleAt).toBeGreaterThan(liftedAt);
        }
      );

      it.each(["form", "SQL"] as const)(
        "a map whose SQL can fail on a row keeps the barrier over a %s-filtered view",
        async (kind) => {
          await useFilter[kind]();
          const { status, body, liftedAt } = await tile(
            `SELECT "c_name", "c_location" AS geom FROM parcels_view WHERE 1 / "c_amount" > 0`
          );
          expect(status).toBe(200);
          expect(body).toContain("near");
          expect(body).not.toContain("loss");
          expect(liftedAt).toBe(-1);
        }
      );

      it("a map of a text column keeps the barrier, so a hidden value is never parsed as a shape", async () => {
        await setFormFilter({
          combinator: "or",
          conditions: [50, 60, 70, 80, 90, 95].map((value) => ({
            field: "amount",
            operator: "gt" as const,
            value,
          })),
        });
        await db.execute(
          sql`UPDATE ${sql.raw(`"er__${parcelsEntityId}"`)} SET "c_name" = 'SRID=4326;POINT(1 1)' WHERE "c_name" <> 'loss'`
        );
        const { status, liftedAt } = await tile(
          `SELECT "c_name", "c_name" AS geom FROM parcels_view`
        );
        expect(status).toBe(200);
        expect(liftedAt).toBe(-1);
      });

      it.each([
        [
          "a plain map",
          `SELECT "c_name", "c_location" AS geom FROM parcels_view`,
        ],
        [
          "a map with a LIKE",
          `SELECT "c_name", "c_location" AS geom FROM parcels_view WHERE "c_name" ILIKE '%o%'`,
        ],
      ])(
        "%s over an unfiltered view reads it with no barrier to lift",
        async (_label, pipelineSql) => {
          const { status, body, liftedAt } = await tile(pipelineSql);
          expect(status).toBe(200);
          expect(body).toContain("loss");
          expect(body).not.toContain("deleted");
          expect(liftedAt).toBe(-1);
        }
      );
    });

    // The records page's session view has no barrier, so its indexes still
    // serve search and paging. That is safe only while no condition the
    // server writes there can fail on a row.
    it("no records-page filter operator or search fails on a hidden row", async () => {
      await setFormFilter(FORM_FILTER);
      await db.execute(
        sql`UPDATE ${sql.raw(`"er__${parcelsEntityId}"`)} SET "c_sold" = '2026-01-01', "c_seen" = 'infinity', "c_active" = true, "c_links" = ARRAY['a\\', NULL]`
      );
      const typeByKey = {
        name: "string",
        amount: "number",
        payload: "json",
        sold: "date",
        seen: "datetime",
        active: "boolean",
        links: "reference-array",
      };
      const values: Record<string, unknown[]> = {
        string: ["\\", "%", "a\\", "los"],
        number: [0, "0", 1e300],
        json: ["\\", "active"],
        date: ["2026-01-01"],
        datetime: ["2026-01-01T00:00:00Z"],
        boolean: [true, false],
        "reference-array": ["a\\", "{"],
      };
      const filterOf = (field: string, operator: string, value: unknown) =>
        Buffer.from(
          JSON.stringify({
            combinator: "and",
            conditions: [{ field, operator, value }],
          })
        ).toString("base64");
      let ran = 0;
      for (const [field, type] of Object.entries(typeByKey)) {
        for (const operator of OPERATORS_BY_COLUMN_TYPE[
          type as keyof typeof OPERATORS_BY_COLUMN_TYPE
        ]) {
          for (const value of values[type]!) {
            const result = await portalSql.queryCuratedViewRecords(
              parcelsViewId,
              orgId,
              userId,
              {
                limit: 10,
                offset: 0,
                filters: filterOf(
                  field,
                  operator,
                  operator === "between"
                    ? [String(value), String(value)]
                    : value
                ),
              }
            );
            expect(result!.records.map((r) => r.name)).not.toContain("loss");
            ran += 1;
          }
        }
      }
      expect(ran).toBeGreaterThan(40);
      for (const search of ["los\\", "%", "\\"]) {
        const result = await portalSql.queryCuratedViewRecords(
          parcelsViewId,
          orgId,
          userId,
          { limit: 10, offset: 0, search }
        );
        expect(result!.records).toEqual([]);
      }
    });
  });

  // A condition that can fail on some text never fails because of the text
  // of a row a view's filter hides (#1469). A deleted record has no wide row
  // (#1470), so the rows a filter hides are the ones left to protect.
  describe("a row a view's filter hides never affects a caller's query (#1469)", () => {
    /** Fails on any text starting `acme secret`, and only on such text. */
    const PROBE = `SELECT "c_name" FROM parcels_view WHERE "c_name" ILIKE 'acme secret\\'`;
    /** Shows near, far and loss; hides the `acme secret` row. */
    const SQL_FILTER = `name IN ('near', 'far', 'loss')`;
    const FORM_FILTER: FilterGroup = {
      combinator: "or",
      conditions: ["near", "far", "loss"].map((value) => ({
        field: "name",
        operator: "eq" as const,
        value,
      })),
    };
    const useFilter = {
      form: () =>
        (db as Db)
          .update(schema.curatedViews)
          .set({
            filter: FORM_FILTER,
            filterSql: null,
            filterSqlKeys: [],
          } as never)
          .where(eq(schema.curatedViews.id, parcelsViewId)),
      SQL: () => setFilterSql(SQL_FILTER, ["name"]),
    };

    beforeEach(async () => {
      await insertParcel("p-secret", "acme secret x");
      await db.execute(sql`ANALYZE ${sql.raw(`"er__${parcelsEntityId}"`)}`);
    });

    const build = () =>
      portalSql.resolveViewsForSession(
        stationScope(stationId),
        orgId,
        userPrincipal(userId),
        db
      );

    it.each(["form", "SQL"] as const)(
      "a %s-filtered view answers a failing text condition with its rows",
      async (kind) => {
        await useFilter[kind]();
        const { rows } = await probeRole(await build(), PROBE);
        expect(rows).toEqual([]);
      }
    );

    it("a filtered view answers it the same with a different table setup", async () => {
      await useFilter.form();
      await db.execute(
        sql.raw(`DROP INDEX "${trgmIndexName(parcelsEntityId, "c_name")}"`)
      );
      const { rows } = await probeRole(await build(), PROBE);
      expect(rows).toEqual([]);
    });

    it("the SQL tool answers it with no error", async () => {
      await useFilter.SQL();
      const res = await portalSql.runSqlQuery({
        userId,
        sql: PROBE,
        stationId,
        organizationId: orgId,
      });
      expect("rows" in res).toBe(true);
      expect("rows" in res ? res.rows : null).toEqual([]);
    });

    it("the records page searches past a hidden row's matching text", async () => {
      await useFilter.SQL();
      const result = await portalSql.queryCuratedViewRecords(
        parcelsViewId,
        orgId,
        userId,
        { limit: 10, offset: 0, search: "acme secret\\" }
      );
      expect(result!.total).toBe(0);
      expect(result!.records).toEqual([]);
    });

    /** The source view's DDL in a session's build: the wide table under a
     *  SQL-filtered view. */
    const sourceDdl = (built: Awaited<ReturnType<typeof build>>) =>
      built
        .guardedViews!.flatMap((g) => g.statements)
        .find((d) => d.startsWith(`CREATE TEMP VIEW "__src`))!;

    it.each(["amount / 1 > 0", "name ILIKE '%near%'"])(
      "a SQL-filtered view's source reads the table with no condition and no barrier: %s",
      async (filterSql) => {
        await setFilterSql(filterSql, [filterSql.split(" ")[0]!]);
        const ddl = sourceDdl(await build());
        expect(ddl).not.toContain("security_barrier");
        expect(ddl).not.toMatch(/\bWHERE\b/);
      }
    );

    it("a SQL filter that can't fail on a row runs in the table's own scan, where its text index can serve it", async () => {
      await setFilterSql("name ILIKE '%near%'", ["name"]);
      const built = await build();
      await PortalSqlReaderRoleService.assertUsable();
      let plan = "";
      try {
        await db.transaction(async (tx) => {
          await openSqlSession(tx as never, built, {
            statementTimeoutMs: 10_000,
            timeZone: null,
            organizationId: orgId,
          });
          const rows = (await tx.execute(
            sql.raw(`EXPLAIN SELECT "c_name" FROM parcels_view`)
          )) as unknown as Array<Record<string, string>>;
          plan = rows.map((r) => Object.values(r).join("")).join("\n");
          throw new Error("__probe_done__");
        });
      } catch (err) {
        if ((err as Error).message !== "__probe_done__") throw err;
      }
      // The filter's condition sits on the wide table's scan, not on a view
      // scan above it.
      const lines = plan.split("\n");
      const tableScan = lines.findIndex((l) =>
        l.includes(` on "er__${parcelsEntityId}"`)
      );
      expect(tableScan).toBeGreaterThan(-1);
      expect(lines.findIndex((l) => l.includes("~~*"))).toBeGreaterThan(
        tableScan
      );
      expect(
        (await query(`SELECT "c_name" FROM parcels_view`)).map((r) => r.c_name)
      ).toEqual(["near"]);
    });

    it("a pinned view over a SQL-filtered base runs the base's filter behind its own barrier", async () => {
      const pinnedViewId = await attachCuratedView(db as Db, {
        stationId,
        organizationId: orgId,
        connectorEntityId: parcelsEntityId,
        key: "pinned_view",
        label: "Pinned",
        createdBy: userId,
        grantToUserId: userId,
      });
      await (db as Db)
        .update(schema.curatedViews)
        .set({ filterSql: "amount > 50", filterSqlKeys: ["amount"] } as never)
        .where(eq(schema.curatedViews.id, pinnedViewId));
      await setFilterSql("amount / 1 > 0", ["amount"]);
      const built = await portalSql.resolveViewsForSession(
        {
          kind: "source",
          source: { kind: "curated_view", curatedViewId: pinnedViewId },
          base: { kind: "curated_view", curatedViewId: parcelsViewId },
        },
        orgId,
        userPrincipal(userId),
        db
      );
      const statements = built.guardedViews!.flatMap((g) => g.statements);
      expect(sourceDdl(built)).not.toContain("security_barrier");
      const baseDdl = statements.find(
        (d) =>
          d.startsWith("CREATE TEMP VIEW") &&
          d.includes("security_barrier") &&
          d.includes("/ 1")
      );
      expect(baseDdl).toBeDefined();
    });
  });

  // #1469, #1470: a deleted record leaves no trace a caller can see. Every
  // answer, count and failure is what it would be had it never existed.
  describe("a deleted record is indistinguishable from one that never existed", () => {
    const PROBE = `SELECT "c_name" FROM parcels_view WHERE "c_name" ILIKE 'acme secret\\'`;

    async function observe(): Promise<{
      rows: unknown[];
      count: number;
      probe: unknown;
      pageTotal: number;
      searchTotal: number;
    }> {
      const rows = await query(`SELECT "c_name" FROM parcels_view ORDER BY 1`);
      const counted = (await query(
        `SELECT count(*)::int AS n FROM parcels_view`
      )) as Array<{ n: number }>;
      let probe: unknown;
      try {
        const res = await portalSql.runSqlQuery({
          userId,
          sql: PROBE,
          stationId,
          organizationId: orgId,
        });
        probe = { rows: "rows" in res ? res.rows : null };
      } catch (err) {
        probe = { error: (err as { code?: string }).code ?? "error" };
      }
      const page = await portalSql.queryCuratedViewRecords(
        parcelsViewId,
        orgId,
        userId,
        { limit: 10, offset: 0 }
      );
      const search = await portalSql.queryCuratedViewRecords(
        parcelsViewId,
        orgId,
        userId,
        { limit: 10, offset: 0, search: "acme" }
      );
      return {
        rows: rows.map((r) => r.c_name),
        count: counted[0]!.n,
        probe,
        pageTotal: page!.total,
        searchTotal: search!.total,
      };
    }

    it.each([["an unfiltered view"], ["a SQL-filtered view"]])(
      "in %s",
      async (label) => {
        if (label === "a SQL-filtered view") {
          await setFilterSql("amount >= 10", ["amount"]);
        }
        const never = await observe();

        const id = await insertParcel("p-gone", "acme secret y");
        const live = await observe();
        // While it lives, the caller can see it.
        expect(live.count).toBe(never.count + 1);

        await (db as Db)
          .update(schema.entityRecords)
          .set({ deleted: Date.now(), deletedBy: "test" } as never)
          .where(eq(schema.entityRecords.id, id));
        await wideTableRepo.deleteByEntityRecordIds(parcelsEntityId, [id], db);

        expect(await observe()).toEqual(never);
      }
    );
  });

  describe("the records table and the identity lookup read the session view", () => {
    const records = (opts: Record<string, unknown> = {}) =>
      portalSql.queryCuratedViewRecords(parcelsViewId, orgId, userId, {
        limit: 10,
        offset: 0,
        ...opts,
      });

    it("pages a SQL-filtered view's rows with only its projected columns", async () => {
      await project(["name"]);
      await setFilterSql("amount > cost", ["amount", "cost"]);
      const result = await records({ sortBy: "name", sortOrder: "asc" });
      expect(result!.total).toBe(2);
      expect(result!.columns.map((c) => c.normalizedKey)).toEqual(["name"]);
      expect(result!.records.map((r) => r.name)).toEqual(["far", "near"]);
      expect(Object.keys(result!.records[0]!).sort()).toEqual(
        ["_record_id", "_source_id", "name"].sort()
      );
    });

    it("keyset-pages by creation time through the session view", async () => {
      await setFilterSql("amount > 0", ["amount"]);
      const first = await records({ limit: 2, sortBy: "created" });
      expect(first!.records).toHaveLength(2);
      expect(first!.nextCursor).not.toBeNull();
      const second = await records({
        limit: 2,
        sortBy: "created",
        cursor: first!.nextCursor!,
      });
      const seen = [...first!.records, ...second!.records].map((r) => r.name);
      expect(new Set(seen)).toEqual(new Set(["near", "far", "loss"]));
      expect(second!.nextCursor).toBeNull();
    });

    // #1470: deleting a record deletes its wide row in the same
    // transaction, so a deleted record's row is never there to be read,
    // and never makes the view's filter fail.
    it("keyset-pages by creation time without ever reading a deleted record's row", async () => {
      await setFilterSql("1000 / amount > 1", ["amount"]);
      const table = sql.raw(`"er__${parcelsEntityId}"`);
      await db.execute(
        sql`UPDATE ${table} SET "c_amount" = 0 WHERE "c_name" = 'loss'`
      );
      const [{ id: lossId }] = (await db.execute(
        sql`SELECT "entity_record_id" AS id FROM ${table} WHERE "c_name" = 'loss'`
      )) as unknown as Array<{ id: string }>;
      await db.transaction(async (tx) => {
        await tx.execute(
          sql`UPDATE "entity_records" SET "deleted" = ${Date.now()}, "deleted_by" = 'test' WHERE "id" = ${lossId}`
        );
        await wideTableRepo.deleteByEntityRecordIds(
          parcelsEntityId,
          [lossId],
          tx as never
        );
      });

      const first = await records({ limit: 1, sortBy: "created" });
      const second = await records({
        limit: 1,
        sortBy: "created",
        cursor: first!.nextCursor!,
      });
      const seen = [...first!.records, ...second!.records].map((r) => r.name);
      expect(new Set(seen)).toEqual(new Set(["near", "far"]));
      expect(second!.nextCursor).toBeNull();
      expect(first!.total).toBe(2);
      const left = (await db.execute(
        sql`SELECT 1 FROM ${table} WHERE "entity_record_id" = ${lossId}`
      )) as unknown as unknown[];
      expect(left).toEqual([]);
    });

    // #1470: a form filter's conditions can't fail on a row, so a records
    // page over one needs no barrier, even over a row whose record is
    // deleted (a state no delete leaves; written here by hand).
    it("pages a form-filtered view by creation time over a deleted record's leftover row", async () => {
      await (db as Db)
        .update(schema.curatedViews)
        .set({
          filter: {
            combinator: "or",
            conditions: ["near", "far", "loss"].map((value) => ({
              field: "name",
              operator: "eq" as const,
              value,
            })),
          },
          filterSql: null,
          filterSqlKeys: [],
          updated: Date.now(),
        } as never)
        .where(eq(schema.curatedViews.id, parcelsViewId));
      await db.execute(
        sql`UPDATE "entity_records" SET "deleted" = ${Date.now()}, "deleted_by" = 'test' WHERE "id" IN (SELECT "entity_record_id" FROM ${sql.raw(`"er__${parcelsEntityId}"`)} WHERE "c_name" = 'loss')`
      );

      const first = await records({ limit: 1, sortBy: "created" });
      const second = await records({
        limit: 1,
        sortBy: "created",
        cursor: first!.nextCursor!,
      });
      const seen = [...first!.records, ...second!.records].map((r) => r.name);
      expect(new Set(seen)).toEqual(new Set(["near", "far"]));
      expect(second!.nextCursor).toBeNull();
    });

    it("a page past a cursor by creation time seeks on the creation-time index and reads it in order", async () => {
      await setFilterSql("amount > 0", ["amount"]);
      const resolved = await portalSql.resolveViewColumnsById(
        parcelsViewId,
        orgId,
        userId,
        db
      );
      const internals = portalSql as unknown as {
        buildSingleViewSession: (...a: unknown[]) => Promise<unknown>;
        runInViewSession: (
          orgId: string,
          build: unknown,
          client: unknown,
          fn: (tx: {
            execute: (q: unknown) => Promise<unknown>;
          }) => Promise<string>
        ) => Promise<string>;
      };
      const built = await internals.buildSingleViewSession(
        resolved!.view,
        resolved!.columns,
        orgId,
        { exposeCreated: true },
        db
      );
      const plan = await internals.runInViewSession(
        orgId,
        built,
        db,
        async (tx) => {
          await tx.execute(sql.raw("SET LOCAL enable_seqscan = off"));
          await tx.execute(sql.raw("SET LOCAL enable_sort = off"));
          const rows = (await tx.execute(
            sql.raw(
              `EXPLAIN SELECT w."c_name" FROM "__view" w ` +
                `WHERE (w."_created", w."_er_id") > (0, '00000000-0000-0000-0000-000000000000') ` +
                `ORDER BY w."_created", w."_er_id" LIMIT 3`
            )
          )) as Array<Record<string, string>>;
          return rows.map((r) => Object.values(r).join("")).join("\n");
        }
      );
      const lines = plan.split("\n");
      const scan = lines.findIndex((l) =>
        l.includes("entity_records_entity_created_id_idx")
      );
      expect(scan).toBeGreaterThan(-1);
      expect(lines[scan + 1]).toMatch(/Index Cond: .*created/);
      expect(lines.some((l) => /Sort Key/.test(l))).toBe(false);
    });

    it("narrows with the reader's search inside the view's rows", async () => {
      await setFilterSql("amount > cost", ["amount", "cost"]);
      const result = await records({ search: "ea" });
      expect(result!.records.map((r) => r.name)).toEqual(["near"]);
    });

    it("answers 409 for a view whose filter no longer runs", async () => {
      await setFilterSql("name > 5", ["name"]);
      await expect(records()).rejects.toMatchObject({
        status: 409,
        code: ApiCode.CURATED_VIEW_FILTER_SQL_BROKEN,
      });
    });

    it("answers 409 for a stored filter that no longer renders", async () => {
      // Past the validator (written straight to the DB): it can't render.
      await setFilterSql("salary > 1", ["salary"]);
      await expect(records()).rejects.toMatchObject({
        status: 409,
        code: ApiCode.CURATED_VIEW_FILTER_SQL_BROKEN,
      });
      // The agent session still serves it empty, never unfiltered.
      expect(await query(`SELECT * FROM parcels_view`)).toEqual([]);
    });

    it("answers 409, naming no value, for a filter that fails on the rows", async () => {
      // Valid and well-typed, but `near` isn't an integer: it fails on read.
      await setFilterSql("name::int > 5", ["name"]);
      const err = await records().catch((e: unknown) => e);
      expect(err).toMatchObject({
        status: 409,
        code: ApiCode.CURATED_VIEW_FILTER_SQL_BROKEN,
      });
      expect((err as Error).message).not.toMatch(/near|far|loss/);
    });

    it("answers 503 when the reader role is unavailable", async () => {
      const spy = jest
        .spyOn(PortalSqlReaderRoleService, "assertUsable")
        .mockRejectedValue(
          Object.assign(new Error("unavailable"), {
            status: 503,
            code: ApiCode.PORTAL_SQL_UNAVAILABLE,
          })
        );
      try {
        await expect(records()).rejects.toMatchObject({ status: 503 });
      } finally {
        spy.mockRestore();
      }
    });

    it("looks up identity rows only within the view's filter", async () => {
      await setFilterSql("amount > cost", ["amount", "cost"]);
      const { views } = await portalSql.resolveGrantedViewColumns(
        stationScope(stationId),
        orgId,
        userPrincipal(userId),
        db
      );
      const granted = views.find((v) => v.view.id === parcelsViewId)!;
      const lookup = (value: string) =>
        portalSql.queryViewRowsByColumn(
          granted,
          orgId,
          { normalizedKey: "name", value },
          { limit: 5 }
        );
      expect((await lookup("near"))!.records.map((r) => r.c_name)).toEqual([
        "near",
      ]);
      // `loss` exists but the view's filter excludes it.
      expect((await lookup("loss"))!.records).toEqual([]);
    });

    // #1493: a map shape reads as GeoJSON, as on the entity's records page,
    // while the view's filter still sees the real geometry.
    describe("map shapes", () => {
      const NEAR = { type: "Point", coordinates: [0.001, 0] };
      const FAR = { type: "Point", coordinates: [5, 0] };

      it("the records table returns a shape as GeoJSON", async () => {
        const result = await records({ sortBy: "name", sortOrder: "asc" });
        expect(result!.records.map((r) => r.location)).toEqual([
          FAR,
          NEAR,
          NEAR,
        ]);
        // Storage details stay out of the response.
        for (const column of result!.columns) {
          expect(column).not.toHaveProperty("pgType");
          expect(column).not.toHaveProperty("columnName");
        }
      });

      it("the SQL filter preview returns a shape as GeoJSON", async () => {
        const result = await portalSql.previewViewFilterSql(
          {
            connectorEntityId: parcelsEntityId,
            filterSql:
              "ST_DWithin(location, ST_SetSRID(ST_MakePoint(5, 0), 4326), 0.01)",
          },
          orgId,
          db
        );
        expect(result.records.map((r) => r.location)).toEqual([FAR]);
      });

      it("the identity lookup returns a shape as GeoJSON", async () => {
        const resolved = await portalSql.resolveViewColumnsById(
          parcelsViewId,
          orgId,
          userId,
          db
        );
        const found = await portalSql.queryViewRowsByColumn(
          resolved!,
          orgId,
          { normalizedKey: "name", value: "near" },
          { limit: 5 }
        );
        expect(found!.records.map((r) => r.c_location)).toEqual([NEAR]);
      });
    });
  });

  describe("the reader role is the boundary, validator or not", () => {
    const guarded = (renderedWhere: string) =>
      buildGuardedViewStatements({
        viewId: "v1",
        viewKey: "probe_view",
        sourceName: "__src_probe",
        connectorEntityId: parcelsEntityId,
        organizationId: orgId,
        projectedColumns: ["c_name"],
        filterColumns: ["c_amount"],
        renderedWhere,
      });

    const sessionFor = (renderedWhere: string) => ({
      views: [],
      viewMap: new Map([["probe_view", "probe_view"]]),
      guardedViews: [guarded(renderedWhere)],
    });

    it("serves a well-formed fragment", async () => {
      const { rows, degraded } = await probeRole(
        sessionFor(`w."c_amount" > 50`),
        `SELECT "c_name" FROM probe_view ORDER BY "c_name"`
      );
      expect(degraded.size).toBe(0);
      expect(rows).toEqual([{ c_name: "far" }, { c_name: "near" }]);
    });

    it.each([
      ["another org table", `EXISTS (SELECT 1 FROM "organizations")`],
      [
        "another entity's wide table",
        () => `EXISTS (SELECT 1 FROM "er__${secretsEntityId}")`,
      ],
      ["a privileged function", `pg_read_file('postgresql.conf') IS NOT NULL`],
    ])("refuses %s at the role", async (_label, where) => {
      const fragment = typeof where === "function" ? where() : where;
      await expect(
        probeRole(sessionFor(fragment), `SELECT * FROM probe_view`)
      ).rejects.toMatchObject({
        // insufficient_privilege: refused by the reader role, not a parse or
        // missing-relation error.
        cause: expect.objectContaining({ code: "42501" }),
      });
    });

    it("degrades a fragment naming a column the source view doesn't carry", async () => {
      const { rows, degraded } = await probeRole(
        sessionFor(`w."c_cost" > 0`),
        `SELECT * FROM probe_view`
      );
      expect([...degraded]).toEqual(["probe_view"]);
      expect(rows).toEqual([]);
    });
  });
});
