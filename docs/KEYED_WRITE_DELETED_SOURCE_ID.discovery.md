# A write that brings back a deleted record's key — Discovery

**Issue:** [EnterpriseBT/portal-ai#1442](https://github.com/EnterpriseBT/portal-ai/issues/1442)

**Why this exists.** A keyed bulk transform into an entity fails, the whole batch with it, when one of its keys belongs to a record that was soft-deleted. Found in #1422's adversarial walk: ledger's `row-3` was deleted, a transform keyed on `row-3` ran, and every record in the batch failed with `23505 … er__<ledger>__source_id_unique`. No data is harmed, but a key that once existed blocks every later transform into that entity until the tombstone is purged (30 days by default). Deleting a wrong record and re-running a fill, the fix Help gives for duplicate records, walks straight into it.

The two indexes disagree about what a deleted record is. `entity_records` keeps one **live** record per source id. The entity's wide table `er__<id>` keeps one row per source id, **deleted or not**. A writer that creates a new record for a deleted key passes the first and fails the second. The transform is only where it was seen: REST sync, record import, record create and the create tool take the same path. This is the change that makes the wide table count only live rows, as `entity_records` does.

## The current shape

### The two indexes

| Index | Location | Shape |
|---|---|---|
| `entity_records_entity_source_unique` | `apps/api/src/db/schema/entity-records.table.ts:64-66` | `(connector_entity_id, source_id) WHERE deleted IS NULL` |
| `er__<id>__source_id_unique` | `apps/api/src/services/wide-table-reconciler.service.ts:283` (`ensureTable`, L240-289) | `(source_id)`, no predicate |

The wide table's PK is `entity_record_id`, with an FK to `entity_records(id) ON DELETE CASCADE`. `deleted` is a nullable column, "cleared on resurrection" per the comment at L257-260. A soft-deleted record keeps its wide row with `deleted` set (#450).

`ensureTable` creates the index with `CREATE UNIQUE INDEX IF NOT EXISTS`, which checks the name only. Boot runs `reconcileAll()` (`src/index.ts:286` → `wide-table-reconciler.service.ts:344`) for every live entity, but it never replaces an existing index, and there is no wide-table schema version. Changing `ensureTable` alone reaches new entities only.

### Who writes a new record for a deleted key

Every wide-table writer conflicts on `entity_record_id`, never on `source_id`:
- `wide-table.repository.ts:519` (`upsertMany`), whose SET clears `deleted`;
- `bulk-transform.service.ts:885` (`upsertSuccesses`);
- `wide-table-statement.cache.ts:272,360`, which is used only by tests.

These paths create a **new** `entity_records` id for a key whose record is deleted, so their wide insert collides:

| Path | Location |
|---|---|
| Keyed bulk transform | `bulk-transform.service.ts:874` (record upsert `ON CONFLICT … WHERE deleted IS NULL`), then `:885` |
| REST sync | `findBySourceIdsForSync` skips deleted rows on purpose (`entity-records.repository.ts:708-716`, "Resurrection is deliberately not introduced"), then `upsertManyBySourceId` and `wideTable.upsertMany` |
| Record import route | `entity-record.router.ts:929` (`findBySourceIds` without deleted, ~L977, then L1049/L1058) |
| Record create route | `entity-record.router.ts:738` (user-supplied `sourceId` at L775, wide upsert at L814) |
| Create tool | `tools/entity-record-create.tool.ts:151,203,231` |

One path already handles it: **layout-plan commit** (Google Sheets, Excel and file upload). `writeRecords` (`layout-plan-commit.service.ts:883`, `findBySourceIds(…, { includeDeleted: true })` at L938-943) **resurrects** the tombstone. It reuses the old record id through `bulkResurrect` (`entity-records.repository.ts:373`), and `upsertMany` clears the wide row's `deleted`. That's covered by `google-sheets-sync.integration.test.ts:681`.

### Delete and purge

- **Record delete, the agent tool, and bulk clear** soft-delete the record and mark its wide row in one transaction (`record-batch-write.service.ts:111-143`, `entity-record-clear.processor.ts:46-56`).
- **Sync and commit reaps** mark wide rows best-effort (`markDeletedFromRecordsBestEffort`, `wide-table.repository.ts:1002-1037`).
- **Purge** hard-deletes tombstoned `entity_records` after `ENTITY_RECORD_RETENTION_DAYS` (default 30; `environment.ts:283-298`), and the wide rows follow through the FK cascade.

### Readers

No reader looks a wide row up by `source_id` expecting one row. `portal-sql.service.ts` exposes `w.source_id` for joins between entities, and session views filter the wide row's `deleted` (#450), so a tombstone and a live row with the same source id don't both reach a query.

### A test that hides the bug

`bulk-transform-writes-by-target.integration.test.ts:271-290` ("counts a key whose only record is deleted as added") hard-deletes the wide row, "as the delete path does". That stopped being true with #450. The delete path keeps the row, which is exactly what this bug needs.

## The design space

### Decision 1 — What a write to a deleted key creates

**A. A new record; the tombstone stays deleted.** Make the wide index partial (`WHERE deleted IS NULL`), as `entity_records` is. Every path above then succeeds without changing any writer, and the deleted record stays the user's deleted record until it's purged.

**B. Resurrect the tombstone everywhere**, as layout-plan commit does. Reuse the deleted record's id and clear `deleted` on both tables. Every writer needs a `findBySourceIds({ includeDeleted })` read and the `bulkResurrect` step. A partial write then brings back the deleted record's **other** columns: a transform writes `probe`, and the record returns with the `amount` and `region` the user deleted. REST sync's no-resurrection rule was a recorded decision (`entity-records-source-id-projection.test.ts:13-17`).

**C. Refuse the key.** Report it as a per-record failure ("a deleted record holds this key"). The user is blocked for 30 days, or until a purge, with no way to undo it.

| | A. New record | B. Resurrect | C. Refuse |
|---|---|---|---|
| Writers changed | none | 5 | 5 |
| Deleted data comes back | no | yes, on a partial write | no |
| Matches the record table's rule | yes | n/a | n/a |
| User can write the key | yes | yes | no, for 30 days |
| History of the deleted record | kept as a tombstone | overwritten | kept |

**Lean: A.** It puts the wide table under the same rule as `entity_records` (one live row per key), fixes every path at the index, and never revives data the user deleted. Layout-plan commit keeps resurrecting: a full replay re-derives every column, so nothing stale comes back.

### Decision 2 — Reaching the existing wide tables

`IF NOT EXISTS` won't change an index that exists, so existing entities need a migration.

**A. A data migration that loops over every `er__%` table**, dropping `<t>__source_id_unique` and creating it again with `WHERE deleted IS NULL` under the same name. The precedent is the loops in `0055`, `0084`, `0123` and `0149`. `ensureTable` changes in the same commit, for new tables.

**B. Teach `ensureTable` to compare the index's predicate and rebuild it at boot.** Self-healing, but it adds a DDL rebuild to a startup path that runs before traffic, on every instance.

**C. Create a second, partial index under a new name and drop the old one later.** Two releases for a constraint change.

**Lean: A.** One forward migration, matching the house pattern. It carries `-- destructive-ok: <reason>` for `lint:migrations` (it drops an index, not data). It runs as plain `CREATE UNIQUE INDEX` inside the migration's transaction, not `CONCURRENTLY`, which a transaction refuses. This is a conscious downgrade: it blocks writes to each wide table while its index builds, which is acceptable at current data volumes, where no prod table is large.

### Decision 3 — Wide rows that disagree with their record

A sync or commit reap marks wide rows best-effort. When that marking fails, a record is deleted while its wide row stays live, and a partial index still collides on that row. A record's wide `deleted` is copied from the record everywhere else.

**A. Leave it.** It's a separate drift bug, with its own existing best-effort reasoning.
**B. Have the migration also mark wide rows deleted where their record is deleted**, as `0149_mark-agent-deleted-wide-rows.sql` did for agent deletes.

**Lean: B.** It's one `UPDATE … FROM entity_records` per table in the same loop. Without it, the new index can be created over drift that keeps the bug alive for those keys, and the migration's own build would fail on a table holding two live rows for one key, which can't exist while the records agree.

## Tradeoff comparison

| | D1: new record (partial index) | D2: loop migration | D3: re-mark drift |
|---|---|---|---|
| Spread to spec | Yes | Yes | Yes |
| Changes a writer | No | No | No |
| New pattern | No (mirrors `entity_records`) | No (`0055`/`0084`/`0149`) | No (`0149`) |

## Recommendation

1. Make every wide table's `__source_id_unique` index partial, `WHERE "deleted" IS NULL`: in `WideTableReconcilerService.ensureTable` for new tables, and through a data migration for existing ones.
2. The migration loops over every `er__%` table. Per table, it first marks wide rows deleted where their record is deleted, then drops `__source_id_unique` and creates it partial under the same name. It carries `-- destructive-ok: drops and rebuilds an index; no data`.
3. No writer changes. A write to a deleted record's key creates a new record; the tombstone stays deleted until it's purged. Layout-plan commit keeps resurrecting.
4. Each path that brings a deleted key back gets an integration test that the write succeeds, a new live record exists, and the tombstone is still deleted: keyed bulk transform, REST sync, record import, record create, and the create tool.
5. Fix `bulk-transform-writes-by-target.integration.test.ts:271-290` to soft-delete through the real delete path instead of hard-deleting the wide row. With that change, the test fails before the fix.
6. Add a reconciler test that the index is partial (`pg_indexes.indexdef` contains `WHERE (deleted IS NULL)`), extending Case B at `wide-table-reconciler.service.integration.test.ts:549`.
7. A transform counts such a key as **added** (#1422), which is already right; no report change.

## Open questions

1. **Should REST sync resurrect instead, now that it can write?** A record its endpoint stops returning, then returns again, would become a new record with a new id, so pins or links to the old id don't follow it. Lean: no. That keeps the recorded no-resurrection rule; a full sync rewrites every column anyway, so resurrection gains only the id. The spec confirms whether anything keeps a record id across a reap (not surveyed here); if something does, this question reopens.
2. **Should the record create route refuse a `sourceId` that belongs to a deleted record?** Lean: no. It creates a new record, the same rule as every other writer.
3. **Do the 23505 handlers that exist for this index need a change?** The bulk-transform failure maps a 23505 to `BULK_TRANSFORM_TARGET_UPSERT_FAILED`. Lean: no change. A 23505 can still mean two live rows, a real conflict.

## Enterprise-scale considerations

- **Concurrency & correctness.** Lean: the partial index keeps the invariant that matters, one live row per key, enforced by the database in every writer, under the same write transactions and job locks as today. Two concurrent creates of one key still collide on `entity_records` first.
- **Accuracy & auditability.** Lean: a deleted record stays a tombstone with its own id, history and `deleted_by`, instead of being overwritten by a resurrection.
- **Failure modes.** Lean: fail-closed stays. A real duplicate live key still raises 23505. The migration is all-or-nothing in its transaction; a table that can't take the index (two live rows for a key, after D3's re-mark) fails the deploy instead of silently skipping it.
- **Scale & unbounded growth.** Lean: the index build is O(rows) per table, under a write lock (see Decision 2). Tombstones still purge on the existing schedule, so a key reused many times holds at most a window of tombstones.
- **Multi-tenancy.** N/A because the index is per entity, and every entity belongs to one org; nothing crosses an org.
- **Contract stability.** N/A because no API, tool or result shape changes.
- **Data lifecycle.** Lean: unchanged. Tombstones live `ENTITY_RECORD_RETENTION_DAYS` and leave with the FK cascade on purge.

## What this doesn't decide

- **#1443 (a blank key adds a record with an empty source id).** A separate bug in the transform's key handling.
- **The best-effort reap marking (Decision 3's cause).** The migration repairs existing drift; why a reap's mark can fail and stay failed is its own question.
- **Building indexes `CONCURRENTLY`.** It needs a migration runner that can run a statement outside a transaction, which the house runner doesn't offer; revisit when a table is large enough for the write lock to matter.

## Next step

`docs/KEYED_WRITE_DELETED_SOURCE_ID.spec.md` pins the index DDL, the migration's per-table statements and its lint marker, and the tests per writer. `docs/KEYED_WRITE_DELETED_SOURCE_ID.plan.md` slices it into about three TDD commits: the masking test is fixed and new failing tests are written per writer, then `ensureTable` and the migration go in, then the docs and release note.
