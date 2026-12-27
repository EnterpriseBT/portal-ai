# KEYED_WRITE_DELETED_SOURCE_ID — Smoke Suite

Manual smoke test for [#1442](https://github.com/EnterpriseBT/portal-ai/issues/1442): a write that adds a record under a deleted record's key now adds a new record instead of failing with a duplicate key. That covers a keyed transform, a record create or import, the agent's record create, and a sync. The deleted record stays deleted.

**Branch under test:** `fix/1442-keyed-transform-deleted-key` (PR [#1446](https://github.com/EnterpriseBT/portal-ai/pull/1446)).

Steps tagged `— manual` need a person (a real vendor account, or judging the agent's reply). Steps tagged `— backend` are database checks (`psql "$DATABASE_URL"` from `apps/api`), or are held by the named integration test. Every other step can be walked by `/smoke-walk`. Where a step says "in the page", run the request as a `fetch` from the signed-in app tab, using the `auth0spajs` access token from localStorage as the bearer.

## Preflight

### Environment

- [ ] `git checkout fix/1442-keyed-transform-deleted-key && git pull --ff-only`
- [ ] `npm install`. Core is unchanged, so no core build is needed.
- [ ] `cd apps/api && npm run db:migrate`. This applies migration `0173_wide-table-source-id-partial`, and `npm run dev` doesn't migrate.
- [ ] `npm run dev` boots cleanly (API :3001, web :3000). The API log shows no error from boot's wide-table reconcile.

### Fixtures

- [ ] Signed in as the e2e owner, in the `e2e-fixture` org, on the **Playground** station.
- [ ] The station has the `ledger` entity attached, from the #1422 smoke: records with position-based keys (`row-2` … `row-1501`) and a `probe` number column. Note ledger's entity id from its URL (`/entities/<id>`); the steps call it `<ledger>`.
- [ ] The `smoke_keys` entity exists with 3 records: ref `row-2` amount 10, ref `row-3` amount 20, ref `L-9` amount 90. If it's missing, open a portal on Playground and send: "Create an entity called smoke_keys with a text column ref and a number column amount, and add three records: ref row-2 amount 10, ref row-3 amount 20, ref L-9 amount 90."
- [ ] Note `smoke_keys`'s entity id from its URL; §4 calls it `<smoke_keys>`.

### Reset between runs

- [ ] Delete the records the walk added to `ledger`. Filter its records list to the ones whose `day` is empty, since an added record has only `probe` set, and delete them in one bulk action. Then send "Clear the probe column on ledger" in a portal.
- [ ] Deleted ledger records stay deleted; the next run uses the next unused keys, or `row-3`/`row-5`/`row-6`/`row-7` again, since a key that already has a deleted record is exactly the case under test.

## §1 — Migration and the key index (spec AC4, AC5)

- [ ] — backend: every wide table's key index counts live rows only.
  `SELECT count(*) FROM pg_indexes WHERE indexname LIKE 'er\_\_%\_\_source\_id\_unique' AND indexdef NOT LIKE '%WHERE (deleted IS NULL)';`
  Expected: `0`.
- [ ] — backend: no live wide row belongs to a deleted record on ledger.
  `SELECT count(*) FROM "er__<ledger>" w JOIN entity_records er ON er.id = w.entity_record_id WHERE er.deleted IS NOT NULL AND w.deleted IS NULL;`
  Expected: `0`.
- [ ] — backend: the migration's rollback on two live rows for one key, and running it twice, are held by `wide-table-source-id-partial.integration.test.ts`.

## §2 — A keyed transform onto a deleted key (spec AC1)

- [ ] Open ledger's records, search `row-3`, open the record, and delete it. Expected: it's gone from the list, and a search for `row-3` finds nothing.
- [ ] In a new portal on Playground, send: "Use transform_entity_records to write each smoke_keys record's amount into ledger's probe column, matching ledger records by smoke_keys.ref."
- [ ] Expected, live: the job completes, with no duplicate-key failure. The progress block shows "Completed" and, under "Records written per entity", `ledger: 1 filled, 2 added`, for `row-3` and `L-9`.
- [ ] Expected, data: ledger's `row-2` has `probe` 10. A search for `row-3` shows exactly one record: a new one with `probe` 20 and every other column empty, not the deleted original.
- [ ] — backend: the deleted original is still deleted, and the new record has its own live wide row.
  `SELECT id, deleted IS NOT NULL AS deleted FROM entity_records WHERE connector_entity_id = '<ledger>' AND source_id = 'row-3';`
  Expected: two rows, one deleted (the original) and one live.

## §3 — Create, import and the agent's create under a deleted key (spec AC2)

- [ ] Delete ledger's `row-5`, `row-6` and `row-7` through the records list, as in §2.
- [ ] Create, in the page: `POST http://localhost:3001/api/connector-entities/<ledger>/records` with body `{"normalizedData": {"probe": 5}, "sourceId": "row-5"}`.
  Expected: `201`, and the returned `record.id` differs from the deleted `row-5`'s id.
- [ ] Import, in the page: `POST http://localhost:3001/api/connector-entities/<ledger>/records/import` with body `{"records": [{"data": {"probe": 6}, "normalizedData": {"probe": 6}, "sourceId": "row-6", "checksum": "smoke-1442-row-6"}]}`.
  Expected: `201` with `created: 1`.
- [ ] In a portal, send: "Add a record to ledger with source id row-7 and probe 7." Expected: the agent's record create succeeds and it reports the new record. No duplicate-key error appears.
- [ ] Expected, data: ledger's records searched for `row-5`, `row-6` and `row-7` each show exactly one record, with `probe` 5, 6 and 7. None of the deleted originals shows in the list or in a record count.
- [ ] — manual: a Google Sheets or REST API connector whose source still has a row you deleted: delete one of its records in the app, delete the row from the source, sync, put the row back, and sync again.
  Expected: the sync completes, and the record is back once, as a single live record. Held for REST sync by `deleted-source-id-rewrite.integration.test.ts` ("REST sync's record and wide-row writes…").

## §4 — Code-review cases

- [ ] — backend: a sheet or file re-commit onto a key that has both a live and a deleted record fills the live record and leaves the deleted one deleted. After §2, ledger's `row-3` is such a key. Held by `google-sheets-sync.integration.test.ts` ("fills the live record when a key also holds a deleted one").
- [ ] — backend: a deleted record whose wide row was left live, as a failed delete mark leaves it, doesn't block a write under its key. Delete ledger's `row-8` in the app, then unmark its wide row:
  `UPDATE "er__<ledger>" w SET deleted = NULL FROM entity_records er WHERE er.id = w.entity_record_id AND er.source_id = 'row-8';`
  Then create in the page with `{"normalizedData": {"probe": 8}, "sourceId": "row-8"}`. Expected: `201`, and the old row's wide row is marked deleted again:
  `SELECT count(*) FROM "er__<ledger>" WHERE source_id = 'row-8' AND deleted IS NULL;` returns `1`.
- [ ] — backend: an API boot rebuilds a key index that still covers deleted rows, as on a table an older task created during a deploy.
  `DROP INDEX "er__<smoke_keys>__source_id_unique"; CREATE UNIQUE INDEX "er__<smoke_keys>__source_id_unique" ON "er__<smoke_keys>" (source_id);`
  Restart the API (save any file under `apps/api/src`). Expected: the §1 index query returns `0` again.

## §5 — Error and edge cases (spec AC3, Risks)

- [ ] — backend: two live rows still can't share a key. Give live `row-9` the live key `row-2`:
  `UPDATE "er__<ledger>" SET source_id = 'row-2' WHERE source_id = 'row-9' AND deleted IS NULL;`
  Expected: `ERROR: duplicate key value violates unique constraint "er__<ledger>__source_id_unique"`, and nothing changes.
- [ ] Rerun the §2 transform prompt unchanged. Expected: `ledger: 3 filled, 0 added`. `row-3` and `L-9` now match the records the first run added, and no third record appears for either.

## Sign-off

- [ ] Every section above verified
- [ ] <date + name>: confirmed against my own running stack

## Bug-filing template

Section: · Expected: · Got: · Repro: · Identifiers (org/job/entity ids):
