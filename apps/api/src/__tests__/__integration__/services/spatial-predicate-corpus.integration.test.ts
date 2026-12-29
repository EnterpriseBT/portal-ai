/**
 * #1470: on this database's spatial library, every condition the join form
 * allows runs over every ordered pair of the shape corpus without an error,
 * so the boot check passes. The corpus holds finite shapes only, because a
 * wide table refuses any other: that refusal is pinned here too.
 */
import { describe, it, expect, afterEach, afterAll } from "@jest/globals";
import { sql } from "drizzle-orm";

import { db } from "../../../db/client.js";
import { SPATIAL_SHAPE_CORPUS } from "../../../constants/spatial-shape-corpus.constants.js";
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
