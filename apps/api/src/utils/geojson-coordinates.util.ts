import { sql, type SQL } from "drizzle-orm";

/**
 * #1482: whether PostGIS's GeoJSON reader would store the numbers a shape
 * says. The reader never fails on a coordinate it can't read: a null, text or
 * a list nested too deep becomes 0, `true` becomes 1, and a whole number past
 * 64 bits becomes another number. So every coordinate must be a JSON number
 * in range, at the depth its shape's type puts it.
 *
 * The rule is written twice because its two callers hold the shape in
 * different places: record writes have it in memory, where the check costs
 * almost nothing, and a json → geometry conversion has it in the table.
 * Both are tested against one list (`geojson-coordinate-cases.ts`).
 *
 * Only misreads are judged here. A value that isn't a shape at all passes,
 * and `portal_try_geom_from_geojson` rejects it.
 */

/** How many lists deep a type's numbers sit. The reader ignores case. */
const COORDINATE_DEPTH: Record<string, number> = {
  point: 1,
  multipoint: 2,
  linestring: 2,
  multilinestring: 3,
  polygon: 3,
  multipolygon: 4,
};

/** 2^63: the reader's range for a whole number. */
const MAX_COORDINATE = 2 ** 63;

/** The values of a position that are stored: longitude and latitude. A height
 *  is dropped on write (#1514) and the reader ignores anything after it. */
const STORED_VALUES = 2;

/**
 * #1514: every write reads a shape through this, which drops its height. A
 * geometry column holds two dimensions, and Postgres refuses the whole
 * statement over one shape with a third.
 */
const READ_SHAPE = ["ST_Force2D(ST_GeomFromGeoJSON(", "))"] as const;

/** A flat shape read from the GeoJSON text `json`, bound as a parameter. */
export function readShape(json: string): SQL {
  return sql`${sql.raw(READ_SHAPE[0])}${json}${sql.raw(READ_SHAPE[1])}`;
}

/** {@link readShape} for a SQL expression or placeholder, as text. */
export function readShapeSql(expr: string): string {
  return `${READ_SHAPE[0]}${expr}${READ_SHAPE[1]}`;
}

/**
 * The reader ignores the case of a member's name, and takes the first match.
 * So a shape is judged only when these are spelled as GeoJSON spells them;
 * any other casing (`"Coordinates"`) is refused rather than guessed at.
 */
const MEMBER_NAMES = ["type", "coordinates", "geometries"];

function soundAtDepth(node: unknown, depth: number): boolean {
  if (!Array.isArray(node)) return false;
  return depth === 1
    ? node
        .slice(0, STORED_VALUES)
        .every((v) => typeof v === "number" && Math.abs(v) <= MAX_COORDINATE)
    : node.every((item) => soundAtDepth(item, depth - 1));
}

/** True when some coordinate of `shape` would be stored as another number. */
export function hasMisreadCoordinate(shape: unknown): boolean {
  const pending: unknown[] = [shape];
  while (pending.length > 0) {
    const node = pending.pop();
    if (node === null || typeof node !== "object" || Array.isArray(node)) {
      continue;
    }
    for (const key of Object.keys(node)) {
      const name = key.toLowerCase();
      if (name !== key && MEMBER_NAMES.includes(name)) return true;
    }
    const { type, coordinates, geometries } = node as Record<string, unknown>;
    if (typeof type !== "string") continue;
    const kind = type.toLowerCase();
    if (kind === "geometrycollection") {
      if (Array.isArray(geometries)) {
        for (const member of geometries) pending.push(member);
      }
      continue;
    }
    const depth = COORDINATE_DEPTH[kind];
    if (depth !== undefined && !soundAtDepth(coordinates, depth)) return true;
  }
  return false;
}

/** {@link hasMisreadCoordinate} in SQL, for the jsonb expression `expr`. */
export function misreadCoordinateSql(expr: string): string {
  const max = "9223372036854775808";
  // A value the position doesn't have makes its own test unknown, not true.
  const badValue = Array.from(
    { length: STORED_VALUES },
    (_, i) =>
      `@[${i}].type() != "number" || @[${i}] > ${max} || @[${i}] < -${max}`
  ).join(" || ");
  const byType = Object.entries(COORDINATE_DEPTH)
    .map(([type, depth]) => {
      const lists = `strict $.coordinates.**{0 to ${depth - 1}}`;
      const positions = `strict $.coordinates.**{${depth - 1}}`;
      return (
        `WHEN '${type}' THEN ` +
        `jsonb_typeof(j->'coordinates') IS DISTINCT FROM 'array' ` +
        `OR jsonb_path_exists(j, '${lists} ? (@.type() != "array")', silent => true) ` +
        `OR jsonb_path_exists(j, '${positions} ? (${badValue})', silent => true)`
      );
    })
    .join(" ");
  const names = MEMBER_NAMES.map((n) => `'${n}'`).join(", ");
  return (
    `EXISTS (WITH RECURSIVE shape(j) AS (` +
    `SELECT ${expr} UNION ALL ` +
    `SELECT member.j FROM shape, jsonb_array_elements(` +
    `CASE WHEN lower(shape.j->>'type') = 'geometrycollection' ` +
    `AND jsonb_typeof(shape.j->'geometries') = 'array' ` +
    `THEN shape.j->'geometries' ELSE '[]'::jsonb END) AS member(j)) ` +
    `SELECT 1 FROM shape WHERE ` +
    `EXISTS (SELECT 1 FROM jsonb_object_keys(` +
    `CASE WHEN jsonb_typeof(j) = 'object' THEN j ELSE '{}'::jsonb END) AS k(name) ` +
    `WHERE lower(k.name) IN (${names}) AND k.name NOT IN (${names})) ` +
    `OR CASE lower(j->>'type') ${byType} ELSE false END)`
  );
}
