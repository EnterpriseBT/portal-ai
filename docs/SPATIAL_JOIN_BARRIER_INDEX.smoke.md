# SPATIAL_JOIN_BARRIER_INDEX — Smoke Suite

Manual smoke test for [#1470](https://github.com/EnterpriseBT/portal-ai/issues/1470): questions that match places across two views, and searches and maps over large views, are fast again; views, questions and maps read live records only; a map shape must have finite coordinates and a supported kind; and a sync or layout plan commit that can't remove every dropped record says so. **Branch under test:** `fix/1470-spatial-join-barrier-index` (PR to follow #1469's PR #1496).

Run **§Preflight** once before any section. After that, each section stands on its own, except §2, §3 and §5, which share the deletions made in §2. Steps tagged `— manual` need a human; steps tagged `— backend` are API log, CLI or database reads outside the browser. Untagged steps are agent-walkable with `/smoke-walk`.

Filing bugs: this fix is unannounced. Until it ships, record a bug in this doc's local copy and in the branch's working notes. Don't open an issue. Use the template at the bottom.

---

## Regression proof

- [ ] Proof reviewed — backend

**Verdict: proven.** Base `origin/main`, merge base `653b3dcf` (#1469 merged), so this measures #1470's fix alone. Command: `npm run regression-proof -- --base origin/main`, run 2026-12-31.

Caveat: this branch adds a migration and the test database wasn't reset, so the old-source integration run used the fix's schema. Its integration results are evidence only.

Of 838 new or changed tests: 24 caught, 56 caught as evidence only (the schema caveat), 99 errored on the old source and 659 couldn't load there because the old source lacks the functions they import. 1208 other cases in these files passed on both sources.

The caught tests:

| Test | Result |
|---|---|
| `apps/api/src/__tests__/__integration__/connectors/rest-api.end-to-end.integration.test.ts` › REST API connector — end-to-end sync does not orphan wide rows on resync — the reap cleans er__ (#327) | caught (evidence only: schema caveat) |
| `apps/api/src/__tests__/__integration__/connectors/rest-api.end-to-end.integration.test.ts` › REST API connector — end-to-end sync a source id another writer added meanwhile ends with its table row carrying the sync's values | caught (evidence only: schema caveat) |
| `apps/api/src/__tests__/__integration__/connectors/rest-api.end-to-end.integration.test.ts` › REST API connector — end-to-end sync a REST sync removes a table row an earlier delete left behind | caught (evidence only: schema caveat) |
| `apps/api/src/__tests__/__integration__/db/wide-table-geometry.integration.test.ts` › Wide-table geometry storage (#316) a shape with a coordinate that isn't a finite number (#1470) a geometry column holds finite shapes from when it's added | caught (evidence only: schema caveat) |
| `apps/api/src/__tests__/__integration__/db/wide-table-geometry.integration.test.ts` › Wide-table geometry storage (#316) a shape with a coordinate that isn't a finite number (#1470) refuses a shape with an infinite coordinate | caught (evidence only: schema caveat) |
| `apps/api/src/__tests__/__integration__/db/wide-table-geometry.integration.test.ts` › Wide-table geometry storage (#316) a shape with a coordinate that isn't a finite number (#1470) refuses a shape with a negative infinite coordinate | caught (evidence only: schema caveat) |
| `apps/api/src/__tests__/__integration__/db/wide-table-geometry.integration.test.ts` › Wide-table geometry storage (#316) a shape with a coordinate that isn't a finite number (#1470) refuses a shape with a NaN coordinate | caught (evidence only: schema caveat) |
| `apps/api/src/__tests__/__integration__/db/wide-table-geometry.integration.test.ts` › Wide-table geometry storage (#316) a shape with a coordinate that isn't a finite number (#1470) refuses a shape with a NaN coordinate in a hole | caught (evidence only: schema caveat) |
| `apps/api/src/__tests__/__integration__/db/wide-table-geometry.integration.test.ts` › Wide-table geometry storage (#316) a shape with a coordinate that isn't a finite number (#1470) refuses a shape with a NaN coordinate in a collection member | caught (evidence only: schema caveat) |
| `apps/api/src/__tests__/__integration__/db/wide-table-geometry.integration.test.ts` › Wide-table geometry storage (#316) a shape with a coordinate that isn't a finite number (#1470) a geometry column holds only the supported kinds of shape from when it's added | caught (evidence only: schema caveat) |
| `apps/api/src/__tests__/__integration__/db/wide-table-geometry.integration.test.ts` › Wide-table geometry storage (#316) a shape with a coordinate that isn't a finite number (#1470) refuses a shape that is a curve | caught (evidence only: schema caveat) |
| `apps/api/src/__tests__/__integration__/db/wide-table-geometry.integration.test.ts` › Wide-table geometry storage (#316) a shape with a coordinate that isn't a finite number (#1470) refuses a shape that is a curved polygon | caught (evidence only: schema caveat) |
| `apps/api/src/__tests__/__integration__/db/wide-table-geometry.integration.test.ts` › Wide-table geometry storage (#316) a shape with a coordinate that isn't a finite number (#1470) refuses a shape that is a collection holding a triangle | caught (evidence only: schema caveat) |
| `apps/api/src/__tests__/__integration__/db/wide-table-geometry.integration.test.ts` › Wide-table geometry storage (#316) a shape with a coordinate that isn't a finite number (#1470) converting to json drops the kind check, and converting back restores it | caught (evidence only: schema caveat) |
| `apps/api/src/__tests__/__integration__/db/wide-table-geometry.integration.test.ts` › Wide-table geometry storage (#316) a shape with a coordinate that isn't a finite number (#1470) converting back from json blanks a value whose number is past the range of a coordinate, and keeps the others | caught (evidence only: schema caveat) |
| `apps/api/src/__tests__/__integration__/db/wide-table-live-rows-only.integration.test.ts` › wide-table-live-rows-only migration (#1470) skips the organization check on a table with no entity, with a notice | caught (evidence only: schema caveat) |
| `apps/api/src/__tests__/__integration__/db/wide-table-live-rows-only.integration.test.ts` › wide-table-live-rows-only migration (#1470) shapes with a coordinate that isn't a finite number blanks a shape of a kind a wide table doesn't hold and holds the column to the supported kinds, as ensureTable does | caught (evidence only: schema caveat) |
| `apps/api/src/__tests__/__integration__/queues/dissolve-precompute.processor.integration.test.ts` › dissolve-precompute processor (#472) a pipeline over a filtered view dissolves only the rows it shows, each band reading the pipeline whole | caught (evidence only: schema caveat) |
| `apps/api/src/__tests__/__integration__/queues/wide-table-search-index-sweep.integration.test.ts` › wide-table search-index sweep (#649) rows a previous release left (#1470) within the retention period after the release, removes the row of a record deleted since the release | caught (evidence only: schema caveat) |
| `apps/api/src/__tests__/__integration__/queues/wide-table-search-index-sweep.integration.test.ts` › wide-table search-index sweep (#649) rows a previous release left (#1470) removes such a row from an entity with no text column too | caught (evidence only: schema caveat) |
| `apps/api/src/__tests__/__integration__/queues/wide-table-search-index-sweep.integration.test.ts` › wide-table search-index sweep (#649) rows a previous release left (#1470) leaves an entity whose lock is held for the next run, which removes the row | caught (evidence only: schema caveat) |
| `apps/api/src/__tests__/__integration__/routes/connector-entity.router.integration.test.ts` › Connector Entity Router POST /api/connector-entities creating an entity provisions the empty `er__<id>` wide table | caught (evidence only: schema caveat) |
| `apps/api/src/__tests__/__integration__/routes/entity-record.router.integration.test.ts` › Entity Record Router — Write Capability Deletes DELETE /api/connector-entities/:id/records (bulk) clears both entity_records and the wide table, and is an idempotent no-op on re-delete | caught (evidence only: schema caveat) |
| `apps/api/src/__tests__/__integration__/routes/entity-record.router.integration.test.ts` › Entity Record Router — Clear-all enqueue (#453) processor end-to-end: tombstones both tables, parents untouched, reports the count | caught (evidence only: schema caveat) |
| `apps/api/src/__tests__/__integration__/routes/entity-record.router.integration.test.ts` › Entity Record Router — geometry writes (#757) import of a source id another writer added meanwhile → 201, the table row is that record's | caught (evidence only: schema caveat) |
| `apps/api/src/__tests__/__integration__/routes/entity-record.router.integration.test.ts` › Entity Record Router — a deleted record's key (#1442) creates a new record under the key | caught (evidence only: schema caveat) |
| `apps/api/src/__tests__/__integration__/routes/entity-record.router.integration.test.ts` › Entity Record Router — a deleted record's key (#1442) imports a row under the key as a new record | caught (evidence only: schema caveat) |
| `apps/api/src/__tests__/__integration__/services/bulk-transform-fill-by-column.integration.test.ts` › bulk transform fill by column (#1441) fills every record a key matches and adds none | caught (evidence only: schema caveat) |
| `apps/api/src/__tests__/__integration__/services/bulk-transform-fill-by-column.integration.test.ts` › bulk transform fill by column (#1441) keeps each record's identity and provenance, and writes its data | caught (evidence only: schema caveat) |
| `apps/api/src/__tests__/__integration__/services/bulk-transform-fill-by-column.integration.test.ts` › bulk transform fill by column (#1441) keeps a key that matches nothing once across batches and writes nothing for it | caught (evidence only: schema caveat) |
| `apps/api/src/__tests__/__integration__/services/bulk-transform-fill-by-column.integration.test.ts` › bulk transform fill by column (#1441) keeps the last value of a key repeated in one batch | caught (evidence only: schema caveat) |
| `apps/api/src/__tests__/__integration__/services/bulk-transform-fill-by-column.integration.test.ts` › bulk transform fill by column (#1441) matches a number column as numbers | caught (evidence only: schema caveat) |
| `apps/api/src/__tests__/__integration__/services/bulk-transform-fill-by-column.integration.test.ts` › bulk transform fill by column (#1441) fills a record once when two keys in a batch are the same number | caught (evidence only: schema caveat) |
| `apps/api/src/__tests__/__integration__/services/bulk-transform-fill-by-column.integration.test.ts` › bulk transform fill by column (#1441) keeps another pass's tables when one pass drops its own | caught (evidence only: schema caveat) |
| `apps/api/src/__tests__/__integration__/services/bulk-transform-fill-by-column.integration.test.ts` › bulk transform fill by column (#1441) refuses a key a number column can't compare | caught (evidence only: schema caveat) |
| `apps/api/src/__tests__/__integration__/services/bulk-transform-fill-by-column.integration.test.ts` › bulk transform fill by column (#1441) drops a key whose column isn't on the target, and still counts matches | caught (evidence only: schema caveat) |
| `apps/api/src/__tests__/__integration__/services/bulk-transform-fill-by-column.integration.test.ts` › bulk transform fill by column (#1441) caps the unmatched sample at ten, in order | caught (evidence only: schema caveat) |
| `apps/api/src/__tests__/__integration__/services/bulk-transform-fill-by-column.integration.test.ts` › bulk transform fill by column (#1441) drops the job's match and unmatched tables | caught (evidence only: schema caveat) |
| `apps/api/src/__tests__/__integration__/services/bulk-transform-fill-by-column.integration.test.ts` › bulk transform fill by column (#1441) rebuilds the tables on a retry, emptying the unmatched keys | caught (evidence only: schema caveat) |
| `apps/api/src/__tests__/__integration__/services/bulk-transform-sql-gate.integration.test.ts` › BulkTransformService reads the org's periods like sql_query (#1370) refuses another org's set key | caught (evidence only: schema caveat) |
| `apps/api/src/__tests__/__integration__/services/deleted-source-id-rewrite.integration.test.ts` › a write to a deleted record's key (#1442) a keyed transform adds a new record for the key | caught (evidence only: schema caveat) |
| `apps/api/src/__tests__/__integration__/services/deleted-source-id-rewrite.integration.test.ts` › a write to a deleted record's key (#1442) a keyed transform adds a new record for the key when the deleted record's wide row was left behind | caught (evidence only: schema caveat) |
| `apps/api/src/__tests__/__integration__/services/deleted-source-id-rewrite.integration.test.ts` › a write to a deleted record's key (#1442) REST sync's record and wide-row writes add a new record for the key | caught (evidence only: schema caveat) |
| `apps/api/src/__tests__/__integration__/services/deleted-source-id-rewrite.integration.test.ts` › a write to a deleted record's key (#1442) REST sync's record and wide-row writes add a new record for the key when the deleted record's wide row was left behind | caught (evidence only: schema caveat) |
| `apps/api/src/__tests__/__integration__/services/deleted-source-id-rewrite.integration.test.ts` › a write to a deleted record's key (#1442) rewriting a live key still fills its one record | caught (evidence only: schema caveat) |
| `apps/api/src/__tests__/__integration__/services/portal-sql.service.integration.test.ts` › PortalSqlService integration tests resolveViewsForSession (view machinery) the view reads the entity's own table with no condition | caught (evidence only: schema caveat) |
| `apps/api/src/__tests__/__integration__/services/portal-sql.service.integration.test.ts` › PortalSqlService integration tests resolveViewsForSession (view machinery) reads the wide table alone, with no JOIN to entity_records and no deleted filter | caught (evidence only: schema caveat) |
| `apps/api/src/__tests__/__integration__/services/portal-sql.service.integration.test.ts` › PortalSqlService integration tests runSqlQuery the view's org filter is structural — rows from another org are invisible | caught (evidence only: schema caveat) |
| `apps/api/src/__tests__/__integration__/services/portal-sql.service.integration.test.ts` › PortalSqlService integration tests queryViewRowsByColumn (#658) excludes soft-deleted rows and rows of another org | caught (evidence only: schema caveat) |
| `apps/api/src/__tests__/__integration__/services/record-batch-write.integration.test.ts` › RecordBatchWriteService (#1304) deleteMany soft-deletes the records with one stamp and deletes their wide rows | caught (evidence only: schema caveat) |
| `apps/api/src/__tests__/__integration__/services/wide-table-reconciler.service.integration.test.ts` › WideTableReconcilerService integration tests ensureTable creates the metadata columns, with no deleted column (#1470) | caught (evidence only: schema caveat) |
| `apps/api/src/__tests__/__integration__/services/wide-table-reconciler.service.integration.test.ts` › WideTableReconcilerService integration tests ensureTable is idempotent | caught (evidence only: schema caveat) |
| `apps/api/src/__tests__/__integration__/services/wide-table-reconciler.service.integration.test.ts` › WideTableReconcilerService integration tests ensureTable holds every row to the entity's organization | caught (evidence only: schema caveat) |
| `apps/api/src/__tests__/__integration__/services/wide-table-reconciler.service.integration.test.ts` › WideTableReconcilerService integration tests refuses a row with another organization | caught (evidence only: schema caveat) |
| `apps/api/src/__tests__/__integration__/services/wide-table-reconciler.service.integration.test.ts` › WideTableReconcilerService integration tests dropTable removes the table and all metadata rows | caught (evidence only: schema caveat) |
| `apps/api/src/__tests__/__integration__/services/wide-table-reconciler.service.integration.test.ts` › WideTableReconcilerService integration tests ensureTable adds the source_id unique index | caught (evidence only: schema caveat) |
| `apps/api/src/__tests__/db/repositories/wide-table-reap-cascade.test.ts` › reap delete — call sites use the right variant (#441 / #456 / #1470) adapters/rest-api/rest-api.adapter.ts reaps records and their wide rows in one transaction | caught |
| `apps/api/src/__tests__/db/repositories/wide-table-reap-cascade.test.ts` › reap delete — call sites use the right variant (#441 / #456 / #1470) adapters/google-sheets/google-sheets.adapter.ts reaps records and their wide rows in one transaction | caught |
| `apps/api/src/__tests__/db/repositories/wide-table-reap-cascade.test.ts` › reap delete — call sites use the right variant (#441 / #456 / #1470) adapters/microsoft-excel/microsoft-excel.adapter.ts reaps records and their wide rows in one transaction | caught |
| `apps/api/src/__tests__/db/repositories/wide-table-reap-cascade.test.ts` › reap delete — call sites use the right variant (#441 / #456 / #1470) services/layout-plan-draft.service.ts reaps records and their wide rows in one transaction | caught |
| `apps/api/src/__tests__/db/repositories/wide-table-reap-cascade.test.ts` › reap delete — call sites use the right variant (#441 / #456 / #1470) services/record-batch-write.service.ts uses the strict id-list delete | caught |
| `apps/api/src/__tests__/db/repositories/wide-table-reap-cascade.test.ts` › reap delete — call sites use the right variant (#441 / #456 / #1470) no caller still references the removed mark methods | caught |
| `apps/api/src/__tests__/prompts/system.prompt.test.ts` › buildSystemPrompt — geospatial SQL guidance (#316) steers spatial matches to the raw columns, and says a geography distance is slow | caught |
| `apps/api/src/__tests__/prompts/system.prompt.test.ts` › buildSystemPrompt — geospatial SQL guidance (#316) says a degree cutoff before a distance in meters must be wide enough to keep every match | caught |
| `apps/api/src/__tests__/queues/processors/entity-record-clear.processor.test.ts` › entityRecordClearProcessor (#453) returns the driver's affected-row count | caught |
| `apps/api/src/__tests__/record-delete-wide-row.guard.test.ts` › record deletes remove the wide row (#1232, #1470) every file that soft-deletes records by id deletes their wide rows | caught |
| `apps/api/src/__tests__/tools/entity-record-delete.tool.test.ts` › EntityRecordDeleteTool deletes each entity's wide rows in the same transaction | caught |
| `apps/api/src/__tests__/tools/entity-record-delete.tool.test.ts` › EntityRecordDeleteTool clears the count cache after the transaction commits | caught |
| `apps/api/src/__tests__/tools/entity-record-delete.tool.test.ts` › EntityRecordDeleteTool single-item regression — soft-deletes the record | caught |
| `apps/api/src/__tests__/tools/entity-record-delete.tool.test.ts` › EntityRecordDeleteTool bulk delete — 3 items soft-deleted via softDeleteMany | caught |
| `apps/web/src/__tests__/ConnectorInstanceSyncFeedback.test.tsx` › ConnectorInstanceSyncFeedbackUI — removals still to go (#1470) renders the success as a warning that says the rest go on the next sync, with no axe violations | caught |
| `apps/web/src/__tests__/JobDetailView.test.tsx` › JobDetailView sync summary (#1308) says some removed records are still to go after a connector_sync | caught |
| `apps/web/src/__tests__/JobDetailView.test.tsx` › JobDetailView sync summary (#1308) says some removed records are still to go after a layout_plan_commit | caught |
| `apps/web/src/__tests__/SyncResultSummary.test.tsx` › SyncResultSummaryUI (#1308) says when some removed records are still to go (#1470), with no axe violations | caught |
| `apps/web/src/__tests__/record-field-serialization.test.ts` › serializeRecordFields returns error for a geometry with an infinite coordinate | caught |
| `apps/web/src/__tests__/record-field-serialization.test.ts` › serializeRecordFields returns error for a geometry with a negative infinite coordinate | caught |
| `apps/web/src/__tests__/record-field-serialization.test.ts` › serializeRecordFields returns error for a geometry with an infinite coordinate deep in a polygon | caught |
| `apps/web/src/__tests__/record-field-serialization.test.ts` › serializeRecordFields returns error for a geometry with an infinite coordinate in a collection member | caught |
| `apps/web/src/__tests__/record-field-serialization.test.ts` › serializeRecordFields returns error for a geometry with a coordinate that isn't a number | caught |
| `apps/web/src/__tests__/use-connector-instance-sync.util.test.tsx` › useConnectorInstanceSync — repeated source ids says removals are still to go only when the result says so | caught |

The tests that errored or couldn't load on the old source, by file:

| File | Result | Tests |
|---|---|---|
| `apps/api/src/__tests__/__integration__/adapters/concurrent-sync-reap.integration.test.ts` | errored on old source | 2 |
| `apps/api/src/__tests__/__integration__/db/repositories/entity-records-reap.integration.test.ts` | errored on old source | 8 |
| `apps/api/src/__tests__/__integration__/db/repositories/entity-records.repository.integration.test.ts` | errored on old source | 6 |
| `apps/api/src/__tests__/__integration__/db/repositories/wide-table.repository.integration.test.ts` | could not load on old source | 53 |
| `apps/api/src/__tests__/__integration__/db/wide-table-geometry.integration.test.ts` | errored on old source | 3 |
| `apps/api/src/__tests__/__integration__/db/wide-table-live-rows-only.integration.test.ts` | errored on old source | 9 |
| `apps/api/src/__tests__/__integration__/db/wide-table-source-id-partial.integration.test.ts` | errored on old source | 4 |
| `apps/api/src/__tests__/__integration__/queues/wide-table-search-index-sweep.integration.test.ts` | errored on old source | 6 |
| `apps/api/src/__tests__/__integration__/routes/layout-plans.router.integration.test.ts` | errored on old source | 1 |
| `apps/api/src/__tests__/__integration__/services/bulk-transform-sql-gate.integration.test.ts` | errored on old source | 11 |
| `apps/api/src/__tests__/__integration__/services/google-sheets-sync.integration.test.ts` | errored on old source | 1 |
| `apps/api/src/__tests__/__integration__/services/portal-sql-view-session.integration.test.ts` | could not load on old source | 78 |
| `apps/api/src/__tests__/__integration__/services/spatial-predicate-corpus.integration.test.ts` | could not load on old source | 87 |
| `apps/api/src/__tests__/__integration__/services/wide-table-reconciler.service.integration.test.ts` | errored on old source | 3 |
| `apps/api/src/__tests__/adapters/microsoft-excel.adapter.test.ts` | errored on old source | 2 |
| `apps/api/src/__tests__/adapters/rest-api/rest-api.adapter.test.ts` | errored on old source | 35 |
| `apps/api/src/__tests__/db/repositories/wide-table-id-chunking.test.ts` | errored on old source | 7 |
| `apps/api/src/__tests__/queues/processors/entity-record-clear.processor.test.ts` | errored on old source | 1 |
| `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts` | could not load on old source | 248 |
| `apps/api/src/__tests__/services/portal.service.test.ts` | could not load on old source | 168 |
| `apps/api/src/__tests__/services/spatial-predicate-check.service.test.ts` | could not load on old source | 15 |
| `apps/api/src/__tests__/services/wide-table-projection.util.test.ts` | could not load on old source | 9 |
| `apps/web/src/__tests__/SyncRemovalsPendingNote.test.tsx` | could not load on old source | 1 |

Each failure's output is kept out of the repo until this fix ships; the test names and results above are the record.

---

## Preflight

### Environment

- [ ] In the worktree `/workspace/.claude/worktrees/1470-spatial-join-barrier-index` (branch `fix/1470-spatial-join-barrier-index`, slot 1), run `npm run worktree:up -- --e2e`. It installs, builds and signs in the e2e users. Web: http://localhost:3010. API: http://localhost:3011.
- [ ] `npm run build --workspace=packages/core`. The job result model changed, and `npm run dev` doesn't rebuild core.
- [ ] **Migration `0176_wide-table-live-rows-only`.** The slot 1 dev database `portal_ai_w1` doesn't have it yet, and `npm run dev` seeds but doesn't migrate. Run `cd apps/api && npm run db:migrate && cd ../..`. It reads `DATABASE_URL` from `apps/api/.env`, which `worktree:up` points at `portal_ai_w1`. Expected: `0176` applies with no error. (`npm run worktree:up` again does the same.)
- [ ] `npm run dev:agent` boots cleanly and logs to `/tmp/portalai-dev-w1.log`.
- [ ] `— backend` The API log has `portal-sql.reader-role-ok` and `portal-sql.spatial-join-lift-ok` with a `geos` version (`grep spatial-join-lift /tmp/portalai-dev-w1.log`). Expected: local GEOS is 3.13.0 or later. Write the version here: `geos: ______`.
- [ ] Sign in as the e2e owner. Expected: you land on the `e2e-fixture` org's dashboard.
- [ ] For database reads, open psql on slot 1 with `psql "$(grep '^DATABASE_URL=' apps/api/.env | cut -d= -f2-)"`.

### Fixtures

Generate the two CSVs once (≈ 16 MB and 170 KB):

```bash
cat > /tmp/smoke_1470_gen.cjs <<'EOF'
const fs = require("fs");
const pt = (x, y) => `"{""type"":""Point"",""coordinates"":[${x},${y}]}"`;
let p = "name,kind,code,location\n";
for (let i = 1; i <= 200000; i++) {
  const retired = i % 20000 === 0; // 10 retired rows, code N/A
  const x = (-100 + Math.random() * 10).toFixed(5);
  const y = (30 + Math.random() * 10).toFixed(5);
  p += `P${i},${retired ? "retired" : ["depot", "store", "kiosk"][i % 3]},${retired ? "N/A" : i},${pt(x, y)}\n`;
}
p += `Outlier,depot,999999,${pt(-95, 45)}\n`; // alone, north of every zone
fs.writeFileSync("/tmp/smoke_1470_points.csv", p);
let z = "zone,band,location\n";
const n = 32, s = 10 / n;
for (let r = 0; r < n; r++)
  for (let c = 0; c < n; c++) {
    const x0 = -100 + c * s, y0 = 30 + r * s;
    const ring = [[x0, y0], [x0 + s, y0], [x0 + s, y0 + s], [x0, y0 + s], [x0, y0]]
      .map(([a, b]) => `[${a.toFixed(5)},${b.toFixed(5)}]`).join(",");
    z += `Z${r}_${c},${y0 >= 35 ? "north" : "south"},"{""type"":""Polygon"",""coordinates"":[[${ring}]]}"\n`;
  }
fs.writeFileSync("/tmp/smoke_1470_zones.csv", z);
EOF
node /tmp/smoke_1470_gen.cjs
```

| Alias | Shape | How |
|---|---|---|
| **points** | File Upload entity `smoke_1470_points`: 200,001 records. `name` and `kind` are text, `code` is text (`N/A` on the 10 `retired` rows, a whole number elsewhere), and `location` is a point geometry. Every point lies in the square from −100 to −90 longitude and 30 to 40 latitude, except **Outlier**, alone at (−95, 45). | Upload `/tmp/smoke_1470_points.csv` as a File Upload connector. Map `code` to a text column and `location` to a geometry column; create a geometry column definition in Column Definitions first if the org has none. |
| **zones** | File Upload entity `smoke_1470_zones`: 1,024 square polygons tiling the same square. `band` is `north` (latitude 35 to 40) or `south`. | Upload `/tmp/smoke_1470_zones.csv`, mapping `location` to the geometry column. |
| **sites** | File Upload entity `smoke_1470_sites` with 6 text records (`name`, `code`). | Upload any 6-row CSV. Used only by §8. |
| **all-points view** | `smoke_1470_points` view over **points**, no filter. | Views → Create view. |
| **active-points view** | `smoke_1470_active_points` over **points**, form filter `kind` is not `retired`. | Views → Create view. |
| **depots view** | `smoke_1470_depots` over **points**, SQL filter `lower(kind) = 'depot'`. | Views → Create view → SQL filter. |
| **all-zones view** | `smoke_1470_zones` over **zones**, no filter. | Views → Create view. |
| **north-zones view** | `smoke_1470_north_zones` over **zones**, form filter `band` = `north`. | Views → Create view. |
| **station** | `smoke_1470 station` with the `data_query`, `gis` and `entity_management` toolpacks and the five views above attached (`gis` pins maps; `entity_management` runs §7's transform). | Stations → Create station. |

The prompts below assume `station_context` reports the columns as `c_name`, `c_kind`, `c_code`, `c_location`, `c_zone` and `c_band`. If it names them differently, use its names. For an exact statement, ask the agent: *"Run exactly this with sql_query and report the result and any error verbatim: `<statement>`"*. Then open the tool-call panel and confirm the statement ran as written.

### Reset between runs

- [ ] §2 deletes records, so re-upload **points** (or re-commit its layout plan over every row) before running §2 again. §8 leaves a trigger to drop; its last step drops it. The other sections only read.

---

## §1 — Every wide table after the migration (spec: Migration; criteria 4 and 5)

- [ ] `— backend` In psql: `SELECT count(*) FROM information_schema.columns WHERE table_name LIKE 'er\_\_%' AND column_name = 'deleted';` Expected: `0`.
- [ ] `— backend` In psql, list every geometry column of a wide table that lacks either shape rule:
  ```sql
  SELECT c.relname, a.attname
  FROM pg_attribute a
  JOIN pg_class c ON c.oid = a.attrelid AND c.relkind = 'r' AND c.relname LIKE 'er\_\_%'
  LEFT JOIN pg_constraint k ON k.conrelid = c.oid AND k.contype = 'c' AND a.attnum = ANY (k.conkey)
  WHERE a.atttypid = 'geometry'::regtype AND NOT a.attisdropped
  GROUP BY 1, 2
  HAVING NOT (bool_or(k.conname LIKE '%\_finite') AND bool_or(k.conname LIKE '%\_kind'));
  ```
  Expected: no rows, both for the tables the migration brought forward and for **points** and **zones**, which were created after it.
- [ ] `— backend` In psql, `\d+ "er__<points entity id>"`. Expected: an `…__org_check` check, `…__source_id_unique` over `source_id` alone, and no `deleted` column.

## §2 — Deleted records leave every read (criterion 4)

- [ ] On the **points** records page, open **Outlier** and delete it. Then delete `P1`, `P2` and `P3` the same way.
- [ ] Expected: the **all-points view**'s records page shows 199,997 records. Searching it for `Outlier` or `P2` (exact name) finds nothing.
- [ ] Ask the agent: *"How many records are in smoke_1470_points, and is there one named Outlier?"* Expected: 199,997 and no.
- [ ] Ask the agent to run exactly `SELECT count(*) FROM smoke_1470_points WHERE c_name IN ('Outlier', 'P1', 'P2', 'P3')`. Expected: `0`, no error.
- [ ] Open the **all-points view**'s records page in its default order (creation time) and page forward three pages, then back. Expected: each page fills, the rows run in creation order with no repeat or gap, and none of the deleted records appears.

## §3 — Questions that match places across two views (criteria 1, 2 and 6)

- [ ] Ask the agent to run exactly
  `SELECT count(*) FROM smoke_1470_points p JOIN smoke_1470_zones z ON ST_Intersects(p.c_location, z.c_location)`.
  Expected: about 199,997, since every live point but none of the deleted ones lies in a zone. A point on a shared edge can count twice. The answer comes back in a few seconds at most, not tens of seconds.
- [ ] Ask the agent to run exactly
  `SELECT z.c_zone, count(*) FROM smoke_1470_active_points p JOIN smoke_1470_north_zones z ON ST_Intersects(p.c_location, z.c_location) GROUP BY z.c_zone ORDER BY count(*) DESC`.
  Expected: 512 rows (north zones only), each near 195. The answer arrives in about a second or less.
- [ ] Cross-check the previous answer: `SELECT count(*) FROM smoke_1470_active_points WHERE ST_Intersects(c_location, ST_MakeEnvelope(-100, 35, -90, 40, 4326))`. Expected: equal to the sum of the 512 counts, give or take a point on a shared edge. No retired record is counted.
- [ ] Ask the agent to run exactly
  `SELECT count(*) FROM smoke_1470_active_points p JOIN smoke_1470_north_zones z ON ST_Intersects(p.c_location, z.c_location) WHERE p.c_code::int > 0`.
  Expected: the same total as the previous step, with **no error**. The 10 retired records' code `N/A` can't be read as a number, but the view's filter hides them, so they never affect the answer.
- [ ] Without naming SQL, ask: *"Which north zones hold the most active points? Top 5."* Expected: the agent matches places with `ST_Intersects` (or `ST_Contains` / `ST_Within`) on the raw location columns, not with a `::geography` distance. It answers in seconds with five zones whose counts match the second step.
- [ ] `— backend` The plan's measurement table (`docs/SPATIAL_JOIN_BARRIER_INDEX.plan.md`, slice 9, "Measured (2026-12-29)") shows, at 1M × 1K: the unfiltered join within 1.5× of before #1469, the join of two filtered views under 1.5 s, and the other four rows within 2× of before #1469. Copy the table into the PR body when the PR opens.

## §4 — Searches and distance questions over a large view (criterion 3)

- [ ] Ask the agent to run exactly `SELECT c_name FROM smoke_1470_points WHERE c_name ILIKE '%P19999%'`. Expected: `P19999` and `P199990` to `P199999` (11 names) almost at once.
- [ ] Ask the agent to run exactly `SELECT count(*) FROM smoke_1470_points WHERE ST_DWithin(c_location, ST_SetSRID(ST_MakePoint(-95, 35), 4326), 0.1)`. Expected: a count near 63 (about 200,000 × π × 0.01 / 100) almost at once.
- [ ] On the **all-points view**'s records page, type `P1999` in the search box. Expected: the matching names appear in well under a second, with no deleted record among them.

## §5 — Maps over a large point entity (criterion 3; #1469's smoke §4, carried here)

- [ ] `— manual` Ask the agent to *"pin a map of every point in smoke_1470_points"*. Open the pinned map, then pan and zoom across at least six tiles, out to the whole square and in to street level. Expected: tiles draw quickly. There's no `MAP_TILE_BUSY`, no timeout and no empty tile where points should be.
- [ ] `— manual` Zoom that map to (−95, 45), where **Outlier** stood before §2 deleted it. Expected: no point there.
- [ ] `— manual` Ask the agent to *"pin a map of the stores in smoke_1470_points, matching kind case-insensitively (upper(kind) = 'STORE')"*. Pan and zoom. Expected: only stores show, and tiles are as fast as the previous map.
- [ ] `— manual` Ask the agent to *"pin a map of smoke_1470_depots"*. Pan and zoom. Expected: only depots, at the same speed.
- [ ] `— manual` Ask the agent to *"pin a map of smoke_1470_zones coloured by band"*. Expected: the map draws the 1,024 squares in two colours. A polygon map built before this branch rebuilds once, then draws as fast as before.

## §6 — With the spatial check failing, the API still serves (criterion 7)

- [ ] `— manual` Stop the dev stack. In `apps/api/src/services/spatial-predicate-check.service.ts`, temporarily set `MIN_GEOS = "99.0.0"`, then run `npm run dev:agent` again.
- [ ] `— backend` Expected: the API boots and logs `portal-sql.spatial-join-lift-disabled` at error level with a reason naming the version. There's no `portal-sql.spatial-join-lift-ok`.
- [ ] Repeat §3's first two statements. Expected: the same answers as in §3. They may be slower, but nothing errors.
- [ ] `— manual` Revert the edit (`git diff --stat` shows nothing under `apps/api/src`), restart, and confirm `portal-sql.spatial-join-lift-ok` is logged again.

## §7 — Map shapes hold finite numbers of a supported kind (criterion 5)

- [ ] On the **points** records page, open `P10`, choose Edit and set `location` to `{"type":"Point","coordinates":[1e999, 0]}`. Expected: the field shows "GeoJSON coordinates must be finite numbers", and Save does nothing.
- [ ] Set `location` to `{"type":"GeometryCollection","geometries":[{"type":"Point","coordinates":[-95.5, 35.5]}, {"type":"Point","coordinates":[1e999, 1]}]}`. Expected: the same message.
- [ ] Set `location` to `{"type":"Point","coordinates":[-95.5, 35.5]}` and save. Expected: it saves, and the record page shows the new point.
- [ ] `— manual` Ask the agent to *"transform smoke_1470_zones: for zone Z0_0, set location to a circular arc, ST_GeomFromText('CIRCULARSTRING(-100 30, -99.8 30.2, -99.6 30)', 4326)"*. Expected: the transform's batch writes nothing, and the job reports the failure. Z0_0's shape is unchanged on its record page and on the zones map.
- [ ] In Help, search *"geometry can't be stored"*. Expected: the entry "A record's map shape won't save", with its cause and fix.

## §8 — "Some removals still to go" after a sync or commit

- [ ] `— manual` **Storybook sign-off.** Run `npm run storybook --workspace=apps/web` and open:
  - `Components/SyncRemovalsPendingNoteUI` → Default
  - `Components/SyncResultSummaryUI` → Removals Pending
  - `Components/ConnectorInstanceSyncFeedbackUI` → "Sync complete, some removals still to go (#1470)"

  Expected: each shows "Some records the source no longer has couldn't be removed yet. They'll be removed on the next sync." The sync feedback is a warning (amber), not a success (green). Check light and dark themes. Product signs off here.
- [ ] `— backend` Make removals fail on the **sites** entity's table for this step. In psql:
  ```sql
  CREATE FUNCTION smoke_1470_no_delete() RETURNS trigger LANGUAGE plpgsql AS
    $$ BEGIN RAISE EXCEPTION 'smoke 1470: removals blocked'; END $$;
  CREATE TRIGGER smoke_1470_no_delete BEFORE DELETE ON "er__<sites entity id>"
    FOR EACH ROW EXECUTE FUNCTION smoke_1470_no_delete();
  ```
- [ ] On the **sites** connector, choose Modify Layout Plan, shrink the region so it leaves out the last 2 rows, and commit. Expected: the commit completes; it isn't marked failed.
- [ ] Open Jobs and select that layout plan commit. Expected: Job detail shows the same sentence as the Storybook note. The **sites** records page still lists all 6 records.
- [ ] `— backend` Drop the trigger: `DROP TRIGGER smoke_1470_no_delete ON "er__<sites entity id>"; DROP FUNCTION smoke_1470_no_delete();`
- [ ] Commit the same layout plan again, unchanged. Expected: its Job detail has no such sentence. The **sites** records page lists 4 records, and the agent counts 4 in a view over **sites**.
- [ ] `— manual` If a REST API or Google Sheets connector is at hand, repeat the trigger, a sync with rows dropped at the source, and the clean-up. Expected: the live sync result is an amber warning carrying the sentence, and Job detail for the sync shows it too.
- [ ] In Help, search *"records not removed"*. Expected: the entry "Records the source removed still show after a sync".

## §9 — Release note, docs and agent guidance (criterion 9)

- [ ] `— backend` `npm run lint:release-notes` passes. `release-notes/unreleased/1470-spatial-join-barrier-index.md` is `kind: fix` and says: "Questions that match places across two views, and searches and maps over large views, are fast again. A map shape with a coordinate that isn't a finite number is refused. If a sync can't remove every record the source dropped, its summary says so."
- [ ] `— manual` Read `docs/DEPLOYMENT_SECURITY_REVIEW.md`'s two "Agent SQL boundary" rows. Expected: they tell a reviewer to confirm `portal-sql.spatial-join-lift-ok` after deploy, and they say nothing the release note wouldn't.

## §10 — After deploy: app-dev, then prod (criterion 8)

- [ ] `— manual` After this branch deploys to app-dev, read the API task's boot log in CloudWatch. Expected: `portal-sql.spatial-join-lift-ok` with `geos: "3.13.0-…"`. This is the 3.13.0 evidence.
- [ ] `— manual` On app-dev, in the QA org, build a small two-view case: a point view and a polygon view, each with a filter. Ask the agent to count points per polygon with `ST_Intersects`. Expected: the counts are correct and come back in seconds. Delete the labelled data afterwards.
- [ ] `— manual` After the prod release: prod's API boot log shows `portal-sql.spatial-join-lift-ok` with its GEOS version.

---

## Sign-off

- [ ] Regression proof reviewed (once the branch carries the tool)
- [ ] §1 — no wide table has `deleted`; every geometry column carries both shape rules
- [ ] §2 — deleted records leave counts, searches, lists and paging
- [ ] §3 — two-view spatial questions are correct and fast; a filter-hidden value never fails one
- [ ] §4 — search and distance questions are fast over a large view
- [ ] §5 — maps of a large point entity are fast and show no deleted point
- [ ] §6 — with the check failing, the API serves and answers correctly
- [ ] §7 — non-finite and curved shapes are refused; Help finds the entry
- [ ] §8 — removals-still-to-go note signed off in Storybook, shown in Job detail, and cleared by the next commit
- [ ] §9 — release note lints; docs say no more than the note
- [ ] §10 — app-dev and prod log `spatial-join-lift-ok`
- [ ] <date + name> — confirmed against my own running stack

---

## Bug-filing template

```
**Section:** §<X> — <name>
**Step:** <which step>
**Expected:** <what this doc says should happen>
**Got:** <transcript, screenshot, Job detail, log line>
**Repro:** <prompt or clicks, and any preconditions>
**Identifiers:** <org / entity / view / job ids>
```

## Manual walk record

Evidence only, not a confirmation: the boxes above stay for the human. Walked by the human with the agent on 2026-12-31 against slot 1 (web :3010, API :3011), e2e-fixture org, station `smoke_1470`; counts checked against slot 1's database.

| Step | Observed | Result |
|---|---|---|
| §5 maps | all five maps (every point, stores by `upper(kind)`, depots, zones by band) drew fast across pan and zoom; no point at (−95, 45) | verified |
| §6 check failing | with the floor raised, the API restarted, logged `portal-sql.spatial-join-lift-disabled` at error level naming the version, no `spatial-join-lift-ok`; health 200 | verified |
| §6 §3 statements | unfiltered join 200,013 pairs in under 5 s (199,997 live points, 16 on a shared edge, matching the database); filtered join 512 north zones, top Z28_2 at 244, about 10 s behind a cost confirmation; no error | verified |
| §6 revert | `git diff --stat` empty under `apps/api/src`; `portal-sql.spatial-join-lift-ok` logged again | verified |
| §7 circular arc | walked by the agent: the batch wrote nothing and Z0_0 kept its shape; the agent reported the failed transform as a success (filed #1489, predates this branch) | verified (refusal) |
| §8 Storybook | the three stories show the sentence; the sync feedback is amber; light and dark | signed off by the human |
| §9 security review | both "Agent SQL boundary" rows name `portal-sql.spatial-join-lift-ok`; the SaaS baseline row trimmed to say no more than the note | verified after the trim |
| §8 fixture | the **sites** fixture is a File Upload connector, which has no Modify Layout Plan; §8 was walked on a Google Sheets connector instead (`smoke_1470_gsites`, S1–S6, connector `9592dabe`), with slot 1's Google redirect pointed at its own API (#1487's workaround) | — |
| §8 blocked commit | region shrunk to S1–S4 with removals blocked: the commit completed, not failed; Job detail showed the sentence; 6 records remained | verified |
| §8 clean commit | removals unblocked, same plan recommitted: no sentence in Job detail; 4 records (S1–S4) in the records page, the database and the agent's answer | verified |
| §8 live sync with rows dropped | not walked | waived by the human (commit path and Storybook cover the note) |
