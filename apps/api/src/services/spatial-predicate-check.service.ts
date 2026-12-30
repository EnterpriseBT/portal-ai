/**
 * Whether a join of two views on one spatial condition may run without the
 * views' barriers (#1470).
 *
 * Without its barriers, the join's condition can run on a row a view's filter
 * hides. That is safe only if the condition never fails on a shape, since an
 * error would say something about the hidden row. Two things decide it, both
 * read once at boot: the spatial library's version (older releases raise on
 * some invalid shapes), and a run of every condition the join form allows
 * over every ordered pair of {@link SPATIAL_SHAPE_CORPUS}, once the database
 * shows that the corpus covers exactly the kinds of shape a geometry column
 * holds ({@link SUPPORTED_SHAPE_KINDS}) and that every geometry column is
 * held to them. Anything short of a
 * clean pass keeps every barrier: joins stay correct, only slower. The check
 * never blocks boot and never throws.
 */

import { sql } from "drizzle-orm";

import { db } from "../db/client.js";
import {
  SPATIAL_SHAPE_CORPUS,
  SUPPORTED_SHAPE_KINDS,
} from "../constants/spatial-shape-corpus.constants.js";
import { createLogger } from "../utils/logger.util.js";

const logger = createLogger({ module: "spatial-predicate-check" });

export type SpatialPredicateProbe =
  | { ok: true; geos: string }
  | { ok: false; geos: string | null; reason: string };

/** Runs one statement and returns its rows. */
type RunStatement = (statement: string) => Promise<unknown[]>;

const shapesCte = `WITH shapes(i, g) AS (VALUES ${SPATIAL_SHAPE_CORPUS.map(
  (shape, i) => `(${i}, (${shape.sql})::geometry)`
).join(", ")})`;

/** One statement per condition, evaluating it on every ordered pair. */
/**
 * Shapes the column rule must refuse (#1470): a curve, a triangle and a
 * point with a measure, one of each family outside the supported kinds.
 */
const REFUSED_SHAPES = [
  "CIRCULARSTRING(0 0, 1 1, 2 0)",
  "TRIANGLE((0 0, 1 0, 1 1, 0 0))",
  "POINT M (1 1 1)",
];

const probe = (label: string, condition: string) => ({
  label,
  sql: `${shapesCte} SELECT count(*) FILTER (WHERE ${condition})::int AS n FROM shapes a CROSS JOIN shapes b`,
});

const runOnAppDb: RunStatement = async (statement) =>
  (await db.execute(sql.raw(statement))) as unknown as unknown[];

export class SpatialPredicateCheckService {
  /** The oldest spatial library whose conditions return on every shape. */
  static readonly MIN_GEOS = "3.13.0";

  static readonly PROBES: ReadonlyArray<{ label: string; sql: string }> = [
    probe("ST_Intersects", "ST_Intersects(a.g, b.g)"),
    probe("ST_Contains", "ST_Contains(a.g, b.g)"),
    probe("ST_Within", "ST_Within(a.g, b.g)"),
    probe("ST_DWithin 0", "ST_DWithin(a.g, b.g, 0)"),
    probe("ST_DWithin 1e9", "ST_DWithin(a.g, b.g, 1e9)"),
    probe("&&", "a.g && b.g"),
  ];

  /**
   * The corpus covers exactly the kinds of shape a geometry column holds,
   * and every geometry column is held to them:
   * - `kinds`: every listed kind has a shape, every shape is of a listed
   *   kind, and the database's column rule (`portalai_supported_shape`)
   *   holds every shape;
   * - `refused`: the rule holds none of {@link REFUSED_SHAPES};
   * - `unchecked`: every geometry column of a wide table carries both its
   *   `_finite` and `_kind` checks.
   * `n` is their sum; the conditions run only when it's 0.
   */
  static readonly COVERAGE = {
    label: "shape coverage",
    sql:
      `${shapesCte}, kinds(k) AS (VALUES ${SUPPORTED_SHAPE_KINDS.map(
        (k) => `('${k}')`
      ).join(", ")}), refused(g) AS (VALUES ${REFUSED_SHAPES.map(
        (w) => `(ST_GeomFromText('${w}', 4326))`
      ).join(", ")}), counts AS (SELECT ` +
      `(SELECT count(*) FROM shapes WHERE portalai_supported_shape(g) IS NOT TRUE)` +
      ` + (SELECT count(*) FROM kinds WHERE k NOT IN (SELECT GeometryType(g) FROM shapes))` +
      ` + (SELECT count(*) FROM shapes WHERE GeometryType(g) NOT IN (SELECT k FROM kinds)) AS kinds, ` +
      `(SELECT count(*) FROM refused WHERE portalai_supported_shape(g) IS NOT FALSE) AS refused, ` +
      `(SELECT count(*) FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid ` +
      `WHERE c.relnamespace = current_schema()::regnamespace AND c.relkind = 'r' ` +
      `AND c.relname LIKE 'er\\_\\_%' AND a.attnum > 0 AND NOT a.attisdropped ` +
      `AND a.atttypid = 'geometry'::regtype AND (` +
      `${["_finite", "_kind"]
        .map(
          (suffix) =>
            `NOT EXISTS (SELECT 1 FROM pg_constraint k WHERE k.conrelid = c.oid ` +
            `AND k.contype = 'c' AND a.attnum = ANY (k.conkey) ` +
            `AND k.conname LIKE '%\\${suffix}')`
        )
        .join(" OR ")})) AS unchecked) ` +
      `SELECT (kinds + refused + unchecked)::int AS n, kinds::int, refused::int, unchecked::int FROM counts`,
  };

  private static allowed = false;

  /** Whether `version` (as `postgis_geos_version()` reports it) is at least
   *  {@link MIN_GEOS}. An unreadable version is not. */
  static meetsMinimum(version: string): boolean {
    const parts = (v: string) =>
      /^(\d+)\.(\d+)\.(\d+)/.exec(v)?.slice(1).map(Number);
    const have = parts(version);
    const need = parts(this.MIN_GEOS)!;
    if (!have) return false;
    for (let i = 0; i < 3; i++) {
      if (have[i]! !== need[i]!) return have[i]! > need[i]!;
    }
    return true;
  }

  /** False until a check has passed. */
  static joinsAllowed(): boolean {
    return this.allowed;
  }

  /** Boot-time check: logs the outcome and never throws. */
  static async checkAtBoot(
    run: RunStatement = runOnAppDb
  ): Promise<SpatialPredicateProbe> {
    const result = await this.probe(run);
    this.allowed = result.ok;
    if (result.ok) {
      logger.info(
        { event: "portal-sql.spatial-join-lift-ok", geos: result.geos },
        "Spatial joins of filtered views can run without their barriers"
      );
    } else {
      logger.error(
        {
          event: "portal-sql.spatial-join-lift-disabled",
          geos: result.geos,
          reason: result.reason,
        },
        "Spatial joins of filtered views keep their barriers; they stay correct but slower"
      );
    }
    return result;
  }

  /** Test seam: forget a passing check. */
  static resetForTests(): void {
    this.allowed = false;
  }

  private static async probe(
    run: RunStatement
  ): Promise<SpatialPredicateProbe> {
    let geos: string;
    try {
      const rows = (await run("SELECT postgis_geos_version() AS v")) as Array<{
        v: string | null;
      }>;
      geos = String(rows[0]?.v ?? "");
    } catch (err) {
      return { ok: false, geos: null, reason: errorText(err) };
    }
    if (!this.meetsMinimum(geos)) {
      return {
        ok: false,
        geos,
        reason: `spatial library ${geos || "(unknown)"} is older than ${this.MIN_GEOS}`,
      };
    }
    try {
      const rows = (await run(this.COVERAGE.sql)) as Array<{
        n: number;
        kinds?: number;
        refused?: number;
        unchecked?: number;
      }>;
      const row = rows[0];
      if (Number(row?.n ?? 1) !== 0) {
        const parts = [
          Number(row?.kinds ?? 0) &&
            "the shapes checked and the kinds a column holds differ",
          Number(row?.refused ?? 0) &&
            `the column rule holds ${row!.refused} kind(s) it should refuse`,
          Number(row?.unchecked ?? 0) &&
            `${row!.unchecked} wide-table geometry column(s) lack a shape check`,
        ].filter(Boolean);
        return {
          ok: false,
          geos,
          reason: `${this.COVERAGE.label}: ${parts.join("; ") || "mismatch"}`,
        };
      }
    } catch (err) {
      return {
        ok: false,
        geos,
        reason: `${this.COVERAGE.label}: ${errorText(err)}`,
      };
    }
    for (const { label, sql: statement } of this.PROBES) {
      try {
        await run(statement);
      } catch (err) {
        return { ok: false, geos, reason: `${label}: ${errorText(err)}` };
      }
    }
    return { ok: true, geos };
  }
}

function errorText(err: unknown): string {
  const cause = (err as { cause?: { message?: unknown } })?.cause?.message;
  if (typeof cause === "string") return cause;
  return err instanceof Error ? err.message : String(err);
}
