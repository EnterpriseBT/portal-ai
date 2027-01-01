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

function soundAtDepth(node: unknown, depth: number): boolean {
  if (depth === 0) {
    return typeof node === "number" && Math.abs(node) <= MAX_COORDINATE;
  }
  return (
    Array.isArray(node) && node.every((item) => soundAtDepth(item, depth - 1))
  );
}

/** True when some coordinate of `shape` would be stored as another number. */
export function hasMisreadCoordinate(shape: unknown): boolean {
  const pending: unknown[] = [shape];
  while (pending.length > 0) {
    const node = pending.pop();
    if (node === null || typeof node !== "object") continue;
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
  const byType = Object.entries(COORDINATE_DEPTH)
    .map(
      ([type, depth]) =>
        `WHEN '${type}' THEN ` +
        `NOT jsonb_path_exists(j, 'strict $.coordinates', silent => true) ` +
        `OR jsonb_path_exists(j, 'strict $.coordinates.**{0 to ${depth - 1}} ? (@.type() != "array")', silent => true) ` +
        `OR jsonb_path_exists(j, 'strict $.coordinates.**{${depth}} ? (@.type() != "number" || @ > ${max} || @ < -${max})', silent => true)`
    )
    .join(" ");
  return (
    `EXISTS (WITH RECURSIVE shape(j) AS (` +
    `SELECT ${expr} UNION ALL ` +
    `SELECT member.j FROM shape, jsonb_array_elements(` +
    `CASE WHEN lower(shape.j->>'type') = 'geometrycollection' ` +
    `AND jsonb_typeof(shape.j->'geometries') = 'array' ` +
    `THEN shape.j->'geometries' ELSE '[]'::jsonb END) AS member(j)) ` +
    `SELECT 1 FROM shape WHERE CASE lower(j->>'type') ${byType} ELSE false END)`
  );
}
