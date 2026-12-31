/**
 * Shapes the spatial check runs every join condition over (#1470).
 *
 * A join of two views on one spatial condition runs without the views'
 * barriers only while every condition the join form allows returns, without
 * an error, for every ordered pair of these shapes. They are the shapes a
 * wide table can hold that a spatial library finds hardest: invalid rings,
 * collections, empties, repaired output and coordinates past the map's edge.
 * A wide table holds finite coordinates only, so the corpus holds no other.
 *
 * Each `sql` is a geometry expression in SRID 4326, the SRID the join form
 * requires of both sides.
 */
export interface SpatialShape {
  label: string;
  sql: string;
}

/**
 * The kinds of shape a wide table holds (`GeometryType`, with a collection's
 * members held to the same kinds), and so the kinds the corpus covers: a
 * geometry column's `_kind` CHECK refuses any other (#1470). Migration 0176's
 * `portalai_supported_shape` holds the same list, pinned by the corpus test.
 */
export const SUPPORTED_SHAPE_KINDS = [
  "POINT",
  "LINESTRING",
  "POLYGON",
  "MULTIPOINT",
  "MULTILINESTRING",
  "MULTIPOLYGON",
  "GEOMETRYCOLLECTION",
] as const;

const wkt = (text: string) => `ST_GeomFromText('${text}', 4326)`;

const BOWTIE = "POLYGON((0 0, 2 2, 2 0, 0 2, 0 0))";
const SPIKE = "POLYGON((0 0, 2 0, 2 2, 3 3, 2 2, 0 2, 0 0))";

export const SPATIAL_SHAPE_CORPUS: ReadonlyArray<SpatialShape> = [
  { label: "polygon", sql: wkt("POLYGON((0 0, 1 0, 1 1, 0 1, 0 0))") },
  {
    label: "polygon with a hole",
    sql: wkt("POLYGON((0 0, 4 0, 4 4, 0 4, 0 0), (1 1, 1 3, 3 3, 3 1, 1 1))"),
  },
  { label: "bowtie polygon", sql: wkt(BOWTIE) },
  { label: "ring with a spike", sql: wkt(SPIKE) },
  {
    label: "overlapping multipolygon",
    sql: wkt(
      "MULTIPOLYGON(((0 0, 2 0, 2 2, 0 2, 0 0)), ((1 1, 3 1, 3 3, 1 3, 1 1)))"
    ),
  },
  { label: "zero-area polygon", sql: wkt("POLYGON((0 0, 1 1, 2 2, 0 0))") },
  { label: "point", sql: wkt("POINT(1 1)") },
  { label: "line", sql: wkt("LINESTRING(0 0, 2 2, 4 0)") },
  { label: "zero-length line", sql: wkt("LINESTRING(1 1, 1 1)") },
  { label: "multipoint", sql: wkt("MULTIPOINT((0 0), (1 1), (1 1))") },
  {
    label: "multiline",
    sql: wkt("MULTILINESTRING((0 0, 1 1), (1 1, 0 0))"),
  },
  {
    label: "collection",
    sql: wkt(
      "GEOMETRYCOLLECTION(POINT(1 1), LINESTRING(0 0, 2 2), POLYGON((0 0, 1 0, 1 1, 0 1, 0 0)))"
    ),
  },
  {
    label: "collection holding a bowtie",
    sql: wkt(`GEOMETRYCOLLECTION(${BOWTIE}, POINT(5 5))`),
  },
  {
    label: "nested collection",
    sql: wkt(
      `GEOMETRYCOLLECTION(GEOMETRYCOLLECTION(${SPIKE}, POINT(1 1)), LINESTRING(0 0, 1 1))`
    ),
  },
  { label: "empty point", sql: wkt("POINT EMPTY") },
  { label: "empty line", sql: wkt("LINESTRING EMPTY") },
  { label: "empty polygon", sql: wkt("POLYGON EMPTY") },
  { label: "empty multipolygon", sql: wkt("MULTIPOLYGON EMPTY") },
  { label: "empty collection", sql: wkt("GEOMETRYCOLLECTION EMPTY") },
  {
    label: "collection of empties",
    sql: wkt("GEOMETRYCOLLECTION(POINT EMPTY, POLYGON EMPTY)"),
  },
  { label: "repaired bowtie", sql: `ST_MakeValid(${wkt(BOWTIE)})` },
  { label: "repaired spike", sql: `ST_MakeValid(${wkt(SPIKE)})` },
  {
    label: "repaired zero-area polygon",
    sql: `ST_MakeValid(${wkt("POLYGON((0 0, 1 1, 2 2, 0 0))")})`,
  },
  {
    label: "world polygon",
    sql: wkt("POLYGON((-180 -90, 180 -90, 180 90, -180 90, -180 -90))"),
  },
  {
    label: "world corners",
    sql: wkt("MULTIPOINT((-180 -90), (180 90), (180 -90), (-180 90))"),
  },
  {
    label: "point out of range",
    sql: wkt("POINT(171174473.34419075 90)"),
  },
  {
    label: "line out of range",
    sql: wkt("LINESTRING(-1e300 -1e300, 1e300 1e300)"),
  },
  {
    label: "polygon at the largest finite coordinates",
    sql: wkt(
      "POLYGON((-1.7e308 -1.7e308, 1.7e308 -1.7e308, 1.7e308 1.7e308, -1.7e308 1.7e308, -1.7e308 -1.7e308))"
    ),
  },
];
