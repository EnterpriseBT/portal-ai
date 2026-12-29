/**
 * #1470: the check that decides whether a join of two views on a spatial
 * condition may run without its views' barriers. It reads the spatial
 * library's version and runs each condition over a set of shapes; anything
 * short of a clean pass keeps the barriers, and it never throws.
 */
import { describe, it, expect, beforeEach } from "@jest/globals";

import { SpatialPredicateCheckService } from "../../services/spatial-predicate-check.service.js";

describe("SpatialPredicateCheckService (#1470)", () => {
  beforeEach(() => SpatialPredicateCheckService.resetForTests());

  it.each([
    ["3.13.0", true],
    ["3.13.0-CAPI-1.19.0", true],
    ["3.14.1-CAPI-1.20.5", true],
    ["4.0.0", true],
    ["3.12.2-CAPI-1.18.2", false],
    ["3.9.4", false],
    ["2.13.0", false],
    ["not a version", false],
  ])("version %s meets the minimum: %s", (version, expected) => {
    expect(SpatialPredicateCheckService.meetsMinimum(version)).toBe(expected);
  });

  it("allows no join before a check has passed", () => {
    expect(SpatialPredicateCheckService.joinsAllowed()).toBe(false);
  });

  it("allows joins after a passing check, and forgets it on reset", async () => {
    const ran: string[] = [];
    const probe = await SpatialPredicateCheckService.checkAtBoot(
      async (statement) => {
        ran.push(statement);
        return statement.includes("postgis_geos_version")
          ? [{ v: "3.14.1-CAPI-1.20.5" }]
          : [{ n: 0 }];
      }
    );
    expect(probe).toEqual({ ok: true, geos: "3.14.1-CAPI-1.20.5" });
    expect(ran).toHaveLength(2 + SpatialPredicateCheckService.PROBES.length);
    expect(ran).toContain(SpatialPredicateCheckService.COVERAGE.sql);
    expect(SpatialPredicateCheckService.joinsAllowed()).toBe(true);

    SpatialPredicateCheckService.resetForTests();
    expect(SpatialPredicateCheckService.joinsAllowed()).toBe(false);
  });

  it("keeps joins barriered under an old spatial library, running no shape", async () => {
    let shapesRun = 0;
    const probe = await SpatialPredicateCheckService.checkAtBoot(
      async (statement) => {
        if (statement.includes("postgis_geos_version")) {
          return [{ v: "3.12.2-CAPI-1.18.2" }];
        }
        shapesRun += 1;
        return [{ n: 0 }];
      }
    );
    expect(probe).toMatchObject({ ok: false, geos: "3.12.2-CAPI-1.18.2" });
    expect(shapesRun).toBe(0);
    expect(SpatialPredicateCheckService.joinsAllowed()).toBe(false);
  });

  it("keeps joins barriered, without throwing, when a shape fails", async () => {
    const probe = await SpatialPredicateCheckService.checkAtBoot(
      async (statement) => {
        if (statement.includes("postgis_geos_version")) {
          return [{ v: "3.14.1-CAPI-1.20.5" }];
        }
        throw new Error("GEOSIntersects: IllegalArgumentException");
      }
    );
    expect(probe).toMatchObject({ ok: false, geos: "3.14.1-CAPI-1.20.5" });
    expect((probe as { reason: string }).reason).toContain("GEOSIntersects");
    expect(SpatialPredicateCheckService.joinsAllowed()).toBe(false);
  });

  it("keeps joins barriered when the shapes a column holds and the shapes checked differ", async () => {
    let conditionsRun = 0;
    const probe = await SpatialPredicateCheckService.checkAtBoot(
      async (statement) => {
        if (statement.includes("postgis_geos_version")) {
          return [{ v: "3.14.1-CAPI-1.20.5" }];
        }
        if (statement === SpatialPredicateCheckService.COVERAGE.sql) {
          return [{ n: 1 }];
        }
        conditionsRun += 1;
        return [{ n: 0 }];
      }
    );
    expect(probe).toMatchObject({ ok: false, geos: "3.14.1-CAPI-1.20.5" });
    expect(conditionsRun).toBe(0);
    expect(SpatialPredicateCheckService.joinsAllowed()).toBe(false);
  });

  it("keeps joins barriered, without throwing, when the version can't be read", async () => {
    const probe = await SpatialPredicateCheckService.checkAtBoot(async () => {
      throw new Error("function postgis_geos_version() does not exist");
    });
    expect(probe).toMatchObject({ ok: false, geos: null });
    expect(SpatialPredicateCheckService.joinsAllowed()).toBe(false);
  });

  it("runs every condition over every ordered pair of shapes", () => {
    const labels = SpatialPredicateCheckService.PROBES.map((p) => p.label);
    expect(labels).toEqual([
      "ST_Intersects",
      "ST_Contains",
      "ST_Within",
      "ST_DWithin 0",
      "ST_DWithin 1e9",
      "&&",
    ]);
    for (const { sql } of SpatialPredicateCheckService.PROBES) {
      expect(sql).toMatch(/FROM shapes a CROSS JOIN shapes b/);
    }
  });
});
