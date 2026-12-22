/**
 * #1349: `sql_query` reports units. `_meta_columns` carries each column's
 * decimal places and unit label; a result column projected straight from an
 * entity view's number column carries that unit, and a computed column
 * (an aggregate, arithmetic across currencies) is unitless, never refused.
 */
import { describe, it, expect, beforeEach, afterEach } from "@jest/globals";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { sql } from "drizzle-orm";

import { WideTableReconcilerService } from "../../../services/wide-table-reconciler.service.js";
import {
  WideTableStatementCache,
  wideTableStatementCache as singletonStatementCache,
} from "../../../services/wide-table-statement.cache.js";
import { PortalSqlServiceImpl } from "../../../services/portal-sql.service.js";
import { PortalSqlHandleService } from "../../../services/portal-sql-handle.service.js";
import { AnalyticsService } from "../../../services/analytics.service.js";
import * as schema from "../../../db/schema/index.js";
import type { DbClient } from "../../../db/repositories/base.repository.js";
import {
  generateId,
  teardownOrg,
  createUser,
  createOrganization,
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

describe("sql_query units (#1349)", () => {
  let connection!: ReturnType<typeof postgres>;
  let db!: DbClient;
  let reconciler!: WideTableReconcilerService;
  let portalSql!: PortalSqlServiceImpl;
  let orgId!: string;
  let userId!: string;
  let stationId!: string;
  let entityId!: string;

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

    const definitionId = generateId();
    await typed.insert(schema.connectorDefinitions).values({
      ...base(now),
      id: definitionId,
      slug: `test-units-${generateId().slice(0, 8)}`,
      display: "Units Connector",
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
    entityId = generateId();
    await typed.insert(schema.connectorEntities).values({
      ...base(now),
      id: entityId,
      organizationId: orgId,
      connectorInstanceId: instanceId,
      key: "leases",
      label: "Leases",
    } as never);

    const deskUnitId = generateId();
    await typed.insert(schema.units).values({
      ...base(now),
      id: deskUnitId,
      organizationId: orgId,
      key: "desk",
      label: "Desks",
      suffix: "desks",
    } as never);

    // key, type, scale, currency, builtin, org unit
    const columns: Array<
      [
        string,
        string,
        number | null,
        string | null,
        string | null,
        string | null,
      ]
    > = [
      ["name", "string", null, null, null, null],
      ["rent", "number", 2, "USD", "sqft", null],
      ["area", "number", 0, null, "sqft", null],
      ["fee", "number", 2, "EUR", null, null],
      ["desks", "number", 0, null, null, deskUnitId],
      ["plain", "number", null, null, null, null],
    ];
    for (const [
      i,
      [key, type, scale, cur, builtin, orgUnit],
    ] of columns.entries()) {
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
        scale,
        unitCurrency: cur,
        unitBuiltin: builtin,
        unitOrgUnitId: orgUnit,
      } as never);
      await typed.insert(schema.fieldMappings).values({
        ...base(now + i),
        id: generateId(),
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
    await reconciler.reconcileEntity(entityId, db);

    const row = async (
      name: string,
      rent: string,
      area: string,
      fee: string
    ) => {
      const id = generateId();
      await typed.insert(schema.entityRecords).values({
        ...base(now),
        id,
        organizationId: orgId,
        connectorEntityId: entityId,
        sourceId: name,
        isValid: true,
        validationErrors: null,
        normalizedData: {},
        syncedAt: now,
        data: {},
        checksum: `checksum-${name}`,
        origin: "sync",
      } as never);
      return sql`(${id}, ${orgId}, ${now}, true, ${name}, ${name}, ${rent}::numeric, ${area}::numeric, ${fee}::numeric, 3::numeric, 0.1::numeric)`;
    };
    await db.execute(
      sql`INSERT INTO ${sql.raw(`"er__${entityId}"`)} ("entity_record_id", "organization_id", "synced_at", "is_valid", "source_id", "c_name", "c_rent", "c_area", "c_fee", "c_desks", "c_plain") VALUES ${sql.join(
        [
          await row("a", "12.50", "1200", "100.10"),
          await row("b", "8.25", "800", "200.20"),
        ],
        sql`, `
      )}`
    );

    await attachCuratedView(typed, {
      stationId,
      organizationId: orgId,
      connectorEntityId: entityId,
      key: "leases_view",
      label: "Leases",
      createdBy: userId,
      grantToUserId: userId,
    });
  });

  afterEach(async () => {
    try {
      await reconciler.dropTable(entityId, db);
    } catch {
      /* ignore */
    }
    singletonStatementCache.clear();
    await connection.end();
  });

  const run = (sqlText: string) =>
    portalSql.runSqlQuery({
      userId,
      sql: sqlText,
      stationId,
      organizationId: orgId,
    });

  it("lists each column's decimal places and unit in _meta_columns", async () => {
    const res = await run(
      `SELECT normalized_key, scale, unit FROM _meta_columns ORDER BY normalized_key`
    );
    expect("rows" in res && res.rows).toEqual([
      { normalized_key: "area", scale: 0, unit: "sq ft" },
      { normalized_key: "desks", scale: 0, unit: "desks" },
      { normalized_key: "fee", scale: 2, unit: "EUR" },
      { normalized_key: "name", scale: null, unit: null },
      { normalized_key: "plain", scale: null, unit: null },
      { normalized_key: "rent", scale: 2, unit: "USD / sq ft" },
    ]);
  });

  it("gives a projected column its source's unit, and a computed one none", async () => {
    const res = await run(
      `SELECT c_name, c_rent, c_area AS footage, c_rent * c_area AS total FROM leases_view ORDER BY c_name`
    );
    expect(res.columnMeta).toEqual([
      { name: "c_name", type: "text", unit: null, scale: null, currency: null },
      {
        name: "c_rent",
        type: "numeric",
        unit: "USD / sq ft",
        scale: 2,
        currency: "USD",
      },
      {
        name: "footage",
        type: "numeric",
        unit: "sq ft",
        scale: 0,
        currency: null,
      },
      {
        name: "total",
        type: "numeric",
        unit: null,
        scale: null,
        currency: null,
      },
    ]);
    expect("rows" in res && res.rows[0]).toMatchObject({
      c_rent: "12.50",
      total: "15000.00",
    });
  });

  it("adds two currencies without refusing, and the sum is unitless", async () => {
    const res = await run(
      `SELECT SUM(c_rent) + SUM(c_fee) AS mixed, SUM(c_fee) AS fees FROM leases_view`
    );
    expect("rows" in res && res.rows).toEqual([
      { mixed: "321.05", fees: "300.30" },
    ]);
    expect(res.columnMeta).toEqual([
      {
        name: "mixed",
        type: "numeric",
        unit: null,
        scale: null,
        currency: null,
      },
      {
        name: "fees",
        type: "numeric",
        unit: null,
        scale: null,
        currency: null,
      },
    ]);
  });

  it("lists an inline result's number columns, with their units", async () => {
    const withUnits = await AnalyticsService.sqlQuery({
      userId,
      sql: `SELECT c_name, c_fee FROM leases_view`,
      stationId,
      organizationId: orgId,
    });
    expect(withUnits).toMatchObject({
      numberColumns: { c_fee: { unit: "EUR", scale: 2, currency: "EUR" } },
    });
    expect(
      (withUnits as { numberColumns: Record<string, unknown> }).numberColumns
    ).not.toHaveProperty("c_name");
    expect(withUnits).not.toHaveProperty("columnMeta");

    const without = await AnalyticsService.sqlQuery({
      userId,
      sql: `SELECT c_name FROM leases_view`,
      stationId,
      organizationId: orgId,
    });
    expect(without).not.toHaveProperty("numberColumns");
    const counted = await AnalyticsService.sqlQuery({
      userId,
      sql: `SELECT COUNT(*) AS n, SUM(c_rent) AS total FROM leases_view`,
      stationId,
      organizationId: orgId,
    });
    // A computed number column is listed, unitless.
    expect(counted).toMatchObject({
      numberColumns: {
        n: { unit: null, scale: null },
        total: { unit: null, scale: null },
      },
    });
  });

  it("carries units into a staged handle's schema", async () => {
    const { envelope } = await PortalSqlHandleService.produce({
      sql: `SELECT c_name, c_rent, c_desks FROM leases_view`,
      stationId,
      organizationId: orgId,
      userId,
    });
    expect(envelope.schema).toEqual([
      { name: "c_name", type: "text", unit: null, scale: null },
      {
        name: "c_rent",
        type: "numeric",
        unit: "USD / sq ft",
        scale: 2,
        currency: "USD",
      },
      { name: "c_desks", type: "numeric", unit: "desks", scale: 0 },
    ]);
  });

  // #1370: a library function's result carries the unit its rule gives.
  describe("function results (#1370)", () => {
    const units = async (sqlText: string) =>
      (await run(sqlText)).columnMeta?.map((c) => [c.name, c.unit, c.currency]);

    it("PMT is in its amount's unit, and its rate and term add none", async () => {
      expect(
        await units(
          "SELECT pmt(0.05 / 12, 360, c_fee) AS payment, round(c_fee, 0) AS fee FROM leases_view"
        )
      ).toEqual([
        ["payment", "EUR", "EUR"],
        ["fee", "EUR", "EUR"],
      ]);
    });

    it("PER_UNIT is its amount's unit over its units'", async () => {
      expect(
        await units(
          "SELECT per_unit(c_fee, c_area) AS fee_per_area, per_unit(c_fee, c_desks) AS fee_per_desk, per_unit(c_area, c_desks) AS area_per_desk FROM leases_view"
        )
      ).toEqual([
        ["fee_per_area", "EUR / sq ft", "EUR"],
        ["fee_per_desk", "EUR / desks", "EUR"],
        ["area_per_desk", "sq ft / desks", null],
      ]);
    });

    it("a rate of a rate, or a currency over a currency, has no unit", async () => {
      expect(
        await units(
          "SELECT per_unit(c_rent, c_area) AS a, per_unit(c_fee, c_fee) AS b FROM leases_view"
        )
      ).toEqual([
        ["a", null, null],
        ["b", null, null],
      ]);
    });

    it("a ratio is unitless, and a nested call follows its rules", async () => {
      expect(
        await units(
          "SELECT margin(max(c_fee), min(c_fee)) AS m, dscr(sum(c_fee), sum(c_fee)) AS d, round(pmt(0.01, 12, max(c_fee)), 2) AS p, max(c_fee) AS top FROM leases_view GROUP BY c_name"
        )
      ).toEqual([
        ["m", null, null],
        ["d", null, null],
        ["p", "EUR", "EUR"],
        ["top", "EUR", "EUR"],
      ]);
    });

    it("reads a qualified column through its alias, in a join", async () => {
      expect(
        await units(
          "SELECT round(a.c_fee) AS f, b.c_area FROM leases_view a JOIN leases_view b ON b.c_name = a.c_name"
        )
      ).toEqual([
        ["f", "EUR", "EUR"],
        ["c_area", "sq ft", null],
      ]);
    });

    it("leaves an ambiguous or unseen column without a unit", async () => {
      expect(
        await units(
          "SELECT round(x) AS r FROM (SELECT c_fee AS x FROM leases_view) s"
        )
      ).toEqual([["r", null, null]]);
    });

    it("leaves a SELECT * untouched", async () => {
      const res = await run("SELECT * FROM leases_view LIMIT 1");
      expect(res.columnMeta?.find((c) => c.name === "c_fee")).toMatchObject({
        unit: "EUR",
        scale: 2,
      });
    });
  });
});
