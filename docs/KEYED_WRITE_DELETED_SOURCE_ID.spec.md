# A write that brings back a deleted record's key — Spec

**Issue:** [EnterpriseBT/portal-ai#1442](https://github.com/EnterpriseBT/portal-ai/issues/1442) · **Discovery:** `docs/KEYED_WRITE_DELETED_SOURCE_ID.discovery.md`

Pins the wide table's key index as partial on `deleted`, for new tables and through a migration over existing ones, so that any write creating a record for a deleted record's key succeeds and leaves the tombstone deleted.

## Key decisions (flag for review)

1. **A new record, not a resurrection** (D1). No writer changes. The tombstone keeps its id, values and `deleted_by` until purged. Layout-plan commit keeps resurrecting, as it does today.
2. **Open question 1 resolved: REST sync keeps creating new records.** Only the `er__` tables hold a foreign key to `entity_records` (checked in `pg_constraint`), so no stored object follows a record id across a reap.
3. **Open questions 2 and 3 resolved as leaned.** The create route doesn't refuse a deleted record's `sourceId`, and the bulk transform's 23505 mapping stays (it still means two live rows).
4. **One hand-written migration** loops over every wide table (D2): it re-marks drifted wide rows (D3), then rebuilds the index under its existing name. Plain `CREATE UNIQUE INDEX` inside the migration's transaction, a conscious downgrade from `CONCURRENTLY`: each table takes a write lock while its index builds.
5. **No lint marker.** `scripts/check-migrations.mjs` flags `DROP TABLE`, `DROP COLUMN`, `DROP CONSTRAINT` and `TRUNCATE`; `DROP INDEX` isn't destructive to data and isn't flagged. (Discovery assumed a `destructive-ok` marker; it isn't needed.)

## Scope

### In scope
- `WideTableReconcilerService.ensureTable`'s `__source_id_unique` index, partial.
- Migration `0173`, over every existing `er__%` table.
- Integration tests per write path, the reconciler's index, the migration, and the fixed masking test.
- Release note.

### Out of scope
- #1443 (blank keys), the reap's best-effort marking itself, `CONCURRENTLY` builds.
- Any writer, route, tool, result or UI change.

## Surface

### `WideTableReconcilerService.ensureTable` (`apps/api/src/services/wide-table-reconciler.service.ts`, ~L281-287)

The index statement becomes:

```sql
CREATE UNIQUE INDEX IF NOT EXISTS "er__<id>__source_id_unique"
  ON "er__<id>" ("source_id") WHERE "deleted" IS NULL
```

It runs after the `ADD COLUMN IF NOT EXISTS "deleted"` statement above it (it already does), since the predicate names that column. The name is unchanged, so an existing table's index is left as is, and the migration owns existing tables. The comment cites #1442: one live row per key, as `entity_records_entity_source_unique` (`db/schema/entity-records.table.ts:64-66`).

### Migration `apps/api/drizzle/0173_wide-table-source-id-partial.sql`

Generated empty with `npm run db:generate -- --custom --name wide-table-source-id-partial` from `apps/api`, so the `.sql`, `meta/_journal.json` and `meta/0173_snapshot.json` land together. One `DO $$ … $$` block, shaped like `0149_mark-agent-deleted-wide-rows.sql`. It selects tables from `information_schema.columns`: name `LIKE 'er\_\_%'`, having `deleted`, `source_id` and `entity_record_id`. Per table `t`:

```sql
-- 1. A record soft-deleted while its wide row stayed live (a reap's mark that
--    failed): the wide row takes the record's `deleted`, as 0149 does.
UPDATE %I w SET "deleted" = er."deleted"
  FROM "entity_records" er
 WHERE er."id" = w."entity_record_id"
   AND er."deleted" IS NOT NULL
   AND w."deleted" IS NULL;
-- 2. The key index counts live rows only.
DROP INDEX IF EXISTS %I;            -- t || '__source_id_unique'
CREATE UNIQUE INDEX %I ON %I ("source_id") WHERE "deleted" IS NULL;
```

Rules:
- Idempotent: a second run re-marks nothing and rebuilds the same index.
- A fresh database (no wide tables) runs nothing.
- If a table holds two live rows for one key after step 1, the `CREATE` fails and the migration's transaction rolls back. That's deliberate: a deploy fails instead of skipping a table.

The header comment names #1442 and the write-lock downgrade.

### Behaviour each writer gets (no code change)

For a key whose record is soft-deleted (its wide row has `deleted` set), each of these writes succeeds and creates a **new** record with a **new** id and a live wide row, while the tombstone and its wide row stay deleted:

| Path | Entry point |
|---|---|
| Keyed bulk transform | `BulkTransformService.upsertSuccesses` (`services/bulk-transform.service.ts`) |
| REST sync | `EntityRecordsRepository.upsertManyBySourceId` + `WideTableRepository.upsertMany`, as the REST adapter calls them |
| Record import | `POST /api/connector-entities/:id/records/import` (`routes/entity-record.router.ts:929`) |
| Record create | `POST /api/connector-entities/:id/records` with `sourceId` (`routes/entity-record.router.ts:738`) |
| Create tool | `entity_record_create` (`tools/entity-record-create.tool.ts`) |

A second live record for the same key is still refused (23505 on `entity_records_entity_source_unique` or the wide index), unchanged.

## Migration

`0173_wide-table-source-id-partial` as above: hand-written, forward-only, expand-only in data terms (it marks wide rows the records already mark, and rebuilds an index). Nothing orders it against other migrations beyond running after `0149`, which it repeats in part. There's no Drizzle schema change: wide tables aren't Drizzle tables.

## Seed

None.

## TDD test plan

All in `apps/api`, run with `npm run test:integration -- --testPathPattern <pattern>`.

### Reconciler — `__integration__/services/wide-table-reconciler.service.integration.test.ts`
1. Case B ("ensureTable adds the source_id unique index"): `indexdef` ends with `WHERE (deleted IS NULL)`.
2. A soft-deleted row and a live row with the same `source_id` coexist; two live rows for one `source_id` raise 23505.

### Migration — new `__integration__/db/wide-table-source-id-partial.integration.test.ts`
In the shape of `unique-entity-tag-name.integration.test.ts`, which reads the `.sql` file and runs its statements. Setup: an `er__` table with the **old** full index, a tombstone record whose wide row is still live (drift), and a tombstone correctly marked.

3. After the migration the index is partial, the drifted wide row carries the record's `deleted`, and the correct one is unchanged.
4. A new live row for a tombstone's key inserts.
5. A second run changes nothing and doesn't fail.
6. A table holding two live rows for one key makes the migration throw (no partial apply).

### Writers — new `__integration__/services/deleted-source-id-rewrite.integration.test.ts`
Setup: an entity with records `k-1`, `k-2`. `k-2` is deleted through `RecordBatchWriteService.deleteMany`, the real delete path, so its wide row keeps `deleted` set.

7. `BulkTransformService.upsertSuccesses` with key `k-2`: no error, a new live `k-2` record with a new id, and the old one still deleted (both tables).
8. The REST sync pair (`upsertManyBySourceId` → `wideTable.upsertMany`) with `k-2`: the same outcome.
9. Writing `k-2` twice live (the second write while the first is live) still fills the one live record, with no third row.

### Routes — `__integration__/routes/entity-record.router.integration.test.ts`, new describe "a deleted record's key (#1442)"
10. Create with `sourceId: "k-2"` → 201, a new live record.
11. Import a row keyed `k-2` → it succeeds, with one new live record.

### Tool — `__integration__/tools/entity-management.integration.test.ts`
12. `entity_record_create` with the deleted record's source id → a success result, with a new record.

### Fixed masking test — `__integration__/services/bulk-transform-writes-by-target.integration.test.ts:271-290`
13. "counts a key whose only record is deleted as added" deletes through `RecordBatchWriteService.deleteMany`, leaving the wide row marked, with no hard delete. Before the fix it fails with 23505; after, it counts `{ filled: 0, added: 1 }`.

**Totals ≈ 13 cases** (2 reconciler, 4 migration, 3 writer, 2 route, 1 tool, 1 fixed).

## Acceptance criteria

- [ ] A keyed transform whose key matches only a deleted record completes and reports that key as added, with the batch's other keys filled.
- [ ] Creating, importing or syncing a record under a deleted record's key succeeds and creates a new record; the deleted record stays deleted and absent from queries.
- [ ] Two live records for one key are still refused.
- [ ] Every existing wide table's `__source_id_unique` index is partial after the migration, and every new entity's is too.
- [ ] A wide row whose record is deleted is marked deleted after the migration.

## Risks & rollback

- **Migration lock.** `DROP INDEX` takes `ACCESS EXCLUSIVE` on each table, held until the migration commits, so each wide table refuses reads and writes from its turn until the last table is done. Detected as slow requests during deploy. Acceptable at current volumes: the whole run takes seconds.
- **Migration failure on duplicate live keys.** Fail-closed: the deploy's migrate step fails and the whole transaction rolls back, so no table is left half-changed. The fix is to find the duplicate (`SELECT source_id … GROUP BY … HAVING count(*) > 1 WHERE deleted IS NULL`); it would itself be a pre-existing bug.
- **Rollback.** Forward-only. A follow-up migration could restore the full index only after removing tombstones that share a key with a live row; nothing needs that.
- **Fail mode for writers.** Unchanged: a real conflict still raises 23505, fail-closed.

## Amendment after code review

Code review found four gaps; each is fixed on this branch with a failing-first test.

1. **Layout-plan commit matches the live record.** A key can now hold a live record and deleted ones. `writeRecords` (`layout-plan-commit.service.ts`) keyed `findBySourceIds(…, { includeDeleted: true })` by source id, last read wins, and resurrecting a deleted one beside the live one failed the commit with 23505. It now prefers the live record and resurrects only when no live record holds the key. Test: `google-sheets-sync.integration.test.ts`, "fills the live record when a key also holds a deleted one". This narrows decision 1: the commit still resurrects, but only a key with no live record.
2. **Writers mark a batch's stale rows first.** A reap's mark is best effort (`markDeletedFromRecordsBestEffort`), so a deleted record's wide row can stay live until the next reap. `WideTableRepository.markRowsOfDeletedRecordsForKeys(connectorEntityId, sourceIds, client?)` marks the live rows under those keys whose record is deleted, one indexed `UPDATE … FROM "entity_records"` per chunk. `upsertMany` calls it per chunk and `BulkTransformService.upsertSuccesses` before its statement. Tests: the transform and REST cases in `deleted-source-id-rewrite.integration.test.ts`, each also run with the row left unmarked. This narrows the scope line: the reap's marking is still best effort, but a write no longer depends on it.
3. **`ensureTable` rebuilds a full index.** A table an older API task creates after the migration (a rolling deploy) gets the full index, which `IF NOT EXISTS` never replaces. `ensureTable` reads `pg_index.indpred` for `er__<id>__source_id_unique`; when the index has no predicate it marks drifted rows, as the migration does, and drops it, so the `CREATE` builds the partial one. Boot's `reconcileAll` runs it for every entity. Test: "ensureTable rebuilds a key index that still covers deleted rows" in the reconciler suite.
4. **The lock is longer than written.** The migration comment and the risk above now say `DROP INDEX` holds `ACCESS EXCLUSIVE` until commit.

## Files touched

- Edit: `apps/api/src/services/wide-table-reconciler.service.ts`
- New: `apps/api/drizzle/0173_wide-table-source-id-partial.sql`, `apps/api/drizzle/meta/0173_snapshot.json`; edit `apps/api/drizzle/meta/_journal.json`
- New: `apps/api/src/__tests__/__integration__/db/wide-table-source-id-partial.integration.test.ts`
- New: `apps/api/src/__tests__/__integration__/services/deleted-source-id-rewrite.integration.test.ts`
- Edit: `apps/api/src/__tests__/__integration__/services/wide-table-reconciler.service.integration.test.ts`, `…/services/bulk-transform-writes-by-target.integration.test.ts`, `…/routes/entity-record.router.integration.test.ts`, `…/tools/entity-management.integration.test.ts`
- New: `release-notes/unreleased/1442-deleted-record-key.md` (`kind: fix`)

## Next step

`docs/KEYED_WRITE_DELETED_SOURCE_ID.plan.md` slices this into two TDD commits, each leaving the tree green:
1. `ensureTable` goes partial, with its failing-first tests: the reconciler cases, the writer, route and tool cases (on freshly created tables), and the fixed masking test.
2. The migration for existing tables, with its tests, plus the release note.
