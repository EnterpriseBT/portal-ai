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

### Agent walk (2027-01-01, slot 3)

Steps 4 and 5 were walked at `841e1ed6`; steps 1, 2, 3 and 6 were walked again on the final code, `6544704b`.

| Step | Result | Observed |
|---|---|---|
| 1 | verified | 400 `GEOMETRY_INVALID_ON_IMPORT` naming "shape"; the list is unchanged. At `841e1ed6`, a collection member spelled `"Type"` was refused too |
| 2 | verified | 400 naming "shape"; the record keeps its old point |
| 3 | verified | 400 naming "bad-1"; neither row was saved |
| 4 | verified | The dialog closed and the row shows "Point" |
| 5 | verified | The dialog shows "Cannot convert to geometry: 1 row(s) hold a value that isn't a GeoJSON geometry whose coordinates are all numbers" with the row's id, and the column stays JSON. After the value was fixed, it converted |
| 6 | verified | 200; the name changed and the shape didn't. The stored null was set up directly in the database |

### Regression proof

- [ ] Proof reviewed — backend

**Verdict: proven.** Base `origin/main`, merge base `37bb7292`. Command: `npm run regression-proof -- --base origin/main`

| Test | Result |
|---|---|
| `apps/api/src/__tests__/__integration__/routes/column-definition.router.integration.test.ts` › Column Definition Router PATCH json ↔ geometry conversion refuses conversion when a row holds a shape PostGIS would misread, and names only those rows (#1482) | caught |
| `apps/api/src/__tests__/__integration__/routes/entity-record.router.integration.test.ts` › Entity Record Router — geometry writes (#757) a null coordinate create → 400 naming the field, nothing written | caught |
| `apps/api/src/__tests__/__integration__/routes/entity-record.router.integration.test.ts` › Entity Record Router — geometry writes (#757) a null coordinate PATCH → 400, the old shape kept | caught |
| `apps/api/src/__tests__/__integration__/routes/entity-record.router.integration.test.ts` › Entity Record Router — geometry writes (#757) a null coordinate saved before it was refused, doesn't stop an edit to another field | caught |
| `apps/api/src/__tests__/__integration__/routes/entity-record.router.integration.test.ts` › Entity Record Router — geometry writes (#757) a null coordinate import → 400 naming its sourceId, neither row written | caught |
| `apps/api/src/__tests__/__integration__/services/geometry-audit.integration.test.ts` › GeometryAuditService.auditBatch (#316) rejects every shape the reader would misread, and keeps the sound ones in the batch (#1482) | caught |
| `apps/api/src/__tests__/adapters/rest-api/geometry.util.test.ts` › toGeoJsonCandidate drops ArcGIS heights and measures, empty or not | caught |
| `apps/api/src/__tests__/utils/wide-table-rejection.util.test.ts` › assertNoRejectedGeometry (#757) a single write answers 400 naming the field | caught |
| `apps/api/src/__tests__/utils/wide-table-rejection.util.test.ts` › assertNoRejectedGeometry (#757) names several fields in the plural | caught |
| `apps/api/src/__tests__/utils/wide-table-rejection.util.test.ts` › assertNoRejectedGeometry (#757) names every problem on the row, SRID first | caught |

224 other cases in these files passed on both sources.

`apps/api/src/__tests__/__integration__/routes/column-definition.router.integration.test.ts` › Column Definition Router PATCH json ↔ geometry conversion refuses conversion when a row holds a shape PostGIS would misread, and names only those rows (#1482), on the old source:

```text
Error: expect(received).toEqual(expected) // deep equality

- Expected  - 20
+ Received  +  1

- Array [
-   "a boolean",
-   "a capitalised type",
-   "a null coordinate",
-   "a null height",
-   "a null in a list of members under a capitalised name",
-   "a null in a member whose type is capitalised",
-   "a null in a member whose type is lower case",
-   "a null in a nested collection's member",
-   "a null inside a line",
-   "a null inside a multipolygon",
-   "a null inside a polygon",
-   "a null under a capitalised name",
-   "a number past any double",
-   "a point nested too deep",
… (8 more lines)
```

`apps/api/src/__tests__/__integration__/routes/entity-record.router.integration.test.ts` › Entity Record Router — geometry writes (#757) a null coordinate create → 400 naming the field, nothing written, on the old source:

```text
Error: expect(received).toBe(expected) // Object.is equality

Expected: 400
Received: 201
    at Object.<anonymous> (apps/api/src/__tests__/__integration__/routes/entity-record.router.integration.test.ts:3295:26)
    at processTicksAndRejections (node:internal/process/task_queues:103:5)
```

`apps/api/src/__tests__/__integration__/routes/entity-record.router.integration.test.ts` › Entity Record Router — geometry writes (#757) a null coordinate PATCH → 400, the old shape kept, on the old source:

```text
Error: expect(received).toBe(expected) // Object.is equality

Expected: 400
Received: 200
    at Object.<anonymous> (apps/api/src/__tests__/__integration__/routes/entity-record.router.integration.test.ts:3313:26)
    at processTicksAndRejections (node:internal/process/task_queues:103:5)
```

`apps/api/src/__tests__/__integration__/routes/entity-record.router.integration.test.ts` › Entity Record Router — geometry writes (#757) a null coordinate saved before it was refused, doesn't stop an edit to another field, on the old source:

```text
Error: expect(received).toMatchObject(expected)

- Expected  - 2
+ Received  + 2

  Object {
    "geom": Object {
      "coordinates": Array [
-       -122.4,
-       37.8,
+       0,
+       0,
      ],
      "type": "Point",
    },
    "name": "New",
  }
    at Object.<anonymous> (apps/api/src/__tests__/__integration__/routes/entity-record.router.integration.test.ts:3339:54)
    at processTicksAndRejections (node:internal/process/task_queues:103:5)
```

`apps/api/src/__tests__/__integration__/routes/entity-record.router.integration.test.ts` › Entity Record Router — geometry writes (#757) a null coordinate import → 400 naming its sourceId, neither row written, on the old source:

```text
Error: expect(received).toBe(expected) // Object.is equality

Expected: 400
Received: 201
    at Object.<anonymous> (apps/api/src/__tests__/__integration__/routes/entity-record.router.integration.test.ts:3421:26)
    at processTicksAndRejections (node:internal/process/task_queues:103:5)
```

`apps/api/src/__tests__/__integration__/services/geometry-audit.integration.test.ts` › GeometryAuditService.auditBatch (#316) rejects every shape the reader would misread, and keeps the sound ones in the batch (#1482), on the old source:

```text
Error: expect(received).toEqual(expected) // deep equality

- Expected  - 20
+ Received  +  1

- Array [
-   "a boolean",
-   "a capitalised type",
-   "a null coordinate",
-   "a null height",
-   "a null in a list of members under a capitalised name",
-   "a null in a member whose type is capitalised",
-   "a null in a member whose type is lower case",
-   "a null in a nested collection's member",
-   "a null inside a line",
-   "a null inside a multipolygon",
-   "a null inside a polygon",
-   "a null under a capitalised name",
-   "a number past any double",
-   "a point nested too deep",
… (8 more lines)
```

`apps/api/src/__tests__/adapters/rest-api/geometry.util.test.ts` › toGeoJsonCandidate drops ArcGIS heights and measures, empty or not, on the old source:

```text
Error: expect(received).toEqual(expected) // deep equality

- Expected  - 0
+ Received  + 4

  Object {
    "coordinates": Array [
      Array [
        0,
        0,
+       null,
      ],
      Array [
        1,
        1,
+       "NaN",
+       5,
      ],
      Array [
        2,
… (9 more lines)
```

`apps/api/src/__tests__/utils/wide-table-rejection.util.test.ts` › assertNoRejectedGeometry (#757) a single write answers 400 naming the field, on the old source:

```text
Error: expect(received).toBe(expected) // Object.is equality

Expected: "Field \"geom\" is not a geometry that can be stored (expected a GeoJSON geometry object whose coordinates are all numbers, or null)"
Received: "Field \"geom\" is not a geometry that can be stored (expected a GeoJSON geometry object or null)"
    at Object.<anonymous> (apps/api/src/__tests__/utils/wide-table-rejection.util.test.ts:45:25)
    at new Promise (<anonymous>)
    at processTicksAndRejections (node:internal/process/task_queues:103:5)
```

`apps/api/src/__tests__/utils/wide-table-rejection.util.test.ts` › assertNoRejectedGeometry (#757) names several fields in the plural, on the old source:

```text
Error: expect(received).toBe(expected) // Object.is equality

Expected: "Fields \"a\", \"b\" are not geometries that can be stored (expected a GeoJSON geometry object whose coordinates are all numbers, or null)"
Received: "Fields \"a\", \"b\" are not geometries that can be stored (expected a GeoJSON geometry object or null)"
    at Object.<anonymous> (apps/api/src/__tests__/utils/wide-table-rejection.util.test.ts:117:25)
    at new Promise (<anonymous>)
    at processTicksAndRejections (node:internal/process/task_queues:103:5)
```

`apps/api/src/__tests__/utils/wide-table-rejection.util.test.ts` › assertNoRejectedGeometry (#757) names every problem on the row, SRID first, on the old source:

```text
Error: expect(received).toBe(expected) // Object.is equality

Expected: "Field \"a\" uses a coordinate system (SRID) that isn't supported; field \"b\" is not a geometry that can be stored (expected a GeoJSON geometry object whose coordinates are all numbers, or null)"
Received: "Field \"a\" uses a coordinate system (SRID) that isn't supported; field \"b\" is not a geometry that can be stored (expected a GeoJSON geometry object or null)"
    at Object.<anonymous> (apps/api/src/__tests__/utils/wide-table-rejection.util.test.ts:138:25)
    at new Promise (<anonymous>)
    at processTicksAndRejections (node:internal/process/task_queues:103:5)
```

## Out of scope

- Telling the user which rows a file import skipped. `layout-plan-commit.service.ts` and `record-import.util.ts` ignore the audit's rejections for every kind of invalid shape, and a REST sync only logs and counts them. That gap is older than this ticket and needs its own.
- GeoJSON shapes with a real height (`[1,2,3]`). The column can't hold one, so the write fails with a server error, on `main` too. It needs its own ticket.
- Shapes already saved at 0: a 0 left by this bug can't be told from a real one.
- Limiting coordinates to valid longitude and latitude. Other coordinate systems use larger numbers before they are converted.
