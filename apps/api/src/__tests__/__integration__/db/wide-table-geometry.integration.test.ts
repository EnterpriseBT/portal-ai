/**
 * Integration tests for the geometry wide-table storage path (#316, slice 3).
 *
 * Exercises the full substrate end-to-end: the reconciler materializes a
 * `geometry(Geometry, 4326)` column with a GiST index, a GeoJSON value
 * round-trips in→out unchanged through the write (`ST_GeomFromGeoJSON` +
 * `ST_MakeValid` + `ST_SetSRID`) and read (`ST_AsGeoJSON`) expressions, and a
 * spatial predicate is planned as an index scan.
 */

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, it, expect, beforeEach, afterEach } from "@jest/globals";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { and, eq, sql } from "drizzle-orm";

import {
  WideTableReconcilerService,
  gistIndexName,
} from "../../../services/wide-table-reconciler.service.js";
import { WideTableStatementCache } from "../../../services/wide-table-statement.cache.js";
import { WideTableRepository } from "../../../db/repositories/wide-table.repository.js";
import { BulkTransformService } from "../../../services/bulk-transform.service.js";
import type { DbClient } from "../../../db/repositories/base.repository.js";
import * as schema from "../../../db/schema/index.js";
import {
  generateId,
  teardownOrg,
  createUser,
  createOrganization,
} from "../utils/application.util.js";

describe("Wide-table geometry storage (#316)", () => {
  let connection!: ReturnType<typeof postgres>;
  let db!: DbClient;
  let reconciler: WideTableReconcilerService;
  let statementCache: WideTableStatementCache;
  let orgId: string;
  let entityId: string;
  let columnDefIdGeom: string;
  let fieldMappingId: string;

  const POLYGON = {
    type: "Polygon",
    coordinates: [
      [
        [0, 0],
        [0, 2],
        [2, 2],
        [2, 0],
        [0, 0],
      ],
    ],
  };

  beforeEach(async () => {
    if (!process.env.DATABASE_URL) {
      throw new Error("DATABASE_URL not set - setup.ts should have set this");
    }
    connection = postgres(process.env.DATABASE_URL, { max: 1 });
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
      slug: `test-geo-${generateId().slice(0, 8)}`,
      display: "Test Geo Connector",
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
      key: "parcels",
      label: "Parcels",
      created: now,
      createdBy: "test-system",
      updated: null,
      updatedBy: null,
      deleted: null,
      deletedBy: null,
    } as never);

    columnDefIdGeom = generateId();
    await dbTyped.insert(schema.columnDefinitions).values({
      id: columnDefIdGeom,
      organizationId: orgId,
      key: "boundary",
      label: "Boundary",
      type: "geometry",
      description: null,
      validationPattern: null,
      validationMessage: null,
      canonicalFormat: null,
      system: false,
      geoRole: null,
      created: now,
      createdBy: "test-system",
      updated: null,
      updatedBy: null,
      deleted: null,
      deletedBy: null,
    } as never);

    fieldMappingId = generateId();
    await dbTyped.insert(schema.fieldMappings).values({
      id: fieldMappingId,
      organizationId: orgId,
      connectorEntityId: entityId,
      columnDefinitionId: columnDefIdGeom,
      sourceField: "geometry",
      isPrimaryKey: false,
      normalizedKey: "boundary",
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

  it("materializes a geometry(Geometry, 4326) column with a GiST index", async () => {
    await reconciler.reconcileEntity(entityId, db);
    const table = `er__${entityId}`;

    // PostGIS records typed geometry columns in the geometry_columns view.
    const geomCols = (await db.execute(sql`
      SELECT type, srid FROM geometry_columns
      WHERE f_table_name = ${table}
    `)) as unknown as Array<{ type: string; srid: number }>;
    expect(geomCols).toHaveLength(1);
    expect(geomCols[0].type).toBe("GEOMETRY");
    expect(Number(geomCols[0].srid)).toBe(4326);

    // A GiST index exists on the geometry column.
    const idx = (await db.execute(sql`
      SELECT indexdef FROM pg_indexes
      WHERE tablename = ${table} AND indexname LIKE '%_gist'
    `)) as unknown as Array<{ indexdef: string }>;
    expect(idx).toHaveLength(1);
    expect(idx[0].indexdef.toLowerCase()).toContain("gist");
  });

  it("round-trips a GeoJSON polygon in→out unchanged", async () => {
    await reconciler.reconcileEntity(entityId, db);
    const stmt = await statementCache.get(entityId, db);
    const geomCol = stmt.columns[0].columnName;

    // Insert an entity_records row (the wide table's PK is an FK to it).
    const erId = generateId();
    const now = Date.now();
    await (db as ReturnType<typeof drizzle>)
      .insert(schema.entityRecords)
      .values({
        id: erId,
        organizationId: orgId,
        connectorEntityId: entityId,
        data: { boundary: POLYGON },
        sourceId: "src-1",
        checksum: "chk-1",
        syncedAt: now,
        origin: "sync",
        validationErrors: null,
        isValid: true,
        created: now,
        createdBy: "test-system",
        updated: null,
        updatedBy: null,
        deleted: null,
        deletedBy: null,
      } as never);

    // Write through the real insert template (geometry placeholder is wrapped
    // ST_MakeValid(ST_SetSRID(ST_GeomFromGeoJSON($n),4326))). Params follow
    // the metadata block then the single data column.
    await connection.unsafe(stmt.insertSqlTemplate, [
      erId,
      orgId,
      now,
      true,
      "src-1",
      JSON.stringify(POLYGON),
    ]);

    // Read through the real select projection (ST_AsGeoJSON(col)::jsonb).
    const rows = (await connection.unsafe(
      `${stmt.selectAllSql} WHERE "entity_record_id" = $1`,
      [erId]
    )) as unknown as Array<Record<string, unknown>>;
    expect(rows).toHaveLength(1);
    const back = rows[0][geomCol] as {
      type: string;
      coordinates: number[][][];
    };
    expect(back.type).toBe("Polygon");
    expect(back.coordinates).toEqual(POLYGON.coordinates);
  });

  it("plans a spatial predicate as an index scan", async () => {
    await reconciler.reconcileEntity(entityId, db);
    const stmt = await statementCache.get(entityId, db);
    const geomCol = stmt.columns[0].columnName;
    const table = `er__${entityId}`;

    // A tiny table would be seq-scanned regardless; disable seqscan for this
    // transaction so the planner reveals whether the GiST index is *usable*
    // by the spatial predicate — which is the property under test.
    const plan = await connection.begin(async (tx) => {
      await tx.unsafe("SET LOCAL enable_seqscan = off");
      return (await tx.unsafe(
        `EXPLAIN SELECT 1 FROM "${table}" ` +
          `WHERE ST_Intersects("${geomCol}", ST_MakeEnvelope(0, 0, 1, 1, 4326))`
      )) as unknown as Array<Record<string, string>>;
    });
    const planText = plan
      .map((r) => Object.values(r)[0])
      .join("\n")
      .toLowerCase();
    expect(planText).toMatch(/index scan|bitmap index scan/);
  });

  // ── Fail-closed geometry write via upsertMany (#316, slice 4) ──────

  it("writes clean+repaired rows, drops the unparseable one (absent, not NULL)", async () => {
    await reconciler.reconcileEntity(entityId, db);
    const stmt = await statementCache.get(entityId, db);
    const geomCol = stmt.columns[0].columnName;
    const now = Date.now();

    // Three entity_records: clean, self-intersecting (repairable), garbage.
    const CLEAN = "er-clean";
    const REPAIR = "er-repair";
    const REJECT = "er-reject";
    const bowtie = {
      type: "Polygon",
      coordinates: [
        [
          [0, 0],
          [1, 1],
          [1, 0],
          [0, 1],
          [0, 0],
        ],
      ],
    };
    for (const [id, geom] of [
      [CLEAN, POLYGON],
      [REPAIR, bowtie],
      [REJECT, { not: "a geometry" }],
    ] as const) {
      await (db as ReturnType<typeof drizzle>)
        .insert(schema.entityRecords)
        .values({
          id,
          organizationId: orgId,
          connectorEntityId: entityId,
          data: { boundary: geom },
          sourceId: id,
          checksum: `chk-${id}`,
          syncedAt: now,
          origin: "sync",
          validationErrors: null,
          isValid: true,
          created: now,
          createdBy: "test-system",
          updated: null,
          updatedBy: null,
          deleted: null,
          deletedBy: null,
        } as never);
    }

    const repo = new WideTableRepository(statementCache);
    const rows = [
      [CLEAN, POLYGON],
      [REPAIR, bowtie],
      [REJECT, { not: "a geometry" }],
    ].map(([id, geom]) => ({
      entity_record_id: id,
      organization_id: orgId,
      synced_at: now,
      is_valid: true,
      source_id: id,
      [geomCol]: geom,
    }));

    const result = await repo.upsertMany(entityId, rows, db);

    // The unparseable row is reported and NOT written.
    expect(result.repaired).toBe(1);
    expect(result.rejected).toHaveLength(1);
    expect(result.rejected[0].sourceId).toBe(REJECT);
    expect(result.rejected[0].reason).toContain("GEOMETRY_INVALID_ON_IMPORT");
    // #757: the refusal names its code and the field's normalized key.
    expect(result.rejected[0].code).toBe("GEOMETRY_INVALID_ON_IMPORT");
    expect(result.rejected[0].fields).toEqual(["boundary"]);
    expect(result.rejected[0].problems).toEqual([
      { code: "GEOMETRY_INVALID_ON_IMPORT", fields: ["boundary"] },
    ]);

    const table = `er__${entityId}`;
    const written = (await connection.unsafe(
      `SELECT entity_record_id, ST_IsValid(${`"${geomCol}"`}) AS valid FROM "${table}" ORDER BY entity_record_id`
    )) as unknown as Array<{ entity_record_id: string; valid: boolean }>;

    // Exactly the clean + repaired rows landed; the rejected one is absent
    // (not present with a NULL geometry).
    expect(written.map((r) => r.entity_record_id).sort()).toEqual([
      CLEAN,
      REPAIR,
    ]);
    // Both written geometries are valid — the bowtie was repaired on write.
    expect(written.every((r) => r.valid)).toBe(true);
  });

  it("reprojects a non-4326 (web mercator 3857) source to 4326 on write", async () => {
    await reconciler.reconcileEntity(entityId, db);
    const stmt = await statementCache.get(entityId, db);
    const geomCol = stmt.columns[0].columnName;
    const now = Date.now();

    // An ArcGIS polygon in web-mercator meters around NYC, wkid 102100
    // (→ 3857). After reprojection the stored coordinates must be degrees.
    const mercator = {
      rings: [
        [
          [-8250000, 4970000],
          [-8250000, 4980000],
          [-8240000, 4980000],
          [-8240000, 4970000],
          [-8250000, 4970000],
        ],
      ],
      spatialReference: { wkid: 102100 },
    };
    const erId = "er-merc";
    await (db as ReturnType<typeof drizzle>)
      .insert(schema.entityRecords)
      .values({
        id: erId,
        organizationId: orgId,
        connectorEntityId: entityId,
        data: { boundary: mercator },
        sourceId: erId,
        checksum: "chk-merc",
        syncedAt: now,
        origin: "sync",
        validationErrors: null,
        isValid: true,
        created: now,
        createdBy: "test-system",
        updated: null,
        updatedBy: null,
        deleted: null,
        deletedBy: null,
      } as never);

    const repo = new WideTableRepository(statementCache);
    const result = await repo.upsertMany(
      entityId,
      [
        {
          entity_record_id: erId,
          organization_id: orgId,
          synced_at: now,
          is_valid: true,
          source_id: erId,
          [geomCol]: mercator,
        },
      ],
      db
    );
    expect(result.rejected).toHaveLength(0);

    const rows = (await connection.unsafe(
      `${stmt.selectAllSql} WHERE "entity_record_id" = $1`,
      [erId]
    )) as unknown as Array<Record<string, unknown>>;
    const geom = rows[0][geomCol] as { coordinates: number[][][] };
    const [lng, lat] = geom.coordinates[0][0];
    // Reprojected into degrees around NYC — not the raw ~8e6 meter values.
    expect(lng).toBeGreaterThan(-75);
    expect(lng).toBeLessThan(-73);
    expect(lat).toBeGreaterThan(40);
    expect(lat).toBeLessThan(41);
  });

  // #1514: one shape with a height used to fail every row in its batch.
  it("drops heights, writing every row of the batch", async () => {
    await reconciler.reconcileEntity(entityId, db);
    const stmt = await statementCache.get(entityId, db);
    const geomCol = stmt.columns[0].columnName;
    const now = Date.now();
    const shapes: Record<string, unknown> = {
      "er-flat": { type: "Point", coordinates: [1, 2] },
      "er-height": { type: "Point", coordinates: [1, 2, 3] },
      "er-some": {
        type: "LineString",
        coordinates: [
          [0, 0, 5],
          [1, 1],
        ],
      },
      "er-reprojected": {
        type: "Point",
        coordinates: [0, 0, 7],
        spatialReference: { wkid: 102100 },
      },
      // An empty height is normal in ArcGIS data.
      "er-arcgis": {
        paths: [
          [
            [0, 0, null],
            [1, 1, "NaN"],
          ],
        ],
      },
    };
    for (const [id, geom] of Object.entries(shapes)) {
      await (db as ReturnType<typeof drizzle>)
        .insert(schema.entityRecords)
        .values({
          id,
          organizationId: orgId,
          connectorEntityId: entityId,
          data: { boundary: geom },
          sourceId: id,
          checksum: `chk-${id}`,
          syncedAt: now,
          origin: "sync",
          validationErrors: null,
          isValid: true,
          created: now,
          createdBy: "test-system",
          updated: null,
          updatedBy: null,
          deleted: null,
          deletedBy: null,
        } as never);
    }

    const result = await new WideTableRepository(statementCache).upsertMany(
      entityId,
      Object.entries(shapes).map(([id, geom]) => ({
        entity_record_id: id,
        organization_id: orgId,
        synced_at: now,
        is_valid: true,
        source_id: id,
        [geomCol]: geom,
      })),
      db
    );
    expect(result).toEqual({ repaired: 0, rejected: [] });

    const rows = (await connection.unsafe(
      stmt.selectAllSql
    )) as unknown as Array<Record<string, unknown>>;
    const stored = new Map(
      rows.map((r) => [
        r.entity_record_id,
        (r[geomCol] as { coordinates: unknown }).coordinates,
      ])
    );
    expect(Object.fromEntries(stored)).toEqual({
      "er-flat": [1, 2],
      "er-height": [1, 2],
      "er-some": [
        [0, 0],
        [1, 1],
      ],
      "er-reprojected": [0, 0],
      "er-arcgis": [
        [0, 0],
        [1, 1],
      ],
    });
  });

  it("rejects a source whose SRID PostGIS does not know", async () => {
    await reconciler.reconcileEntity(entityId, db);
    const stmt = await statementCache.get(entityId, db);
    const geomCol = stmt.columns[0].columnName;
    const now = Date.now();

    const erId = "er-badsrid";
    await (db as ReturnType<typeof drizzle>)
      .insert(schema.entityRecords)
      .values({
        id: erId,
        organizationId: orgId,
        connectorEntityId: entityId,
        data: {},
        sourceId: erId,
        checksum: "chk-badsrid",
        syncedAt: now,
        origin: "sync",
        validationErrors: null,
        isValid: true,
        created: now,
        createdBy: "test-system",
        updated: null,
        updatedBy: null,
        deleted: null,
        deletedBy: null,
      } as never);

    const repo = new WideTableRepository(statementCache);
    const result = await repo.upsertMany(
      entityId,
      [
        {
          entity_record_id: erId,
          organization_id: orgId,
          synced_at: now,
          is_valid: true,
          source_id: erId,
          [geomCol]: { ...POLYGON, spatialReference: { wkid: 987654 } },
        },
      ],
      db
    );

    expect(result.rejected).toHaveLength(1);
    expect(result.rejected[0].reason).toContain("GIS_SRID_UNSUPPORTED");
    expect(result.rejected[0].code).toBe("GIS_SRID_UNSUPPORTED");
    expect(result.rejected[0].fields).toEqual(["boundary"]);
    expect(result.rejected[0].problems).toEqual([
      { code: "GIS_SRID_UNSUPPORTED", fields: ["boundary"] },
    ]);

    const table = `er__${entityId}`;
    const written = (await connection.unsafe(
      `SELECT 1 FROM "${table}" WHERE "entity_record_id" = $1`,
      [erId]
    )) as unknown as unknown[];
    expect(written).toHaveLength(0);
  });
  // #757: updatePartial runs the same audit as upsertMany.
  describe("updatePartial geometry audit (#757)", () => {
    async function seedOne(geom: unknown) {
      await reconciler.reconcileEntity(entityId, db);
      const stmt = await statementCache.get(entityId, db);
      const geomCol = stmt.columns[0].columnName;
      const now = Date.now();
      const erId = `er-patch-${generateId().slice(0, 8)}`;
      await (db as ReturnType<typeof drizzle>)
        .insert(schema.entityRecords)
        .values({
          id: erId,
          organizationId: orgId,
          connectorEntityId: entityId,
          data: {},
          sourceId: erId,
          checksum: "chk",
          syncedAt: now,
          origin: "manual",
          validationErrors: null,
          isValid: true,
          created: now,
          createdBy: "test-system",
          updated: null,
          updatedBy: null,
          deleted: null,
          deletedBy: null,
        } as never);
      const repo = new WideTableRepository(statementCache);
      await repo.upsertMany(
        entityId,
        [
          {
            entity_record_id: erId,
            organization_id: orgId,
            synced_at: now,
            is_valid: true,
            source_id: erId,
            [geomCol]: geom,
          },
        ],
        db
      );
      const read = async () =>
        (
          (await connection.unsafe(
            `${stmt.selectAllSql} WHERE "entity_record_id" = $1`,
            [erId]
          )) as unknown as Array<Record<string, unknown>>
        )[0][geomCol] as { type: string; coordinates: unknown } | null;
      return { repo, erId, read };
    }

    it.each([
      ["an empty string", ""],
      ["a non-geometry object", { not: "a geometry" }],
      ["an unknown SRID", { ...POLYGON, spatialReference: { wkid: 987654 } }],
    ])(
      "refuses %s with a 400 and leaves the row unchanged",
      async (_l, bad) => {
        const { repo, erId, read } = await seedOne(POLYGON);

        await expect(
          repo.updatePartial(entityId, erId, { boundary: bad }, {}, db)
        ).rejects.toMatchObject({ status: 400 });

        expect((await read())?.type).toBe("Polygon");
      }
    );

    it("normalizes an ArcGIS web-mercator shape like upsertMany does", async () => {
      const { repo, erId, read } = await seedOne(null);
      await repo.updatePartial(
        entityId,
        erId,
        {
          boundary: {
            rings: [
              [
                [-8250000, 4970000],
                [-8250000, 4980000],
                [-8240000, 4980000],
                [-8240000, 4970000],
                [-8250000, 4970000],
              ],
            ],
            spatialReference: { wkid: 102100 },
          },
        },
        {},
        db
      );
      const geom = (await read()) as { coordinates: number[][][] };
      const [lng, lat] = geom.coordinates[0][0];
      expect(lng).toBeGreaterThan(-75);
      expect(lng).toBeLessThan(-73);
      expect(lat).toBeGreaterThan(40);
      expect(lat).toBeLessThan(41);
    });

    it("with onRejectedGeometry: skip, keeps the geometry and writes the rest", async () => {
      const { repo, erId, read } = await seedOne(POLYGON);

      const refused = await repo.updatePartial(
        entityId,
        erId,
        { boundary: "" },
        { isValid: false },
        db,
        { onRejectedGeometry: "skip" }
      );

      expect(refused).toHaveLength(1);
      expect(refused[0]).toMatchObject({
        sourceId: erId,
        code: "GEOMETRY_INVALID_ON_IMPORT",
        fields: ["boundary"],
      });
      expect((await read())?.type).toBe("Polygon");
      const [row] = (await connection.unsafe(
        `SELECT is_valid FROM "er__${entityId}" WHERE "entity_record_id" = $1`,
        [erId]
      )) as unknown as Array<{ is_valid: boolean }>;
      expect(row.is_valid).toBe(false);
    });

    it("writes null as NULL", async () => {
      const { repo, erId, read } = await seedOne(POLYGON);
      await repo.updatePartial(entityId, erId, { boundary: null }, {}, db);
      expect(await read()).toBeNull();
    });

    // #761: the batch form audits a chunk at once and keeps each row's
    // refusal to that row.
    const ARCGIS = {
      rings: [
        [
          [-8250000, 4970000],
          [-8250000, 4980000],
          [-8240000, 4980000],
          [-8240000, 4970000],
          [-8250000, 4970000],
        ],
      ],
      spatialReference: { wkid: 102100 },
    };
    const isValidOf = async (erId: string) =>
      (
        (await connection.unsafe(
          `SELECT is_valid FROM "er__${entityId}" WHERE "entity_record_id" = $1`,
          [erId]
        )) as unknown as Array<{ is_valid: boolean }>
      )[0].is_valid;

    it("updateMany with skip: a refused row keeps its geometry, the rest are written", async () => {
      const a = await seedOne(POLYGON);
      const b = await seedOne(POLYGON);
      const c = await seedOne(null);

      const refused = await a.repo.updateMany(
        entityId,
        [
          { entityRecordId: a.erId, normalizedData: { boundary: null } },
          {
            entityRecordId: b.erId,
            normalizedData: { boundary: "" },
            isValid: false,
          },
          { entityRecordId: c.erId, normalizedData: { boundary: ARCGIS } },
        ],
        db,
        { onRejectedGeometry: "skip" }
      );

      expect(refused).toEqual([
        expect.objectContaining({
          sourceId: b.erId,
          code: "GEOMETRY_INVALID_ON_IMPORT",
          fields: ["boundary"],
        }),
      ]);
      expect(await a.read()).toBeNull();
      expect((await b.read())?.type).toBe("Polygon");
      expect(await isValidOf(b.erId)).toBe(false);
      const [lng] = ((await c.read()) as { coordinates: number[][][] })
        .coordinates[0][0];
      expect(lng).toBeGreaterThan(-75);
      expect(lng).toBeLessThan(-73);
    });

    it("updateMany by default refuses the whole call: a 400, no row changed", async () => {
      const a = await seedOne(POLYGON);
      const b = await seedOne(POLYGON);

      await expect(
        a.repo.updateMany(
          entityId,
          [
            {
              entityRecordId: a.erId,
              normalizedData: { boundary: null },
              isValid: false,
            },
            { entityRecordId: b.erId, normalizedData: { boundary: "" } },
          ],
          db
        )
      ).rejects.toMatchObject({
        status: 400,
        code: "GEOMETRY_INVALID_ON_IMPORT",
      });

      expect((await a.read())?.type).toBe("Polygon");
      expect(await isValidOf(a.erId)).toBe(true);
    });
  });

  describe("two geometry columns sharing a long prefix (#804)", () => {
    // Both column names share their first 21 characters, which was all the
    // pre-#804 index name kept of them, so the second index was never made.
    async function addGeometryMapping(key: string): Promise<void> {
      const now = Date.now();
      const colDefId = generateId();
      const dbTyped = db as ReturnType<typeof drizzle>;
      await dbTyped.insert(schema.columnDefinitions).values({
        id: colDefId,
        organizationId: orgId,
        key,
        label: key,
        type: "geometry",
        description: null,
        validationPattern: null,
        validationMessage: null,
        canonicalFormat: null,
        system: false,
        geoRole: null,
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
        connectorEntityId: entityId,
        columnDefinitionId: colDefId,
        sourceField: key,
        isPrimaryKey: false,
        normalizedKey: key,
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
    }

    /** GiST-indexed column name → index name, read from the catalog. */
    async function gistIndexes(): Promise<Map<string, string>> {
      const rows = (await db.execute(sql`
        SELECT a.attname AS column_name, i.relname AS index_name
        FROM pg_index x
        JOIN pg_class t ON t.oid = x.indrelid
        JOIN pg_class i ON i.oid = x.indexrelid
        JOIN pg_am am ON am.oid = i.relam AND am.amname = 'gist'
        JOIN pg_attribute a
          ON a.attrelid = t.oid AND a.attnum = ANY (x.indkey)
        WHERE t.relname = ${`er__${entityId}`}
      `)) as unknown as Array<{ column_name: string; index_name: string }>;
      return new Map(rows.map((r) => [r.column_name, r.index_name]));
    }

    beforeEach(async () => {
      await addGeometryMapping("parcel_boundary_polygon_a");
      await addGeometryMapping("parcel_boundary_polygon_b");
      await reconciler.reconcileEntity(entityId, db);
    });

    it("indexes each column under its own name", async () => {
      const indexes = await gistIndexes();
      expect(indexes.get("c_parcel_boundary_polygon_a")).toBe(
        gistIndexName(entityId, "c_parcel_boundary_polygon_a")
      );
      expect(indexes.get("c_parcel_boundary_polygon_b")).toBe(
        gistIndexName(entityId, "c_parcel_boundary_polygon_b")
      );
      expect(indexes.size).toBe(3);
    });

    const A = "c_parcel_boundary_polygon_a";
    const B = "c_parcel_boundary_polygon_b";
    const table = () => `er__${entityId}`;

    async function catalogColumn(columnName: string) {
      const [col] = await (db as ReturnType<typeof drizzle>)
        .select()
        .from(schema.wideTableColumns)
        .where(
          and(
            eq(schema.wideTableColumns.connectorEntityId, entityId),
            eq(schema.wideTableColumns.columnName, columnName)
          )
        );
      return col;
    }

    async function convertToJson(columnName: string): Promise<void> {
      const col = await catalogColumn(columnName);
      await reconciler.convertGeometryColumnType(
        entityId,
        { id: col.id, columnName: col.columnName },
        false,
        "test-system",
        db
      );
    }

    async function dropIndexOf(columnName: string): Promise<void> {
      await db.execute(
        sql.raw(`DROP INDEX "${gistIndexName(entityId, columnName)}"`)
      );
    }

    /** Index `columnName` under its pre-#804, truncated name. */
    async function legacyIndex(columnName: string): Promise<string> {
      const name = `${table()}__${columnName}_gist`.slice(0, 63);
      await db.execute(
        sql.raw(
          `CREATE INDEX "${name}" ON "${table()}" USING GIST ("${columnName}")`
        )
      );
      return name;
    }

    const migration = readFileSync(
      join(process.cwd(), "drizzle/0123_backfill-wide-table-gist-indexes.sql"),
      "utf8"
    );
    async function runMigration(): Promise<void> {
      for (const statement of migration.split("--> statement-breakpoint")) {
        await connection.unsafe(statement);
      }
    }

    it("converting one to jsonb leaves the other's index", async () => {
      await convertToJson(B);

      const indexes = await gistIndexes();
      expect(indexes.has(B)).toBe(false);
      expect(indexes.get(A)).toBe(gistIndexName(entityId, A));
    });

    it("converting drops an index created under a pre-#804 name", async () => {
      await dropIndexOf(B);
      await legacyIndex(B);

      // jsonb has no default GiST opclass, so a surviving index fails the ALTER.
      await convertToJson(B);
      expect((await gistIndexes()).has(B)).toBe(false);
    });

    it("converting never drops a multi-column index", async () => {
      await db.execute(
        sql.raw(
          `CREATE INDEX "${table()}__pair_gist" ON "${table()}" USING GIST ("${A}", "${B}")`
        )
      );

      // The pair index still covers B, so the ALTER refuses rather than the
      // drop taking an index A also uses.
      await expect(convertToJson(B)).rejects.toThrow();
      const pair = (await db.execute(
        sql`SELECT 1 FROM pg_indexes WHERE indexname = ${`${table()}__pair_gist`}`
      )) as unknown as unknown[];
      expect(pair).toHaveLength(1);
    });

    describe("a column created before #801 (catalog name over 63 bytes)", () => {
      // Postgres stored the physical name truncated; the catalog kept it whole.
      const LONG = "c_" + "x".repeat(70);
      const PHYSICAL = LONG.slice(0, 63);

      beforeEach(async () => {
        await dropIndexOf(B);
        await db.execute(
          sql.raw(
            `ALTER TABLE "${table()}" RENAME COLUMN "${B}" TO "${PHYSICAL}"`
          )
        );
        const col = await catalogColumn(B);
        await (db as ReturnType<typeof drizzle>)
          .update(schema.wideTableColumns)
          .set({ columnName: LONG })
          .where(eq(schema.wideTableColumns.id, col.id));
      });

      it("names its index from the stored name, as 0123 does", async () => {
        await runMigration();
        expect((await gistIndexes()).get(PHYSICAL)).toBe(
          gistIndexName(entityId, LONG)
        );
      });

      it("converting to jsonb finds and drops its index", async () => {
        await legacyIndex(PHYSICAL);
        await convertToJson(LONG);
        expect((await gistIndexes()).has(PHYSICAL)).toBe(false);
      });
    });

    describe("migration 0123", () => {
      it("indexes the column a collision left bare", async () => {
        await dropIndexOf(B);
        await runMigration();
        expect((await gistIndexes()).get(B)).toBe(gistIndexName(entityId, B));
      });

      it("leaves a column's legacy-named index alone", async () => {
        await dropIndexOf(A);
        const legacy = await legacyIndex(A);
        await runMigration();

        const indexes = await gistIndexes();
        expect(indexes.get(A)).toBe(legacy);
        expect(indexes.size).toBe(3);
      });

      it("skips a retired column", async () => {
        await dropIndexOf(B);
        const col = await catalogColumn(B);
        await (db as ReturnType<typeof drizzle>)
          .update(schema.wideTableColumns)
          .set({ retiredAt: Date.now() })
          .where(eq(schema.wideTableColumns.id, col.id));

        await runMigration();
        expect((await gistIndexes()).has(B)).toBe(false);
      });

      it("skips a deleted entity's table", async () => {
        await dropIndexOf(B);
        await (db as ReturnType<typeof drizzle>)
          .update(schema.connectorEntities)
          .set({ deleted: Date.now(), deletedBy: "test-system" })
          .where(eq(schema.connectorEntities.id, entityId));

        await runMigration();
        expect((await gistIndexes()).has(B)).toBe(false);
      });

      it("is a no-op on a second run", async () => {
        await dropIndexOf(B);
        await runMigration();
        const once = await gistIndexes();
        await runMigration();
        expect(await gistIndexes()).toEqual(once);
      });
    });
  });

  // #1470: a spatial condition can fail on a shape with a coordinate that
  // isn't a finite number, so no wide table ever holds one.
  describe("a shape with a coordinate that isn't a finite number (#1470)", () => {
    const table = () => `er__${entityId}`;
    const COLUMN = "c_boundary";
    const checkName = (column: string) =>
      `er__${entityId}__${createHash("md5").update(column).digest("hex").slice(0, 14)}_finite`;

    const NON_FINITE: Array<[string, string]> = [
      [
        "an infinite coordinate",
        `ST_SetSRID(ST_MakeLine(ST_MakePoint(0, 0), ST_MakePoint('Infinity'::float8, 0)), 4326)`,
      ],
      [
        "a negative infinite coordinate",
        `ST_SetSRID(ST_MakePoint(0, '-Infinity'::float8), 4326)`,
      ],
      [
        "a NaN coordinate",
        `ST_SetSRID(ST_MakeLine(ARRAY[ST_MakePoint('NaN'::float8, 0), ST_MakePoint(0, 0), ST_MakePoint(1, 0)]), 4326)`,
      ],
      [
        "a NaN coordinate in a hole",
        `ST_MakePolygon(ST_SetSRID(ST_MakeLine(ARRAY[ST_MakePoint(0,0), ST_MakePoint(4,0), ST_MakePoint(4,4), ST_MakePoint(0,0)]), 4326), ARRAY[ST_SetSRID(ST_MakeLine(ARRAY[ST_MakePoint(1,1), ST_MakePoint('NaN'::float8,1), ST_MakePoint(2,2), ST_MakePoint(1,1)]), 4326)])`,
      ],
      [
        "a NaN coordinate in a collection member",
        `ST_Collect(ARRAY['SRID=4326;POLYGON((0 0,1 0,1 1,0 0))'::geometry, ST_SetSRID(ST_MakePoint('NaN'::float8, 0), 4326)])`,
      ],
    ];

    async function finiteChecks() {
      return (await db.execute(sql`
        SELECT conname, pg_get_constraintdef(oid) AS def FROM pg_constraint
        WHERE conrelid = to_regclass(${`"${table()}"`})
          AND conname LIKE ${"%\\_finite"}
        ORDER BY conname
      `)) as unknown as Array<{ conname: string; def: string }>;
    }

    /** A record and its wide row, with `geomSql` as the shape. */
    async function insertRow(sourceId: string, geomSql: string) {
      const now = Date.now();
      const id = `er-${sourceId}-${generateId().slice(0, 8)}`;
      await (db as ReturnType<typeof drizzle>)
        .insert(schema.entityRecords)
        .values({
          id,
          organizationId: orgId,
          connectorEntityId: entityId,
          data: {},
          sourceId,
          checksum: "chk",
          syncedAt: now,
          origin: "sync",
          validationErrors: null,
          isValid: true,
          created: now,
          createdBy: "test-system",
          updated: null,
          updatedBy: null,
          deleted: null,
          deletedBy: null,
        } as never);
      await db.execute(
        sql.raw(
          `INSERT INTO "${table()}" ("entity_record_id", "organization_id", "synced_at", "is_valid", "source_id", "${COLUMN}") ` +
            `VALUES ('${id}', '${orgId}', ${now}, true, '${sourceId}', ${geomSql})`
        )
      );
      return id;
    }

    async function shapes() {
      return (await db.execute(
        sql.raw(
          `SELECT "source_id", ST_AsText("${COLUMN}") AS shape FROM "${table()}" ORDER BY "source_id"`
        )
      )) as unknown as Array<{ source_id: string; shape: string | null }>;
    }

    beforeEach(async () => {
      await reconciler.reconcileEntity(entityId, db);
    });

    it("a geometry column holds finite shapes from when it's added", async () => {
      expect((await finiteChecks()).map((c) => c.conname)).toEqual([
        checkName(COLUMN),
      ]);
    });

    it.each(NON_FINITE)("refuses a shape with %s", async (_label, geomSql) => {
      await expect(insertRow("bad", geomSql)).rejects.toMatchObject({
        cause: expect.objectContaining({ code: "23514" }),
      });
    });

    it.each([
      [
        "far outside the map's range",
        `'SRID=4326;LINESTRING(1e300 1e300, -1e300 -1e300)'::geometry`,
      ],
      ["tiny", `'SRID=4326;POINT(1e-300 5)'::geometry`],
      ["empty", `'SRID=4326;GEOMETRYCOLLECTION EMPTY'::geometry`],
    ])("keeps a finite shape that is %s", async (_label, geomSql) => {
      await insertRow("ok", geomSql);
      expect((await shapes()).map((r) => r.source_id)).toEqual(["ok"]);
    });

    // #1470: a wide table holds only the kinds of shape the boot check
    // covers: points, lines, polygons, their multi forms and collections
    // of them.
    const kindChecks = async () =>
      (
        (await db.execute(sql`
          SELECT conname FROM pg_constraint
          WHERE conrelid = to_regclass(${`"${table()}"`})
            AND conname LIKE ${"%\\_kind"}
        `)) as unknown as Array<{ conname: string }>
      ).map((c) => c.conname);
    const kindCheckName = (column: string) =>
      `er__${entityId}__${createHash("md5").update(column).digest("hex").slice(0, 14)}_kind`;

    const UNSUPPORTED: Array<[string, string]> = [
      ["a curve", `'SRID=4326;CIRCULARSTRING(0 0, 1 1, 2 0)'::geometry`],
      [
        "a curved polygon",
        `'SRID=4326;CURVEPOLYGON(CIRCULARSTRING(0 0, 4 0, 4 4, 0 4, 0 0))'::geometry`,
      ],
      [
        "a collection holding a triangle",
        `'SRID=4326;GEOMETRYCOLLECTION(POINT(1 1), TRIANGLE((0 0, 1 0, 1 1, 0 0)))'::geometry`,
      ],
    ];

    it("a geometry column holds only the supported kinds of shape from when it's added", async () => {
      expect(await kindChecks()).toEqual([kindCheckName(COLUMN)]);
    });

    it.each(UNSUPPORTED)(
      "refuses a shape that is %s",
      async (_label, geomSql) => {
        await expect(insertRow("bad", geomSql)).rejects.toMatchObject({
          cause: expect.objectContaining({ code: "23514" }),
        });
      }
    );

    it("ensureTable blanks a shape of a kind it doesn't hold, then holds the column to the supported kinds", async () => {
      await db.execute(
        sql.raw(
          `ALTER TABLE "${table()}" DROP CONSTRAINT "${kindCheckName(COLUMN)}"`
        )
      );
      await insertRow("a-fine", `'SRID=4326;POINT(1 2)'::geometry`);
      await insertRow("b-bad", UNSUPPORTED[0]![1]);

      await reconciler.ensureTable(entityId, db);
      await reconciler.ensureTable(entityId, db);

      expect(await shapes()).toEqual([
        { source_id: "a-fine", shape: "POINT(1 2)" },
        { source_id: "b-bad", shape: null },
      ]);
      expect(await kindChecks()).toEqual([kindCheckName(COLUMN)]);
    });

    it("converting to json drops the kind check, and converting back restores it", async () => {
      const [col] = await (db as ReturnType<typeof drizzle>)
        .select()
        .from(schema.wideTableColumns)
        .where(eq(schema.wideTableColumns.connectorEntityId, entityId));
      const convert = (toGeometry: boolean) =>
        reconciler.convertGeometryColumnType(
          entityId,
          { id: col!.id, columnName: col!.columnName },
          toGeometry,
          "test-system",
          db
        );
      await convert(false);
      expect(await kindChecks()).toEqual([]);
      await convert(true);
      expect(await kindChecks()).toEqual([kindCheckName(COLUMN)]);
    });

    it("converting back from json blanks a value whose number is past the range of a coordinate, and keeps the others", async () => {
      const [col] = await (db as ReturnType<typeof drizzle>)
        .select()
        .from(schema.wideTableColumns)
        .where(eq(schema.wideTableColumns.connectorEntityId, entityId));
      const convert = (toGeometry: boolean) =>
        reconciler.convertGeometryColumnType(
          entityId,
          { id: col!.id, columnName: col!.columnName },
          toGeometry,
          "test-system",
          db
        );
      await insertRow("a-fine", `'SRID=4326;POINT(1 2)'::geometry`);
      await insertRow("b-big", `'SRID=4326;POINT(3 4)'::geometry`);
      await convert(false);
      await db.execute(
        sql.raw(
          `UPDATE "${table()}" SET "${COLUMN}" = jsonb_build_object('type', 'LineString', 'coordinates', jsonb_build_array(jsonb_build_array(0, 0), jsonb_build_array(1e400::numeric + 0.5, 0))) WHERE "source_id" = 'b-big'`
        )
      );

      await convert(true);

      expect(await shapes()).toEqual([
        { source_id: "a-fine", shape: "POINT(1 2)" },
        { source_id: "b-big", shape: null },
      ]);
      expect(await kindChecks()).toEqual([kindCheckName(COLUMN)]);
      expect(await finiteChecks()).toHaveLength(1);
    });

    it("ensureTable blanks a non-finite shape, then holds the column to finite shapes", async () => {
      const [{ def }] = await finiteChecks();
      await db.execute(
        sql.raw(
          `ALTER TABLE "${table()}" DROP CONSTRAINT "${checkName(COLUMN)}"`
        )
      );
      await insertRow("a-fine", `'SRID=4326;POINT(1 2)'::geometry`);
      await insertRow("b-bad", NON_FINITE[2]![1]);

      await reconciler.ensureTable(entityId, db);
      await reconciler.ensureTable(entityId, db);

      expect(await shapes()).toEqual([
        { source_id: "a-fine", shape: "POINT(1 2)" },
        { source_id: "b-bad", shape: null },
      ]);
      expect(await finiteChecks()).toEqual([
        { conname: checkName(COLUMN), def },
      ]);
    });

    it("converting to json drops the check, and converting back restores it", async () => {
      const [{ def }] = await finiteChecks();
      const [col] = await (db as ReturnType<typeof drizzle>)
        .select()
        .from(schema.wideTableColumns)
        .where(eq(schema.wideTableColumns.connectorEntityId, entityId));
      const convert = (toGeometry: boolean) =>
        reconciler.convertGeometryColumnType(
          entityId,
          { id: col!.id, columnName: col!.columnName },
          toGeometry,
          "test-system",
          db
        );
      await insertRow("a", `'SRID=4326;POINT(1 2)'::geometry`);

      await convert(false);
      expect(await finiteChecks()).toEqual([]);

      await convert(true);
      expect(await finiteChecks()).toEqual([
        { conname: checkName(COLUMN), def },
      ]);
      expect(await shapes()).toEqual([{ source_id: "a", shape: "POINT(1 2)" }]);
    });

    it.each([
      ["with a NaN coordinate", "SRID=4326;LINESTRING(0 0, NaN 0)"],
      ["that is a curve", "SRID=4326;CIRCULARSTRING(0 0, 1 1, 2 0)"],
    ])(
      "a transform writing a shape %s writes nothing for its batch",
      async (_label, bad) => {
        await expect(
          BulkTransformService.upsertSuccesses({
            targetConnectorEntityId: entityId,
            organizationId: orgId,
            jobId: generateId(),
            successes: [
              {
                sourceKey: "a-fine",
                value: { [COLUMN]: "SRID=4326;POINT(1 2)" },
              },
              {
                sourceKey: "b-bad",
                value: { [COLUMN]: bad },
              },
            ],
            userId: "test-system",
            sourcePortalId: null,
          })
        ).rejects.toThrow();
        expect(await shapes()).toEqual([]);
      }
    );
  });

  describe("a bulk transform writing a shape with a height (#1514)", () => {
    const SHAPE = "c_boundary";
    const KEY = "c_parcel";
    const PASS = "0a1b2c3d";
    /** As a SQL projection, a GeoJSON value and a line that isn't flat. */
    const VALUES = [
      ["a", "POINT Z (1 2 3)"],
      ["b", { type: "Point", coordinates: [3, 4, 5] }],
      ["c", "SRID=4326;LINESTRING ZM (0 0 1 9, 1 1 2 9)"],
      ["d", null],
    ] as const;
    const FLAT = [
      ["a", "SRID=4326;POINT(1 2)", { type: "Point", coordinates: [1, 2] }],
      ["b", "SRID=4326;POINT(3 4)", { type: "Point", coordinates: [3, 4] }],
      [
        "c",
        "SRID=4326;LINESTRING(0 0,1 1)",
        {
          type: "LineString",
          coordinates: [
            [0, 0],
            [1, 1],
          ],
        },
      ],
      ["d", null, null],
    ];

    beforeEach(async () => {
      const now = Date.now();
      const audit = {
        created: now,
        createdBy: "test-system",
        updated: null,
        updatedBy: null,
        deleted: null,
        deletedBy: null,
      };
      const dbTyped = db as ReturnType<typeof drizzle>;
      const columnDefinitionId = generateId();
      await dbTyped.insert(schema.columnDefinitions).values({
        id: columnDefinitionId,
        organizationId: orgId,
        key: "parcel",
        label: "Parcel",
        type: "string",
        system: false,
        ...audit,
      } as never);
      await dbTyped.insert(schema.fieldMappings).values({
        id: generateId(),
        organizationId: orgId,
        connectorEntityId: entityId,
        columnDefinitionId,
        sourceField: "parcel",
        isPrimaryKey: false,
        normalizedKey: "parcel",
        required: false,
        ...audit,
      } as never);
      await reconciler.reconcileEntity(entityId, db);
    });

    const upsert = (
      successes: Array<{ sourceKey: string; value: Record<string, unknown> }>
    ) =>
      BulkTransformService.upsertSuccesses({
        targetConnectorEntityId: entityId,
        organizationId: orgId,
        jobId: generateId(),
        successes,
        userId: "test-system",
        sourcePortalId: null,
      });

    /** Records `a` to `d`, each with its own key and no shape. */
    const seedRecords = () =>
      upsert(
        VALUES.map(([key]) => ({ sourceKey: key, value: { [KEY]: key } }))
      );

    /** Each record's stored shape, and the shape in its data. */
    const stored = async () =>
      (
        (await db.execute(sql`
          SELECT w."source_id", ST_AsEWKT(w.${sql.identifier(SHAPE)}) AS shape,
            er."data"->'boundary' AS data
          FROM ${sql.identifier(`er__${entityId}`)} w
          JOIN "entity_records" er ON er."id" = w."entity_record_id"
          ORDER BY w."source_id"
        `)) as unknown as Array<{
          source_id: string;
          shape: string | null;
          data: { type: string; coordinates: unknown } | null;
        }>
      ).map((r) => [
        r.source_id,
        r.shape,
        r.data && { type: r.data.type, coordinates: r.data.coordinates },
      ]);

    it("stores it flat on another entity's records, by key", async () => {
      await upsert(
        VALUES.map(([key, shape]) => ({
          sourceKey: key,
          value: { [SHAPE]: shape },
        }))
      );
      expect(await stored()).toEqual(FLAT);
    });

    it("stores it flat on the source's own records", async () => {
      await seedRecords();
      const rows = await (db as ReturnType<typeof drizzle>)
        .select({
          id: schema.entityRecords.id,
          sourceId: schema.entityRecords.sourceId,
        })
        .from(schema.entityRecords)
        .where(eq(schema.entityRecords.connectorEntityId, entityId));
      await BulkTransformService.updateInPlace({
        connectorEntityId: entityId,
        organizationId: orgId,
        jobId: generateId(),
        successes: VALUES.map(([key, shape]) => ({
          recordId: rows.find((r) => r.sourceId === key)!.id,
          value: { [SHAPE]: shape },
        })),
        userId: "test-system",
      });
      expect(await stored()).toEqual(FLAT);
    });

    it("stores it flat on the records a column matches", async () => {
      await seedRecords();
      const jobId = generateId();
      try {
        await BulkTransformService.buildMatchTables({
          jobId,
          pass: PASS,
          organizationId: orgId,
          matchBy: [
            { targetConnectorEntityId: entityId, column: KEY, pgType: "text" },
          ],
        });
        await BulkTransformService.fillByColumn({
          targetConnectorEntityId: entityId,
          organizationId: orgId,
          jobId,
          matchIndex: 0,
          pass: PASS,
          pgType: "text",
          successes: VALUES.map(([key, shape]) => ({
            sourceKey: key,
            value: { [SHAPE]: shape },
          })),
          userId: "test-system",
        });
      } finally {
        await BulkTransformService.dropMatchTables(jobId, PASS);
      }
      expect(await stored()).toEqual(FLAT);
    });

    it("accepts it as a constant, and still refuses text that isn't a shape", async () => {
      const type = "geometry(Geometry, 4326)";
      const can = (value: string) =>
        BulkTransformService.canCastConstant(value, type);
      expect(await can('{"type":"Point","coordinates":[1,2,3]}')).toBe(true);
      expect(await can("not a shape")).toBe(false);
    });
  });
});
