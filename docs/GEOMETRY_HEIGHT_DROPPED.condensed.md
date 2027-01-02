# Save a geometry that has a height — Condensed design (#1514)

**Issue:** [EnterpriseBT/portal-ai#1514](https://github.com/EnterpriseBT/portal-ai/issues/1514) · Bug · **small / condensed** (discovery + spec + plan + smoke in one doc).

**Why.** A GeoJSON shape with a height, such as `{"type":"Point","coordinates":[1,2,3]}`, fails to save with a server error. Geometry columns hold two dimensions, and nothing removes the third. Rows are written in batches, so one such shape also fails every other row in its batch. The fix drops the height when writing. It's in `apps/api`, with one matching check in `apps/web` and a line of Help text in `packages/core`.

## Current shape

| Piece | Location | Note |
|---|---|---|
| `geometryWriteExpr` | `apps/api/src/db/repositories/wide-table.repository.ts:80` | Every record write goes through it: the form, imports, syncs and transforms. Two expressions, one for a shape that is reprojected |
| `writePlaceholderExpr` | `apps/api/src/services/wide-table-statement.cache.ts:147` | The same expression in the insert template |
| `convertGeometryColumnType` | `apps/api/src/services/wide-table-reconciler.service.ts:883` | The same again, when a JSON column becomes a geometry column |
| `auditBatch` | `apps/api/src/services/geometry-audit.service.ts` | Checks that a shape can be read and is valid, not that it's flat, so a height gets past it |
| `withoutHeights` | `apps/api/src/adapters/rest-api/geometry.util.ts:42` | Already drops heights from ArcGIS lines and polygons (#1482) |
| `READ_VALUES` | `apps/api/src/utils/geojson-coordinates.util.ts` | #1482's check covers a position's first three values, height included |
| `hasFiniteCoordinates` | `apps/web/src/utils/record-field-serialization.util.ts:45` | The record form's check. Covers every value in a position |

**Tested in PostGIS 3.5.4:**
- Inserting a flat point and a point with a height in one statement fails with `Geometry has Z dimension but column does not`, and neither row is saved.
- `ST_Force2D` gives the right flat shape for points, lines, polygons, collections, and lines where only some positions have a height.
- A line that goes straight up, so its flat ends meet, is saved as a point. The audit already counts such a line as repaired.

## Decision 1 — drop the height or refuse the shape

Refusing would lose a usable position over a value the app has nowhere to keep, and would skip the row in an import.

**Decision: drop it,** with `ST_Force2D` in all four expressions, straight after the shape is read. They would share one helper, so the next change can't miss one. The record's own data keeps the shape as it was sent; only the geometry column is flat.

## Decision 2 — a height that isn't a number

#1482 refuses `[1,2,null]`, because PostGIS would have stored the height as 0. Once heights are dropped, nothing wrong is stored.

- **A. Keep refusing it.** No change, but a row is lost over a value we discard, while the same empty height in ArcGIS data is accepted.
- **B. Check only the first two values,** in the API and in the record form. The form has to match, or a record imported with an empty height couldn't be edited there.

**Decision: B.** A null, text or out-of-range longitude or latitude is still refused.

## Plan — 1 slice

**Files**
- Edit: `geojson-coordinates.util.ts` — one helper that reads a shape flat, and check two values, not three.
- Edit: `wide-table-statement.cache.ts`, `wide-table.repository.ts` and `wide-table-reconciler.service.ts` — use the helper.
- Edit: `rest-api/geometry.util.ts` — remove `withoutHeights`, which the helper makes redundant. Its test case moves to the batch test.
- Edit: `record-field-serialization.util.ts` (web) — the same.
- Edit: the Geometry entry in `packages/core/src/content/glossary.util.ts` — heights aren't kept.
- New: `release-notes/unreleased/1514-geometry-height-dropped.md` — `kind: fix`.

**Tests** — written first. 1 to 4 must fail on the current source.
1. `entity-record.router.integration.test.ts`: creating and editing a record with a height saves, and the records list shows the flat shape.
2. `wide-table-geometry.integration.test.ts`: one batch with a flat shape, a shape with a height and a reprojected one with a height writes every row.
3. `column-definition.router.integration.test.ts`: a JSON column holding a shape with a height converts to geometry.
4. `geojson-coordinate-cases.ts`: the null height moves to the accepted list, which the audit and conversion tests both run. The web form's test gets the same case.
5. `wide-table-statement.cache.test.ts`: the expected expression changes.

Run those files, then `build`, `type-check`, `lint`, `format:check` and the Help content tests.

## Smoke (manual, against your dev stack)

Use an entity with a geometry field.

1. Create a record with `{"type":"Point","coordinates":[-111.9,40.7,1300]}`. It saves, and the records list shows a Point.
2. Edit it to a polygon with heights. It saves and shows as a Polygon.
3. Import a file with three rows: a flat point, a point with a height, and a point whose height is null. All three records appear in the list with their shapes.
4. Change a JSON column that holds a shape with a height to a geometry column. The change is accepted and the shape reads correctly.
5. Create a record with `{"type":"Point","coordinates":[null,40.7,1300]}`. It's still refused, with a message naming the field.

## Out of scope

- Storing heights. Nothing in the app reads them, and it would need three-dimensional columns.
- Telling the user that a height was dropped. Saying which rows an import skipped is #1513.
