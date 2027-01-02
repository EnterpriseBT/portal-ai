/**
 * #1482: shapes PostGIS's GeoJSON reader parses, and whether each says what
 * it stores. The rule is written twice, in code for record writes and in SQL
 * for a json → geometry conversion; both run this list. Each value is JSON
 * text, so a number no JS number can hold reaches the SQL as written.
 */
export const MISREAD_SHAPES: Array<[name: string, json: string]> = [
  ["a null coordinate", '{"type":"Point","coordinates":[null,0]}'],
  ["text", '{"type":"Point","coordinates":["abc",0]}'],
  ["number-like text", '{"type":"Point","coordinates":["5",0]}'],
  ["a boolean", '{"type":"Point","coordinates":[true,0]}'],
  ["an object", '{"type":"Point","coordinates":[{"a":1},0]}'],
  ["a number past any double", '{"type":"Point","coordinates":[1e400,0]}'],
  [
    "a whole number past the reader's range",
    '{"type":"Point","coordinates":[0,-10000000000000000000]}',
  ],
  ["a point nested too deep", '{"type":"Point","coordinates":[[1,2],[3,4]]}'],
  [
    "a null inside a line",
    '{"type":"LineString","coordinates":[[0,0],[1,null]]}',
  ],
  [
    "a null inside a polygon",
    '{"type":"Polygon","coordinates":[[[0,0],[1,0],[1,null],[0,0]]]}',
  ],
  [
    "a null inside a multipolygon",
    '{"type":"MultiPolygon","coordinates":[[[[0,0],[1,0],[1,null],[0,0]]]]}',
  ],
  [
    "a null in a nested collection's member",
    '{"type":"GeometryCollection","geometries":[{"type":"Point","coordinates":[1,2]},{"type":"GeometryCollection","geometries":[{"type":"Point","coordinates":[null,1]}]}]}',
  ],
  [
    "a null in a member whose type is lower case",
    '{"type":"GeometryCollection","geometries":[{"type":"point","coordinates":[null,1]}]}',
  ],
  // The reader ignores the case of a member's name too.
  [
    "a null under a capitalised name",
    '{"type":"Point","Coordinates":[null,0]}',
  ],
  ["a capitalised type", '{"Type":"Point","coordinates":[null,0]}'],
  [
    "a null in a member whose type is capitalised",
    '{"type":"GeometryCollection","geometries":[{"Type":"Point","coordinates":[null,1]}]}',
  ],
  [
    "a null in a list of members under a capitalised name",
    '{"type":"GeometryCollection","Geometries":[{"type":"Point","coordinates":[null,1]}]}',
  ],
];

export const SOUND_SHAPES: Array<[name: string, json: string]> = [
  ["a point", '{"type":"Point","coordinates":[-111.9,40.7]}'],
  ["a point with a height", '{"type":"Point","coordinates":[1,2,3]}'],
  // A height is dropped on write (#1514), so a bad one misplaces nothing.
  ["a null height", '{"type":"Point","coordinates":[1,2,null]}'],
  ["a text height", '{"type":"Point","coordinates":[1,2,"abc"]}'],
  ["a height past any double", '{"type":"Point","coordinates":[1,2,1e400]}'],
  [
    "a line with a height on some positions",
    '{"type":"LineString","coordinates":[[0,0,5],[1,1],[2,2,null]]}',
  ],
  // The reader ignores a fourth value.
  ["a null fourth value", '{"type":"Point","coordinates":[1,2,3,null]}'],
  ["a large number", '{"type":"Point","coordinates":[20037508.34,1e18]}'],
  ["an empty point", '{"type":"Point","coordinates":[]}'],
  ["a multipoint", '{"type":"MultiPoint","coordinates":[[0,0],[1,1]]}'],
  ["a line", '{"type":"LineString","coordinates":[[0,0],[1,1]]}'],
  [
    "a multiline",
    '{"type":"MultiLineString","coordinates":[[[0,0],[1,1]],[[2,2],[3,3]]]}',
  ],
  ["a polygon", '{"type":"Polygon","coordinates":[[[0,0],[1,0],[1,1],[0,0]]]}'],
  [
    "a multipolygon",
    '{"type":"MultiPolygon","coordinates":[[[[0,0],[1,0],[1,1],[0,0]]]]}',
  ],
  [
    "a collection",
    '{"type":"GeometryCollection","geometries":[{"type":"Point","coordinates":[1,2]}]}',
  ],
  ["an empty collection", '{"type":"GeometryCollection","geometries":[]}'],
  [
    "an unrelated member holding null coordinates",
    '{"type":"Point","coordinates":[1,2],"properties":{"coordinates":[null]}}',
  ],
];
