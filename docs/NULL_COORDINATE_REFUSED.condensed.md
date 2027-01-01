# Refuse a coordinate that isn't a number — Condensed design (#1482)

**Issue:** [EnterpriseBT/portal-ai#1482](https://github.com/EnterpriseBT/portal-ai/issues/1482) · Bug · **small / condensed** (discovery + spec + plan + smoke in one doc).

**Why.** PostGIS's GeoJSON reader turns a coordinate it can't read into a number instead of failing. A map shape with a `null` coordinate is saved at 0, with no error, and reaches maps, spatial joins and dissolves. The API should refuse it like any other shape that can't be stored. The fix is in `apps/api`, plus one Help entry in `packages/core`.

## Current shape

What the reader does today, run on a slot database (PostGIS 3.5.4):

| Coordinate sent | Stored as |
|---|---|
| `null`, or text such as `"abc"` | 0 |
| `true` | 1 |
| `"5"` | 5 |
| `[[1,2],3]` (nested list in a point) | `POINT(0 3)` |
| A whole number past about 1.8e19, written out in digits | 1.8e19 |

| Piece | Location | Note |
|---|---|---|
| `GeometryAuditService.auditBatch` | `apps/api/src/services/geometry-audit.service.ts` | Rejects only what the reader fails to parse. Every record write reaches it through the next row |
| `auditGeometry` | `apps/api/src/db/repositories/wide-table.repository.ts:633` | Shared by `upsertMany`, `updatePartial` and `updateMany`. Already turns a rejection into a 400 naming the field, or a skipped and reported row on a sync |
| `preflightJsonToGeometry` | `apps/api/src/services/wide-table-reconciler.service.ts` | The check before a JSON column becomes a geometry column. Same gap, but it reads stored JSON in SQL |
| Conversion refusal | `apps/api/src/routes/column-definition.router.ts:770` | 422 `GEOMETRY_CONVERSION_FAILED`, with a count and sample source ids |
| `geoJsonGeometryError` | `apps/web/src/utils/record-field-serialization.util.ts:23` | The record form's own check. Already refuses these |

## Decision 1 — the rule

Every coordinate, in every member of a collection, must be a JSON number no larger than 2^63 in either direction, nested as deep as its shape's type puts it. Anything else is refused. (Nesting matters: a point given as `[[1,2],[3,4]]` holds only numbers, yet is saved at 0 today.) Two details follow from how PostGIS reads GeoJSON. It ignores the case of member names, so a shape with `"Coordinates"` or `"Type"` is refused. It ignores a position's fourth value, so that one isn't checked. The limit is far beyond any real coordinate; past it, the reader can return the wrong number. Empty shapes are still accepted.

**This also refuses number-like text such as `"5"`,** which is read correctly today. The ticket asks for it, GeoJSON doesn't allow it, and the record form already refuses it. The cost: a connector that sends coordinates as text would have those rows skipped and reported on its next sync.

## Decision 2 — where it is checked

- **A. In the database helper** `portal_try_geom_from_geojson`. One place covers both paths, but it needs a migration, and the SQL check took about 1.5 s on a 200,000-point shape, against about 0.4 s to parse it. Large syncs would slow down.
- **B. In code for record writes, and in SQL for the conversion.** The audit already holds each shape as an object, so checking it there costs almost nothing. The conversion is rare and its data is already in the database.

**Decision: B.** No migration. The rule exists twice, so both are tested against one shared list of good and bad shapes.

**ArcGIS heights.** A null or `"NaN"` height or measure is normal in ArcGIS data and the position is still right, so the ArcGIS reader now keeps only X and Y for lines and polygons, as it already did for points. A map-shape column can't hold a height anyway.

**Records already saved with a bad shape.** An edit rewrites every column, so the new rule would block renaming such a record. `RecordBatchWriteService.patchMany` now leaves a geometry field the edit doesn't change as it is.

**Conversion outcome.** The ticket says a bad value is "left empty and reported". The existing behaviour for unreadable shapes is to refuse the whole conversion and name the rows, and nothing is changed. This design uses that, since it loses no data.

## Plan — 2 slices

**Slice 1: record writes**
- Edit: `geometry-audit.service.ts` — reject a shape that breaks the rule before the database sees it.
- Tests: `apps/api/src/__tests__/__integration__/services/geometry-audit.integration.test.ts` (the shared list, each bad shape rejected and the good ones in the same batch kept) and `…/routes/entity-record.router.integration.test.ts` (create, edit and import with a null coordinate: 400 naming the field, nothing written).

**Slice 2: JSON to geometry conversion**
- Edit: `wide-table-reconciler.service.ts` — `preflightJsonToGeometry` also reports rows that break the rule.
- Tests: `…/routes/column-definition.router.integration.test.ts` — a null coordinate and a `1e400` each give the 422 naming the row, and the column stays JSON; the shared list runs against the SQL check.
- Edit: `packages/core/src/content/troubleshooting.util.ts` — "A record's map shape won't save" says imports, syncs and API writes are held to the rule too.
- New: `release-notes/unreleased/1482-null-coordinate-refused.md` — `kind: fix`.

Tests are written first and must fail on the current source. Then `type-check`, `lint` and `format:check`.

## Smoke (manual, against your dev stack)

Slot 3: web on http://localhost:3030, API on :3031. Use an entity with a map-shape column.

1. Create a record through the API with `{"type":"Point","coordinates":[null,0]}`. It returns 400 naming the field, and the record list is unchanged. — backend
2. Edit a record that has a shape, sending a line with one null coordinate. It returns 400 and the old shape is still there. — backend
3. Import two records through the API, one good and one with a null coordinate. It returns 400 naming the bad one, and neither is saved. — backend
4. In the record form, save a normal point. It saves and shows "Point".
5. Convert a JSON column holding a null coordinate to a geometry column. The app refuses, names the row, and the column stays JSON. Fix the value and convert again: it succeeds.
6. Take a record whose stored shape has a null coordinate, saved before this fix, and change only its name. It saves, and the shape is as it was. — backend

## Out of scope

- Telling the user which rows a file import skipped. `layout-plan-commit.service.ts` and `record-import.util.ts` ignore the audit's rejections for every kind of invalid shape, and a REST sync only logs and counts them. That gap is older than this ticket and needs its own.
- GeoJSON shapes with a real height (`[1,2,3]`). The column can't hold one, so the write fails with a server error, on `main` too. It needs its own ticket.
- Shapes already saved at 0: a 0 left by this bug can't be told from a real one.
- Limiting coordinates to valid longitude and latitude. Other coordinate systems use larger numbers before they are converted.
