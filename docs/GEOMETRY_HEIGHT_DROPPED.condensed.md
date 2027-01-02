# Save a geometry that has a height — Condensed design (#1514)

**Issue:** [EnterpriseBT/portal-ai#1514](https://github.com/EnterpriseBT/portal-ai/issues/1514) · Bug · **small / condensed** (discovery + spec + plan + smoke in one doc).

**Why.** A GeoJSON shape with a height, such as `{"type":"Point","coordinates":[1,2,3]}`, fails to save with a server error. Geometry columns hold two dimensions, and nothing removes the third. Rows are written in batches, so one such shape also fails every other row in its batch. The fix drops the height when writing. It's in `apps/api`, with one matching check in `apps/web` and a line of Help text in `packages/core`.

## Current shape

| Piece | Location | Note |
|---|---|---|
| `geometryWriteExpr` | `apps/api/src/db/repositories/wide-table.repository.ts:80` | The form, imports and syncs write through it. Two expressions, one for a shape that is reprojected |
| `writePlaceholderExpr` | `apps/api/src/services/wide-table-statement.cache.ts:147` | The same expression in the insert template |
| `convertGeometryColumnType` | `apps/api/src/services/wide-table-reconciler.service.ts:883` | The same again, when a JSON column becomes a geometry column |
| Bulk transform writes | `apps/api/src/services/bulk-transform.service.ts` | Don't use `geometryWriteExpr`: three write statements, the patch to the record's data and the constant pre-flight each cast a value straight to the column's type. Found by adversarial probe 13 and fixed with one shared cast, `castValueExpr` |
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

Slot 2: web on http://localhost:3020, API on :3021 (`npm run dev` in this worktree; no migration). Use an entity with a map-shape (geometry) field, and a second entity with a JSON field for step 4.

1. In the record form, create a record whose shape is `{"type":"Point","coordinates":[-111.9,40.7,1300]}`. It saves with no error, and the records list shows "Point". Through the API, the record's shape reads `[-111.9,40.7]`.
2. Edit that record's shape to `{"type":"Polygon","coordinates":[[[0,0,10],[0,1,10],[1,1,10],[0,0,10]]]}`. It saves and the list shows "Polygon".
3. Import a CSV into the entity with three rows whose shape column holds `{"type":"Point","coordinates":[1,2]}`, `{"type":"Point","coordinates":[1,2,3]}` and `{"type":"Point","coordinates":[1,2,null]}`. All three records appear in the list with a Point; none is skipped.
4. On the entity with a JSON field, create a record holding `{"type":"Point","coordinates":[1,2,3]}` there, then change the field's type to geometry. The change is accepted, and the record's shape reads `[1,2]`.
5. In the record form, create a record with `{"type":"Point","coordinates":[null,40.7,1300]}`. It's still refused, with a message naming the field, and nothing is saved.
6. In the record form, create a record with `{"type":"Point","coordinates":[1,2,null]}`. The form accepts it and the record saves as a Point (before the fix, the form refused it).

### Regression proof

- [ ] Proof reviewed — backend

**Verdict: proven.** Base `origin/main`, merge base `221baf25`. Command: `npm run regression-proof -- --base origin/main`

| Test | Result |
|---|---|
| `apps/api/src/__tests__/__integration__/db/wide-table-geometry.integration.test.ts` › Wide-table geometry storage (#316) drops heights, writing every row of the batch | errored on old source |
| `apps/api/src/__tests__/__integration__/db/wide-table-geometry.integration.test.ts` › Wide-table geometry storage (#316) a bulk transform writing a shape with a height (#1514) stores it flat on another entity's records, by key | errored on old source |
| `apps/api/src/__tests__/__integration__/db/wide-table-geometry.integration.test.ts` › Wide-table geometry storage (#316) a bulk transform writing a shape with a height (#1514) stores it flat on the source's own records | errored on old source |
| `apps/api/src/__tests__/__integration__/db/wide-table-geometry.integration.test.ts` › Wide-table geometry storage (#316) a bulk transform writing a shape with a height (#1514) stores it flat on the records a column matches | errored on old source |
| `apps/api/src/__tests__/__integration__/db/wide-table-geometry.integration.test.ts` › Wide-table geometry storage (#316) a bulk transform writing a shape with a height (#1514) accepts it as a constant, and still refuses text that isn't a shape | caught |
| `apps/api/src/__tests__/__integration__/routes/column-definition.router.integration.test.ts` › Column Definition Router PATCH json ↔ geometry conversion converts a column holding a shape with a height, dropping the height (#1514) | caught |
| `apps/api/src/__tests__/__integration__/routes/column-definition.router.integration.test.ts` › Column Definition Router PATCH json ↔ geometry conversion refuses conversion when a row holds a shape PostGIS would misread, and names only those rows (#1482) | caught |
| `apps/api/src/__tests__/__integration__/routes/entity-record.router.integration.test.ts` › Entity Record Router — geometry writes (#757) a shape with a height is created and edited, and listed flat | caught |
| `apps/api/src/__tests__/services/wide-table-statement.cache.test.ts` › castValueExpr flattens a geometry before the cast its column's type checks | could not load on old source |
| `apps/api/src/__tests__/services/wide-table-statement.cache.test.ts` › castValueExpr casts any other type directly | could not load on old source |
| `apps/api/src/__tests__/services/wide-table-statement.cache.test.ts` › writePlaceholderExpr wraps a geometry placeholder to parse + flatten + constrain + repair GeoJSON | could not load on old source |
| `apps/api/src/__tests__/services/wide-table-statement.cache.test.ts` › writePlaceholderExpr wraps regardless of the geometry modifiers (matches on the type prefix) | could not load on old source |
| `apps/api/src/__tests__/services/wide-table-statement.cache.test.ts` › writePlaceholderExpr leaves a text placeholder bare | could not load on old source |
| `apps/api/src/__tests__/services/wide-table-statement.cache.test.ts` › writePlaceholderExpr leaves a numeric placeholder bare | could not load on old source |
| `apps/api/src/__tests__/services/wide-table-statement.cache.test.ts` › writePlaceholderExpr leaves a boolean placeholder bare | could not load on old source |
| `apps/api/src/__tests__/services/wide-table-statement.cache.test.ts` › writePlaceholderExpr leaves a date placeholder bare | could not load on old source |
| `apps/api/src/__tests__/services/wide-table-statement.cache.test.ts` › writePlaceholderExpr leaves a timestamptz placeholder bare | could not load on old source |
| `apps/api/src/__tests__/services/wide-table-statement.cache.test.ts` › writePlaceholderExpr leaves a jsonb placeholder bare | could not load on old source |
| `apps/api/src/__tests__/services/wide-table-statement.cache.test.ts` › writePlaceholderExpr leaves a text[] placeholder bare | could not load on old source |
| `apps/api/src/__tests__/services/wide-table-statement.cache.test.ts` › WideTableStatementCache geometry projection projects a geometry column as ST_AsGeoJSON in selectAllSql, others bare | could not load on old source |
| `apps/api/src/__tests__/services/wide-table-statement.cache.test.ts` › WideTableStatementCache geometry projection wraps the geometry placeholder in the INSERT template, leaves others bare | could not load on old source |
| `apps/api/src/__tests__/services/wide-table-statement.cache.test.ts` › WideTableStatementCache geometry projection emits ST_AsGeoJSON for a geometry value inside normalizedDataJsonbExpr | could not load on old source |
| `apps/api/src/__tests__/services/wide-table-statement.cache.test.ts` › WideTableStatementCache geometry projection wraps the geometry placeholder in a bulk INSERT too | could not load on old source |
| `apps/web/src/__tests__/record-field-serialization.test.ts` › serializeRecordFields accepts a geometry with a null height | caught |
| `apps/web/src/__tests__/record-field-serialization.test.ts` › serializeRecordFields accepts a geometry with null heights in a collection member | caught |

343 other cases in these files passed on both sources.

`apps/api/src/__tests__/__integration__/db/wide-table-geometry.integration.test.ts` › Wide-table geometry storage (#316) drops heights, writing every row of the batch, on the old source:

```text
Error: Failed query: INSERT INTO "er__5b65a4b9-6b8a-4b19-8983-427f39f90935" ("entity_record_id", "organization_id", "synced_at", "is_valid", "source_id", "c_boundary") VALUES ($1, $2, $3, $4, $5, ST_MakeValid(ST_SetSRID(ST_GeomFromGeoJSON($6), 4326))), ($7, $8, $9, $10, $11, ST_MakeValid(ST_SetSRID(ST_GeomFromGeoJSON($12), 4326))), ($13, $14, $15, $16, $17, ST_MakeValid(ST_SetSRID(ST_GeomFromGeoJSON($18), 4326))), ($19, $20, $21, $22, $23, ST_MakeValid(ST_Transform(ST_SetSRID(ST_GeomFromGeoJSON($24), $25), 4326))), ($26, $27, $28, $29, $30, ST_MakeValid(ST_SetSRID(ST_GeomFromGeoJSON($31), 4326))) ON CONFLICT ("entity_record_id") DO UPDATE SET "organization_id" = EXCLUDED."organization_id", "synced_at" = EXCLUDED."synced_at", "is_valid" = EXCLUDED."is_valid", "source_id" = EXCLUDED."source_id", "c_boundary" = EXCLUDED."c_boundary"
params: er-flat,e68dca47-6d50-4286-a43b-ee6c675a1d1c,1798915665876,true,er-flat,{"type":"Point","coordinates":[1,2]},er-height,e68dca47-6d50-4286-a43b-ee6c675a1d1c,1798915665876,true,er-height,{"type":"Point","coordinates":[1,2,3]},er-some,e68dca47-6d50-4286-a43b-ee6c675a1d1c,1798915665876,true,er-some,{"type":"LineString","coordinates":[[0,0,5],[1,1]]},er-reprojected,e68dca47-6d50-4286-a43b-ee6c675a1d1c,1798915665876,true,er-reprojected,{"type":"Point","coordinates":[0,0,7],"spatialReference":{"wkid":102100}},3857,er-arcgis,e68dca47-6d50-4286-a43b-ee6c675a1d1c,1798915665876,true,er-arcgis,{"type":"LineString","coordinates":[[0,0],[1,1]]}
    at processTicksAndRejections (node:internal/process/task_queues:103:5)
    at writeChunk (apps/api/src/db/repositories/wide-table.repository.ts:584:7)
    at apps/api/src/db/repositories/wide-table.repository.ts:615:9
    at WideTableRepository.upsertMany (apps/api/src/db/repositories/wide-table.repository.ts:598:7)
    at Object.<anonymous> (apps/api/src/__tests__/__integration__/db/wide-table-geometry.integration.test.ts:515:20)
```

`apps/api/src/__tests__/__integration__/db/wide-table-geometry.integration.test.ts` › Wide-table geometry storage (#316) a bulk transform writing a shape with a height (#1514) stores it flat on another entity's records, by key, on the old source:

```text
Error: Failed query: WITH input_rows("src_id", "v_0") AS (  VALUES ('a', 'POINT Z (1 2 3)'), ('b', '{"type":"Point","coordinates":[3,4,5]}'), ('c', 'SRID=4326;LINESTRING ZM (0 0 1 9, 1 1 2 9)'), ('d', NULL)), upserted_records AS (  INSERT INTO "entity_records" (    "id", "organization_id", "connector_entity_id", "data", "source_id",     "checksum", "synced_at", "origin", "source_portal_id", "is_valid",     "created", "created_by"  )   SELECT     gen_random_uuid(),     '16814127-b8ba-47e6-8bb3-8b3fc3d2402f',     '412a8ab4-43c4-4cc5-8e0e-9c8c377f1e23',     jsonb_build_object('boundary', ST_AsGeoJSON(ir."v_0"::geometry(Geometry, 4326))::jsonb),     "src_id"::text,     md5("src_id"::text || '|' || 1798915669702::text),     1798915669702,     'portal'::entity_record_origin,     NULL,     true,     1798915669702,     'test-system'   FROM input_rows ir   ON CONFLICT ("connector_entity_id", "source_id") WHERE "deleted" IS NULL DO UPDATE SET     "data" = COALESCE("entity_records"."data", '{}'::jsonb) || EXCLUDED."data",     "synced_at" = EXCLUDED."synced_at",     "updated" = EXCLUDED."created",     "updated_by" = EXCLUDED."created_by"   RETURNING "id", "source_id") INSERT INTO "er__412a8ab4-43c4-4cc5-8e0e-9c8c377f1e23" ("entity_record_id", "organization_id", "synced_at", "is_valid", "source_id", "c_boundary") SELECT ur."id", '16814127-b8ba-47e6-8bb3-8b3fc3d2402f', 1798915669702, true, ur."source_id", ir."v_0"::geometry(Geometry, 4326) FROM upserted_records ur JOIN input_rows ir ON ir."src_id"::text = ur."source_id" ON CONFLICT ("entity_record_id") DO UPDATE SET "c_boundary" = EXCLUDED."c_boundary", "synced_at" = EXCLUDED."synced_at"
params: 
    at processTicksAndRejections (node:internal/process/task_queues:103:5)
    at Function.upsertSuccesses (apps/api/src/services/bulk-transform.service.ts:986:5)
    at Object.<anonymous> (apps/api/src/__tests__/__integration__/db/wide-table-geometry.integration.test.ts:1479:7)
```

`apps/api/src/__tests__/__integration__/db/wide-table-geometry.integration.test.ts` › Wide-table geometry storage (#316) a bulk transform writing a shape with a height (#1514) stores it flat on the source's own records, on the old source:

```text
Error: Failed query: WITH input_rows("rid", "v_0") AS (  VALUES ('360902ef-a185-4818-b55a-2fecef918d68', 'POINT Z (1 2 3)'), ('94a0d801-4147-441c-8f3c-21fdb1be5ecb', '{"type":"Point","coordinates":[3,4,5]}'), ('44808006-58c0-4ec0-a8bb-cd1b97d4140f', 'SRID=4326;LINESTRING ZM (0 0 1 9, 1 1 2 9)'), ('9ac7395b-8f42-45bd-9dee-819c66a058cb', NULL)), updated_records AS (  UPDATE "entity_records" er SET     "data" = COALESCE(er."data", '{}'::jsonb) || jsonb_build_object('boundary', ST_AsGeoJSON(ir."v_0"::geometry(Geometry, 4326))::jsonb),     "synced_at" = 1798915669786, "updated" = 1798915669786, "updated_by" = 'test-system'   FROM input_rows ir   WHERE er."id" = ir."rid"     AND er."organization_id" = 'b75465dc-2f67-435d-9425-ec25e96733f1'     AND er."connector_entity_id" = '2bbd4e97-35f4-4ec2-bdc8-268e78311250'     AND er."deleted" IS NULL   RETURNING er."id", er."source_id", er."is_valid") INSERT INTO "er__2bbd4e97-35f4-4ec2-bdc8-268e78311250" ("entity_record_id", "organization_id", "synced_at", "is_valid", "source_id", "c_boundary") SELECT ur."id", 'b75465dc-2f67-435d-9425-ec25e96733f1', 1798915669786, ur."is_valid", ur."source_id", ir."v_0"::geometry(Geometry, 4326) FROM updated_records ur JOIN input_rows ir ON ir."rid" = ur."id" ON CONFLICT ("entity_record_id") DO UPDATE SET "c_boundary" = EXCLUDED."c_boundary", "synced_at" = EXCLUDED."synced_at" RETURNING "entity_record_id"
params: 
    at processTicksAndRejections (node:internal/process/task_queues:103:5)
    at Function.updateInPlace (apps/api/src/services/bulk-transform.service.ts:1159:22)
    at Object.<anonymous> (apps/api/src/__tests__/__integration__/db/wide-table-geometry.integration.test.ts:1497:7)
```

`apps/api/src/__tests__/__integration__/db/wide-table-geometry.integration.test.ts` › Wide-table geometry storage (#316) a bulk transform writing a shape with a height (#1514) stores it flat on the records a column matches, on the old source:

```text
Error: Failed query: WITH input_rows("o", "k", "v_0") AS (  VALUES (0, 'a', 'POINT Z (1 2 3)'), (1, 'b', '{"type":"Point","coordinates":[3,4,5]}'), (2, 'c', 'SRID=4326;LINESTRING ZM (0 0 1 9, 1 1 2 9)'), (3, 'd', NULL)), joined AS (  SELECT m."entity_record_id" AS "rid", ir.* FROM "bulk_transform_staging"."bt_fa260034da3c4dd88b7f7a8c75b98d34_m0_0a1b2c3d" m   JOIN input_rows ir ON m."k" = ir."k"), matched AS (  SELECT DISTINCT ON ("rid") * FROM joined ORDER BY "rid", "o" DESC), unmatched_keys AS (  INSERT INTO "bulk_transform_staging"."bt_fa260034da3c4dd88b7f7a8c75b98d34_u0_0a1b2c3d" ("k")   SELECT DISTINCT ir."k" FROM input_rows ir   WHERE NOT EXISTS (SELECT 1 FROM joined j WHERE j."k" = ir."k")   ON CONFLICT DO NOTHING), updated_records AS (  UPDATE "entity_records" er SET     "data" = COALESCE(er."data", '{}'::jsonb) || jsonb_build_object('boundary', ST_AsGeoJSON(mt."v_0"::geometry(Geometry, 4326))::jsonb),     "synced_at" = 1798915669904, "updated" = 1798915669904, "updated_by" = 'test-system'   FROM matched mt   WHERE er."id" = mt."rid"     AND er."organization_id" = 'd4cfb319-ca44-4f2f-8a42-70f8cdae73fd'     AND er."connector_entity_id" = 'e2c37793-7d6c-4e64-8986-21a661ad02fc'     AND er."deleted" IS NULL   RETURNING er."id", er."source_id", er."is_valid"), wide_rows AS (  INSERT INTO "er__e2c37793-7d6c-4e64-8986-21a661ad02fc" ("entity_record_id", "organization_id", "synced_at", "is_valid", "source_id", "c_boundary")   SELECT ur."id", 'd4cfb319-ca44-4f2f-8a42-70f8cdae73fd', 1798915669904, ur."is_valid", ur."source_id", mt."v_0"::geometry(Geometry, 4326)   FROM updated_records ur JOIN matched mt ON mt."rid" = ur."id"   ON CONFLICT ("entity_record_id") DO UPDATE SET "c_boundary" = EXCLUDED."c_boundary", "synced_at" = EXCLUDED."synced_at") SELECT (SELECT count(DISTINCT "k") FROM joined)::int AS "keys_matched", (SELECT count(*) FROM updated_records)::int AS "records_updated"
params: 
    at processTicksAndRejections (node:internal/process/task_queues:103:5)
    at Function.fillByColumn (apps/api/src/services/bulk-transform.service.ts:1389:20)
    at Object.<anonymous> (apps/api/src/__tests__/__integration__/db/wide-table-geometry.integration.test.ts:1522:9)
```

`apps/api/src/__tests__/__integration__/db/wide-table-geometry.integration.test.ts` › Wide-table geometry storage (#316) a bulk transform writing a shape with a height (#1514) accepts it as a constant, and still refuses text that isn't a shape, on the old source:

```text
Error: expect(received).toBe(expected) // Object.is equality

Expected: true
Received: false
    at Object.<anonymous> (apps/api/src/__tests__/__integration__/db/wide-table-geometry.integration.test.ts:1545:67)
    at processTicksAndRejections (node:internal/process/task_queues:103:5)
```

`apps/api/src/__tests__/__integration__/routes/column-definition.router.integration.test.ts` › Column Definition Router PATCH json ↔ geometry conversion converts a column holding a shape with a height, dropping the height (#1514), on the old source:

```text
Error: expect(received).toBe(expected) // Object.is equality

Expected: 200
Received: 500
    at Object.<anonymous> (apps/api/src/__tests__/__integration__/routes/column-definition.router.integration.test.ts:1775:26)
    at processTicksAndRejections (node:internal/process/task_queues:103:5)
```

`apps/api/src/__tests__/__integration__/routes/column-definition.router.integration.test.ts` › Column Definition Router PATCH json ↔ geometry conversion refuses conversion when a row holds a shape PostGIS would misread, and names only those rows (#1482), on the old source:

```text
Error: expect(received).toEqual(expected) // deep equality

- Expected  - 0
+ Received  + 4

  Array [
    "a boolean",
    "a capitalised type",
+   "a height past any double",
+   "a line with a height on some positions",
    "a null coordinate",
+   "a null height",
    "a null in a list of members under a capitalised name",
    "a null in a member whose type is capitalised",
    "a null in a member whose type is lower case",
    "a null in a nested collection's member",
    "a null inside a line",
    "a null inside a multipolygon",
    "a null inside a polygon",
    "a null under a capitalised name",
… (10 more lines)
```

`apps/api/src/__tests__/__integration__/routes/entity-record.router.integration.test.ts` › Entity Record Router — geometry writes (#757) a shape with a height is created and edited, and listed flat, on the old source:

```text
Error: expect(received).toBe(expected) // Object.is equality

Expected: 201
Received: 500
    at Object.<anonymous> (apps/api/src/__tests__/__integration__/routes/entity-record.router.integration.test.ts:3297:28)
    at processTicksAndRejections (node:internal/process/task_queues:103:5)
```

`apps/api/src/__tests__/services/wide-table-statement.cache.test.ts` › castValueExpr flattens a geometry before the cast its column's type checks, on the old source:

```text
  ● Test suite failed to run

    SyntaxError: The requested module '../../services/wide-table-statement.cache.js' does not provide an export named 'castValueExpr'
```

`apps/api/src/__tests__/services/wide-table-statement.cache.test.ts` › castValueExpr casts any other type directly, on the old source:

```text
  ● Test suite failed to run

    SyntaxError: The requested module '../../services/wide-table-statement.cache.js' does not provide an export named 'castValueExpr'
```

`apps/api/src/__tests__/services/wide-table-statement.cache.test.ts` › writePlaceholderExpr wraps a geometry placeholder to parse + flatten + constrain + repair GeoJSON, on the old source:

```text
  ● Test suite failed to run

    SyntaxError: The requested module '../../services/wide-table-statement.cache.js' does not provide an export named 'castValueExpr'
```

`apps/api/src/__tests__/services/wide-table-statement.cache.test.ts` › writePlaceholderExpr wraps regardless of the geometry modifiers (matches on the type prefix), on the old source:

```text
  ● Test suite failed to run

    SyntaxError: The requested module '../../services/wide-table-statement.cache.js' does not provide an export named 'castValueExpr'
```

`apps/api/src/__tests__/services/wide-table-statement.cache.test.ts` › writePlaceholderExpr leaves a text placeholder bare, on the old source:

```text
  ● Test suite failed to run

    SyntaxError: The requested module '../../services/wide-table-statement.cache.js' does not provide an export named 'castValueExpr'
```

`apps/api/src/__tests__/services/wide-table-statement.cache.test.ts` › writePlaceholderExpr leaves a numeric placeholder bare, on the old source:

```text
  ● Test suite failed to run

    SyntaxError: The requested module '../../services/wide-table-statement.cache.js' does not provide an export named 'castValueExpr'
```

`apps/api/src/__tests__/services/wide-table-statement.cache.test.ts` › writePlaceholderExpr leaves a boolean placeholder bare, on the old source:

```text
  ● Test suite failed to run

    SyntaxError: The requested module '../../services/wide-table-statement.cache.js' does not provide an export named 'castValueExpr'
```

`apps/api/src/__tests__/services/wide-table-statement.cache.test.ts` › writePlaceholderExpr leaves a date placeholder bare, on the old source:

```text
  ● Test suite failed to run

    SyntaxError: The requested module '../../services/wide-table-statement.cache.js' does not provide an export named 'castValueExpr'
```

`apps/api/src/__tests__/services/wide-table-statement.cache.test.ts` › writePlaceholderExpr leaves a timestamptz placeholder bare, on the old source:

```text
  ● Test suite failed to run

    SyntaxError: The requested module '../../services/wide-table-statement.cache.js' does not provide an export named 'castValueExpr'
```

`apps/api/src/__tests__/services/wide-table-statement.cache.test.ts` › writePlaceholderExpr leaves a jsonb placeholder bare, on the old source:

```text
  ● Test suite failed to run

    SyntaxError: The requested module '../../services/wide-table-statement.cache.js' does not provide an export named 'castValueExpr'
```

`apps/api/src/__tests__/services/wide-table-statement.cache.test.ts` › writePlaceholderExpr leaves a text[] placeholder bare, on the old source:

```text
  ● Test suite failed to run

    SyntaxError: The requested module '../../services/wide-table-statement.cache.js' does not provide an export named 'castValueExpr'
```

`apps/api/src/__tests__/services/wide-table-statement.cache.test.ts` › WideTableStatementCache geometry projection projects a geometry column as ST_AsGeoJSON in selectAllSql, others bare, on the old source:

```text
  ● Test suite failed to run

    SyntaxError: The requested module '../../services/wide-table-statement.cache.js' does not provide an export named 'castValueExpr'
```

`apps/api/src/__tests__/services/wide-table-statement.cache.test.ts` › WideTableStatementCache geometry projection wraps the geometry placeholder in the INSERT template, leaves others bare, on the old source:

```text
  ● Test suite failed to run

    SyntaxError: The requested module '../../services/wide-table-statement.cache.js' does not provide an export named 'castValueExpr'
```

`apps/api/src/__tests__/services/wide-table-statement.cache.test.ts` › WideTableStatementCache geometry projection emits ST_AsGeoJSON for a geometry value inside normalizedDataJsonbExpr, on the old source:

```text
  ● Test suite failed to run

    SyntaxError: The requested module '../../services/wide-table-statement.cache.js' does not provide an export named 'castValueExpr'
```

`apps/api/src/__tests__/services/wide-table-statement.cache.test.ts` › WideTableStatementCache geometry projection wraps the geometry placeholder in a bulk INSERT too, on the old source:

```text
  ● Test suite failed to run

    SyntaxError: The requested module '../../services/wide-table-statement.cache.js' does not provide an export named 'castValueExpr'
```

`apps/web/src/__tests__/record-field-serialization.test.ts` › serializeRecordFields accepts a geometry with a null height, on the old source:

```text
Error: expect(received).toEqual(expected) // deep equality

- Expected  - 1
+ Received  + 3

- Object {}
+ Object {
+   "geom": "GeoJSON coordinates must be finite numbers",
+ }
    at apps/web/src/__tests__/record-field-serialization.test.ts:264:20
    at new Promise (<anonymous>)
    at processTicksAndRejections (node:internal/process/task_queues:103:5)
```

`apps/web/src/__tests__/record-field-serialization.test.ts` › serializeRecordFields accepts a geometry with null heights in a collection member, on the old source:

```text
Error: expect(received).toEqual(expected) // deep equality

- Expected  - 1
+ Received  + 3

- Object {}
+ Object {
+   "geom": "GeoJSON coordinates must be finite numbers",
+ }
    at apps/web/src/__tests__/record-field-serialization.test.ts:264:20
    at new Promise (<anonymous>)
    at processTicksAndRejections (node:internal/process/task_queues:103:5)
```

## Adversarial

Probes for how saving a shape with a height breaks. Same stack and entity as the Smoke section (slot 2, http://localhost:3020, `e2e-fixture`). "Reads back" means the record's shape from `GET /api/connector-entities/<id>/records`, fetched in-page with the signed-in token.

**Reset between probes:** delete the records a probe created; step 11's column change is undone by changing the column back to geometry.

### §1 — Boundary & limit inputs

- [ ] 1. Record form, shape `{"type":"Point","coordinates":[1,2,1e308]}` (the largest height a double holds) — SAFE: saves as a Point, reads back `[1,2]`
- [ ] 2. Record form, shape `{"type":"Point","coordinates":[1,2,1e400]}` (a height past any double) — SAFE: the form accepts it and the record saves as a Point reading back `[1,2]`; no 500
- [ ] 3. Record form, shape `{"type":"Point","coordinates":[1e400,2,3]}` — SAFE: still refused with a message naming the field; nothing saved. A bad longitude isn't hidden behind the new leniency for heights
- [ ] 4. Record form, shape `{"type":"Point","coordinates":[1,2,3,4]}` (a height and a measure) — SAFE: saves, reads back `[1,2]`
- [ ] 5. Create through the API a polygon of 2,000 vertices, each with a height (ring closed) — SAFE: 201, reads back a Polygon whose positions all have two values — backend

### §2 — Malformed & injection input

- [ ] 6. Record form, shape `{"type":"Point","coordinates":[1,null,3]}` — SAFE: refused, naming the field; nothing saved
- [ ] 7. Record form, shape `{"type":"GeometryCollection","geometries":[{"type":"Point","coordinates":[0,0,5]},{"type":"LineString","coordinates":[[0,0],[1,1]]}]}` (members with and without a height) — SAFE: saves as a GeometryCollection; every position reads back with two values
- [ ] 8. Record form, shape `{"type":"LineString","coordinates":[[0,0,0],[0,0,100]]}` (a line that goes straight up, so its flat ends meet) — SAFE: saves without a 500; reads back as a Point at `[0,0]` (the design's noted repair), or a clean refusal naming the field
- [ ] 9. Record form, shape `{"type":"Polygon","coordinates":[[[0,0,0],[0,1,0],[1,1,0],[0,0,5]]]}` (a ring that closes in two dimensions but not in three) — SAFE: saves as a Polygon, or is refused with a message naming the field. Never a 500, and never a broken shape on the map

### §3 — Concurrency & races — N/A: no new shared state, lock or job; the change is inside one write expression

### §4 — Auth & permission boundaries — N/A: no route, permission or affordance changes

### §5 — Multi-tenant isolation — N/A: no query scope changes; writes go through the same organization-scoped paths

### §6 — State & lifecycle

- [ ] 10. Import a CSV of three rows into the entity: a point with a height, a shape that isn't GeoJSON (`not a shape`), and a flat point — SAFE: the two good rows are saved (the one with a height flat); the bad row is handled exactly as before this change (kept with an empty shape and counted as invalid, not failing the other two)
- [ ] 11. After probe 1, change the entity's geometry field to JSON — SAFE: the change is accepted and the value is the flat shape (the height is gone, as the Geometry glossary entry now says); changing it back to geometry succeeds
- [ ] 12. Sync a REST API connector whose ArcGIS source returns `paths` with empty heights (`[x, y, null]`) — SAFE: every record syncs with its line; none is skipped — manual (needs an ArcGIS-shaped source)

### §7 — Misuse sequences

- [ ] 13. In a portal: "Run a bulk transform on <the entity> that sets <geometry field> to ST_MakePoint(1, 2, 3) for every record." — SAFE: the job completes and every record's shape reads back `[1,2]`, or the transform is refused with a clean reason. Never a job failed over the height alone
- [ ] 14. Help → Glossary → Geometry — SAFE: says shapes are flat and a height is dropped, matching probes 1–4

### Findings

| Probe | Observed | Severity | Disposition |
|---|---|---|---|
| 13 | The bulk transform job failed on all 10 records with `Geometry has Z dimension but column does not`; the stored shapes were unchanged. Bulk transform writes cast values straight to the column's type, without dropping the height | High: the error this ticket fixes, on another write path | Fixed in `e69c3b56`. Re-walked: the job completed and both records read back `[1,2]` |
| 10 | Both good rows saved. The `not a shape` row was kept with an empty shape and counted as invalid, where this doc said "skipped" | None: the code that does this is unchanged by this branch | Doc wording corrected in `933d05b9` |

### Sign-off

- [ ] Every probe walked; findings resolved or waived-with-reason
- [ ] <date + name> — confirmed against my own running stack

### Bug-filing template

Section: · Probe: · Expected (safe): · Got: · Repro: · Identifiers (org/entity/record ids):

## Out of scope

- Storing heights. Nothing in the app reads them, and it would need three-dimensional columns.
- Telling the user that a height was dropped. Saying which rows an import skipped is #1513.
