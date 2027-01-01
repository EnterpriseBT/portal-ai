# Map shapes on a view's records page — Condensed design (#1493)

**Issue:** [EnterpriseBT/portal-ai#1493](https://github.com/EnterpriseBT/portal-ai/issues/1493) · Bug · **small / condensed** (discovery + spec + plan + smoke in one doc).

**Why.** A view's records page shows a map-shape column as raw hex (`0101000020E6…`), where the entity's own records page shows "Point" or "Polygon". The view's query returns the stored geometry as it is; the entity's converts it to GeoJSON, which the web app knows how to label. The fix is in `apps/api`, in the reads that go through a view, plus one cell renderer in `apps/web`.

## Current shape

| Piece | Location | Note |
|---|---|---|
| `selectProjection` (private), `readValueExpr` | `apps/api/src/services/wide-table-statement.cache.ts` | The entity reads' conversion: geometry becomes `ST_AsGeoJSON(col)::jsonb` |
| `queryCuratedViewRecords` | `apps/api/src/services/portal-sql.service.ts:1631` | The view's records page. Selects each column bare: **the reported bug** |
| `previewViewFilterSql` | same file, `:2371` | The SQL filter preview in the view editor. Selects bare, so it returns hex too |
| `queryViewRowsByColumn` | same file, `:1560` | The agent's `resolve_identity` lookup (`analytics.service.ts:464`). Selects bare, so the agent receives hex |
| `Formatter.geometry` | `apps/web/src/utils/format.util.ts:140` | Shows a GeoJSON value's `type`; anything else is printed as it is. Already correct |
| `cellText` | `apps/web/src/components/FilterSqlPreview.component.tsx:25` | The filter preview's own cell text: prints any object as JSON, so GeoJSON would show as a block of coordinates |
| Session view (`__view`) | `portal-sql.service.ts`, `buildSingleViewSession` | Exposes the real geometry column, which spatial filters need |

## Decision — where to convert

- **A. In the session view.** Every reader gets GeoJSON at once, but filters such as `ST_DWithin(location, …)` would then receive JSON and fail, and the spatial index couldn't be used.
- **B. In each outer SELECT list,** through one shared helper. Filters, search and sorting keep using the real column.

**Decision: B, in all three reads.** They have the same gap and the same one-line fix, and the issue's comment asks for the other view readers to be checked. The helper sits beside `selectProjection`, which then uses it too, so an entity read and a view read can't drift apart again.

Only geometry changes. The helper is not `readValueExpr`, which also rewrites numbers for use inside a JSON object; here a number already arrives as its exact text.

**The preview also needs a web change.** For a geometry column, `cellText` uses `Formatter.geometry`, so the preview shows "Point" like the records pages. Other columns are unchanged. This touches a second package, but adds no pattern and changes no contract, so the ticket stays condensed.

The agent's own `sql_query` reads are unchanged: they need the real geometry to run spatial functions.

## Plan — 1 slice

**Files**
- Edit: `apps/api/src/services/wide-table-statement.cache.ts` — export the shared projection helper (column reference, output name, pg type).
- Edit: `apps/api/src/services/portal-sql.service.ts` — use it in the three SELECT lists.
- Edit: `apps/web/src/components/FilterSqlPreview.component.tsx` — label geometry cells by shape type.
- New: `release-notes/unreleased/1493-view-records-show-shapes.md` — `kind: fix`.

**API tests** — edit `apps/api/src/__tests__/__integration__/services/portal-sql-view-session.integration.test.ts`, whose parcels fixture already has a `location` point. Written first; all three must fail on the current source.
1. `queryCuratedViewRecords` returns `location` as `{ type: "Point", coordinates: […] }`.
2. `previewViewFilterSql`, with a spatial filter on `location`, returns the same form, which also shows the filter still sees a real geometry.
3. `queryViewRowsByColumn` returns the same form.

**Web test** — edit `apps/web/src/__tests__/FilterSqlPreview.test.tsx`: a geometry column holding a GeoJSON polygon shows "Polygon" and no coordinates. It must fail on the current source too.

Run `npm run test:integration -- --testPathPattern portal-sql-view-session` and the statement cache's unit tests in `apps/api`, and `npm run test:unit -- --testPathPattern FilterSqlPreview` in `apps/web`, then `type-check`, `lint` and `format:check`.

## Smoke (manual, against your dev stack)

Slot 2: web on http://localhost:3020.

### Regression proof

- [ ] Proof reviewed — backend

**Verdict: proven.** Base `origin/main`, merge base `27d759f0`. Command: `npm run regression-proof -- --base origin/main`

| Test | Result |
|---|---|
| `apps/api/src/__tests__/__integration__/services/portal-sql-view-session.integration.test.ts` › curated views with a SQL filter in the reader session (#644) the records table and the identity lookup read the session view map shapes the records table returns a shape as GeoJSON | caught |
| `apps/api/src/__tests__/__integration__/services/portal-sql-view-session.integration.test.ts` › curated views with a SQL filter in the reader session (#644) the records table and the identity lookup read the session view map shapes the SQL filter preview returns a shape as GeoJSON | caught |
| `apps/api/src/__tests__/__integration__/services/portal-sql-view-session.integration.test.ts` › curated views with a SQL filter in the reader session (#644) the records table and the identity lookup read the session view map shapes the identity lookup returns a shape as GeoJSON | caught |
| `apps/web/src/__tests__/FilterSqlPreview.test.tsx` › FilterSqlPreviewUI (#644) shows a map shape by its type, as the records pages do (#1493) | caught |

85 other cases in these files passed on both sources.

`apps/api/src/__tests__/__integration__/services/portal-sql-view-session.integration.test.ts` › curated views with a SQL filter in the reader session (#644) the records table and the identity lookup read the session view map shapes the records table returns a shape as GeoJSON, on the old source:

```text
Error: expect(received).toEqual(expected) // deep equality

- Expected  - 21
+ Received  +  3

  Array [
-   Object {
-     "coordinates": Array [
-       5,
-       0,
-     ],
-     "type": "Point",
-   },
-   Object {
-     "coordinates": Array [
-       0.001,
-       0,
-     ],
-     "type": "Point",
-   },
… (13 more lines)
```

`apps/api/src/__tests__/__integration__/services/portal-sql-view-session.integration.test.ts` › curated views with a SQL filter in the reader session (#644) the records table and the identity lookup read the session view map shapes the SQL filter preview returns a shape as GeoJSON, on the old source:

```text
Error: expect(received).toEqual(expected) // deep equality

- Expected  - 7
+ Received  + 1

  Array [
-   Object {
-     "coordinates": Array [
-       5,
-       0,
-     ],
-     "type": "Point",
-   },
+   "0101000020E610000000000000000014400000000000000000",
  ]
    at Object.<anonymous> (apps/api/src/__tests__/__integration__/services/portal-sql-view-session.integration.test.ts:1967:55)
    at processTicksAndRejections (node:internal/process/task_queues:103:5)
```

`apps/api/src/__tests__/__integration__/services/portal-sql-view-session.integration.test.ts` › curated views with a SQL filter in the reader session (#644) the records table and the identity lookup read the session view map shapes the identity lookup returns a shape as GeoJSON, on the old source:

```text
Error: expect(received).toEqual(expected) // deep equality

- Expected  - 7
+ Received  + 1

  Array [
-   Object {
-     "coordinates": Array [
-       0.001,
-       0,
-     ],
-     "type": "Point",
-   },
+   "0101000020E6100000FCA9F1D24D62503F0000000000000000",
  ]
    at Object.<anonymous> (apps/api/src/__tests__/__integration__/services/portal-sql-view-session.integration.test.ts:1983:57)
    at processTicksAndRejections (node:internal/process/task_queues:103:5)
```

`apps/web/src/__tests__/FilterSqlPreview.test.tsx` › FilterSqlPreviewUI (#644) shows a map shape by its type, as the records pages do (#1493), on the old source:

```text
Error: expect(received).toEqual(expected) // deep equality

- Expected  - 1
+ Received  + 1

  Array [
-   "Polygon",
+   "{\"type\":\"Polygon\",\"coordinates\":[[[0,0],[1,0],[1,1],[0,0]]]}",
    "",
  ]
    at Object.<anonymous> (apps/web/src/__tests__/FilterSqlPreview.test.tsx:100:67)
    at new Promise (<anonymous>)
    at processTicksAndRejections (node:internal/process/task_queues:103:5)
```

### Walkthrough

Use an entity with a map-shape column and a view over it that includes the column.

- [ ] Open the entity's records page, then the view's. For the same records, the shape column reads the same on both ("Point", "Polygon", …), with no hex.
- [ ] On the view's records page, sort by another column and go to the next page. The shapes still read correctly.
- [ ] Edit the view, choose a SQL filter such as `location IS NOT NULL` (with the entity's own column key), and run the preview. The shape column reads "Point", not hex.

## Out of scope

- How a shape is labelled: it stays the shape's type, as on the entity's page.
- `sql_query` results and map drawing, which convert shapes on their own path.
