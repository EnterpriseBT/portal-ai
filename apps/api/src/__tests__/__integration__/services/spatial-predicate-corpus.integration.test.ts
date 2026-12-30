/**
 * #1470: on this database's spatial library, every condition the join form
 * allows runs over every ordered pair of the shape corpus without an error,
 * so the boot check passes. The corpus holds finite shapes only, because a
 * wide table refuses any other: that refusal is pinned here too.
 */
import { describe, it, expect, afterEach, afterAll } from "@jest/globals";
import { sql } from "drizzle-orm";

import { db } from "../../../db/client.js";
import {
  SPATIAL_SHAPE_CORPUS,
  SUPPORTED_SHAPE_KINDS,
} from "../../../constants/spatial-shape-corpus.constants.js";
import { SpatialPredicateCheckService } from "../../../services/spatial-predicate-check.service.js";

describe("the spatial shape corpus (#1470)", () => {
  afterEach(() => SpatialPredicateCheckService.resetForTests());
  afterAll(() => SpatialPredicateCheckService.resetForTests());

  it("covers the shapes a wide table can hold that a condition finds hardest", () => {
    const labels = SPATIAL_SHAPE_CORPUS.map((s) => s.label).join(" ");
    for (const kind of [
      "bowtie",
      "spike",
      "hole",
      "collection",
      "empty point",
      "empty polygon",
      "empty collection",
      "repaired",
      "world",
      "out of range",
    ]) {
      expect(labels).toContain(kind);
    }
  });

  it.each(SPATIAL_SHAPE_CORPUS.map((s) => [s.label, s.sql] as const))(
    "%s is a finite shape a wide table can hold",
    async (_label, shapeSql) => {
      const [row] = (await db.execute(
        sql.raw(
          `SELECT ST_Length(ST_MakeLine(ARRAY[ST_Points(ST_Scale(g, 1e-160, 1e-160)), ST_Points(ST_Scale(g, 1e-160, 1e-160))])) < 'Infinity'::float8 AS finite, ST_SRID(g) AS srid FROM (SELECT (${shapeSql})::geometry AS g) s`
        )
      )) as unknown as Array<{ finite: boolean | null; srid: number }>;
      expect(row!.finite).not.toBe(false);
      expect(Number(row!.srid)).toBe(4326);
    }
  );

  // #1470: a wide table holds only the kinds of shape the set covers, so
  // every shape it can hold is one the check has run its conditions over.
  it("covers every kind of shape a wide table holds, and only those", async () => {
    const rows = (await db.execute(
      sql.raw(
        `SELECT DISTINCT GeometryType(g) AS kind FROM (VALUES ${SPATIAL_SHAPE_CORPUS.map(
          (shape) => `((${shape.sql})::geometry)`
        ).join(", ")}) s(g) ORDER BY 1`
      )
    )) as unknown as Array<{ kind: string }>;
    expect(rows.map((r) => r.kind)).toEqual([...SUPPORTED_SHAPE_KINDS].sort());
  });

  it.each(SPATIAL_SHAPE_CORPUS.map((s) => [s.label, s.sql] as const))(
    "%s is of a kind a wide table holds",
    async (_label, shapeSql) => {
      const [row] = (await db.execute(
        sql.raw(
          `SELECT portalai_supported_shape((${shapeSql})::geometry) AS ok`
        )
      )) as unknown as Array<{ ok: boolean }>;
      expect(row!.ok).toBe(true);
    }
  );

  it.each<[string, boolean]>([
    ...SUPPORTED_SHAPE_KINDS.map((kind): [string, boolean] => [kind, true]),
    ["a curve", false],
    ["a compound curve", false],
    ["a curved polygon", false],
    ["a multi-curve", false],
    ["a multi-surface", false],
    ["a triangle", false],
    ["a triangulated surface", false],
    ["a polyhedral surface", false],
    ["a point with a measure", false],
    ["a collection holding a curve", false],
    ["a collection holding a polyhedral surface", false],
    ["a nested collection holding a triangle", false],
  ])("a wide table holds %s: %s", async (kind, expected) => {
    const SAMPLES: Record<string, string> = {
      POINT: "POINT(1 1)",
      LINESTRING: "LINESTRING(0 0, 1 1)",
      POLYGON: "POLYGON((0 0, 1 0, 1 1, 0 0))",
      MULTIPOINT: "MULTIPOINT((0 0), (1 1))",
      MULTILINESTRING: "MULTILINESTRING((0 0, 1 1))",
      MULTIPOLYGON: "MULTIPOLYGON(((0 0, 1 0, 1 1, 0 0)))",
      GEOMETRYCOLLECTION:
        "GEOMETRYCOLLECTION(POINT(1 1), GEOMETRYCOLLECTION(LINESTRING(0 0, 1 1)))",
      "a curve": "CIRCULARSTRING(0 0, 1 1, 2 0)",
      "a compound curve": "COMPOUNDCURVE((0 0, 1 1))",
      "a curved polygon":
        "CURVEPOLYGON(CIRCULARSTRING(0 0, 4 0, 4 4, 0 4, 0 0))",
      "a multi-curve": "MULTICURVE((0 0, 5 5))",
      "a multi-surface": "MULTISURFACE(((0 0, 1 0, 1 1, 0 0)))",
      "a triangle": "TRIANGLE((0 0, 1 0, 1 1, 0 0))",
      "a triangulated surface": "TIN(((0 0 0, 0 1 0, 1 1 0, 0 0 0)))",
      "a polyhedral surface":
        "POLYHEDRALSURFACE(((0 0 0, 0 1 0, 1 1 0, 0 0 0)))",
      "a point with a measure": "POINT M (1 1 1)",
      "a collection holding a curve":
        "GEOMETRYCOLLECTION(POINT(1 1), CIRCULARSTRING(0 0, 1 1, 2 0))",
      "a collection holding a polyhedral surface":
        "GEOMETRYCOLLECTION(POLYHEDRALSURFACE(((0 0 0, 0 1 0, 1 1 0, 0 0 0))))",
      "a nested collection holding a triangle":
        "GEOMETRYCOLLECTION(GEOMETRYCOLLECTION(TRIANGLE((0 0, 1 0, 1 1, 0 0))))",
    };
    const [row] = (await db.execute(
      sql`SELECT portalai_supported_shape(ST_GeomFromText(${SAMPLES[kind]!}, 4326)) AS ok`
    )) as unknown as Array<{ ok: boolean }>;
    expect(row!.ok).toBe(expected);
  });

  it.each(SpatialPredicateCheckService.PROBES.map((p) => [p.label, p.sql]))(
    "%s runs over every pair without an error",
    async (_label, probeSql) => {
      await expect(db.execute(sql.raw(probeSql))).resolves.toBeDefined();
    }
  );

  it("passes the boot check here, so joins may run without their barriers", async () => {
    const probe = await SpatialPredicateCheckService.checkAtBoot();
    expect(probe).toMatchObject({ ok: true });
    expect(SpatialPredicateCheckService.joinsAllowed()).toBe(true);
  });

  /** The boot check run inside a transaction that `setup` changes first,
   *  rolled back after, so the change never outlives the test. */
  async function checkWith(setup: string[]) {
    let probe: Awaited<
      ReturnType<typeof SpatialPredicateCheckService.checkAtBoot>
    > | null = null;
    await db
      .transaction(async (tx) => {
        for (const statement of setup) await tx.execute(sql.raw(statement));
        probe = await SpatialPredicateCheckService.checkAtBoot(
          async (statement) =>
            (await tx.execute(sql.raw(statement))) as unknown as unknown[]
        );
        throw new Error("__rollback__");
      })
      .catch((err: Error) => {
        if (err.message !== "__rollback__") throw err;
      });
    return probe!;
  }

  it.each(["_finite", "_kind"])(
    "keeps joins barriered while a wide table's geometry column lacks its %s check",
    async (missing) => {
      const table = `er__probe_${Date.now()}`;
      const checks: Record<string, string> = {
        _finite: `CHECK (ST_IsEmpty(g) OR TRUE)`,
        _kind: `CHECK (portalai_supported_shape(g))`,
      };
      const probe = await checkWith([
        `CREATE TABLE "${table}" (g geometry(Geometry, 4326))`,
        ...Object.entries(checks)
          .filter(([suffix]) => suffix !== missing)
          .map(
            ([suffix, check]) =>
              `ALTER TABLE "${table}" ADD CONSTRAINT "${table}__probe${suffix}" ${check}`
          ),
      ]);
      expect(probe).toMatchObject({ ok: false });
      expect((probe as { reason: string }).reason).toMatch(/column/);
      expect(SpatialPredicateCheckService.joinsAllowed()).toBe(false);
    }
  );

  it("passes while every wide table's geometry column has both its checks", async () => {
    const table = `er__probe_${Date.now()}`;
    const probe = await checkWith([
      `CREATE TABLE "${table}" (g geometry(Geometry, 4326))`,
      `ALTER TABLE "${table}" ADD CONSTRAINT "${table}__probe_finite" CHECK (ST_IsEmpty(g) OR TRUE)`,
      `ALTER TABLE "${table}" ADD CONSTRAINT "${table}__probe_kind" CHECK (portalai_supported_shape(g))`,
    ]);
    expect(probe).toMatchObject({ ok: true });
  });

  it("keeps joins barriered when the database's shape rule holds a kind it should refuse", async () => {
    const probe = await checkWith([
      `CREATE OR REPLACE FUNCTION portalai_supported_shape(g geometry) RETURNS boolean LANGUAGE sql IMMUTABLE AS $$ SELECT g IS NOT NULL OR NULL $$`,
    ]);
    expect(probe).toMatchObject({ ok: false });
    expect((probe as { reason: string }).reason).toMatch(/refuse/);
    expect(SpatialPredicateCheckService.joinsAllowed()).toBe(false);
  });

  it.each([
    [
      "infinite",
      `ST_SetSRID(ST_MakeLine(ST_MakePoint(0, 0), ST_MakePoint('Infinity'::float8, 0)), 4326)`,
    ],
    ["NaN", `ST_SetSRID(ST_MakePoint('NaN'::float8, 0), 4326)`],
  ])(
    "a wide table refuses a shape with a %s coordinate, so the corpus needs none",
    async (_label, shapeSql) => {
      const table = `er__corpus_${Date.now()}`;
      await db.execute(
        sql.raw(
          `CREATE TEMP TABLE "${table}" ("g" geometry(Geometry, 4326), ` +
            `CONSTRAINT "${table}_finite" CHECK (ST_Length(ST_MakeLine(ARRAY[ST_Points(ST_Scale("g", 1e-160, 1e-160)), ST_Points(ST_Scale("g", 1e-160, 1e-160))])) < 'Infinity'::float8))`
        )
      );
      try {
        await expect(
          db.execute(sql.raw(`INSERT INTO "${table}" VALUES (${shapeSql})`))
        ).rejects.toMatchObject({
          cause: expect.objectContaining({ code: "23514" }),
        });
      } finally {
        await db.execute(sql.raw(`DROP TABLE IF EXISTS "${table}"`));
      }
    }
  );
});
