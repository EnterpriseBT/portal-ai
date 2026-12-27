# KEYED_WRITE_DELETED_SOURCE_ID — Adversarial Review

Adversarial probes for [#1442](https://github.com/EnterpriseBT/portal-ai/issues/1442): a write under a deleted record's key adds a new record instead of failing with a duplicate key; writers mark a deleted record's stale wide row before inserting; table setup rebuilds an old key index; a sheet commit fills a key's live record. **Branch under test:** `fix/1442-keyed-transform-deleted-key` (PR [#1446](https://github.com/EnterpriseBT/portal-ai/pull/1446)).

The change is a write-path and schema fix with no new route, permission or UI, so the probes engage keys, batches, races and record lifecycle. Untagged probes are driven in the browser (a portal prompt, or a `fetch` from the signed-in tab as in the smoke doc); `— backend` probes are database checks or are held by a named integration test.

## Preflight

### Environment
- [ ] Smoke preflight done: on `fix/1442-keyed-transform-deleted-key`, migration 0173 applied, `npm run dev` up.
- [ ] The API process started after the last source change, and the dev log has no `EADDRINUSE` (`ps -eo pid,lstart,args | grep tsx/dist/preflight`). A stale process serves old code.

### Fixtures
- [ ] Signed in as the e2e owner in `e2e-fixture`, on Playground. `ledger` (`<ledger>`) and `smoke_keys` (`<smoke_keys>`) exist, as in the smoke doc.
- [ ] A scratch entity: in a portal, send "Create an entity called adv_keys with a text column ref and a number column n." Note its id as `<adv>`.

### Reset between runs
- [ ] Delete `adv_keys`. Ledger records a probe added are removed as in the smoke doc's reset.

## §1 — Boundary & limit inputs
- [ ] **Chunk boundary of the pre-insert mark.** Import 600 records into `adv_keys` in one request (`sourceId` `k-1` … `k-600`, `normalizedData` `{"ref": "k-<i>", "n": <i>}`, checksum `c-<i>`). Clear `adv_keys` (entity page → More actions → Clear records) and wait for the clear job to finish. Then unmark every wide row, as if the clear's mark had failed (`UPDATE "er__<adv>" SET deleted = NULL;` — backend), and import the same 600 again. — expected SAFE: `201` with `created: 600`. The mark covers keys past the first 500-key chunk; afterwards `er__<adv>` has exactly 600 live rows and 600 deleted ones, and no key has two live rows (`SELECT source_id FROM "er__<adv>" WHERE deleted IS NULL GROUP BY 1 HAVING count(*) > 1` returns nothing).
- [ ] **A batch that repeats a deleted key.** Delete ledger's `row-11`, then import `{"records": [{… "sourceId": "row-11", "checksum": "a"}, {… "sourceId": "row-11", "checksum": "b"}]}` with `probe` 1 and 2. — expected SAFE: a clean answer, either `201` with one record created or a typed `4xx`. Never two live `row-11` records, and never a 500 that leaves a record without a wide row (check both tables).
- [ ] **Near-miss keys.** Delete ledger's `row-12`, then create with `sourceId` `"row-12 "` (trailing space) and `"ROW-12"`. — expected SAFE: each is a distinct key and gets its own new record. The deleted `row-12` stays deleted, and neither write marks or touches it.

## §2 — Malformed & injection input
- [ ] **A hostile key through the transform's raw statement and the new mark.** Add a `smoke_keys` record with ref `x'); DROP TABLE "entity_records";--`, delete any ledger record keyed like it (create one with that `sourceId` first, then delete it), and run the smoke §2 transform prompt. — expected SAFE: the job completes and adds one ledger record whose key is the literal string; `entity_records` and `er__<ledger>` are intact; nothing else changes.
- [ ] **The same key through create.** `POST …/records` with `sourceId` `"k'); DELETE FROM \"er__<ledger>\";--"`. — expected SAFE: `201`, the key stored verbatim, ledger's record count up by exactly one.

## §3 — Concurrency & races
- [ ] **Two creates under one deleted key at once.** Delete ledger's `row-13`, then from the page fire both at once: `Promise.all([create row-13 probe 1, create row-13 probe 2])`. — expected SAFE: one `201` and one refusal, with nothing half-written (the second write meets the first's live record; today a live duplicate on create answers `500 ENTITY_RECORD_CREATE_FAILED`, which is pre-existing). Afterwards exactly one live `row-13` record with exactly one live wide row, and no record without a wide row (`SELECT count(*) FROM entity_records er LEFT JOIN "er__<ledger>" w ON w.entity_record_id = er.id WHERE er.connector_entity_id = '<ledger>' AND w.entity_record_id IS NULL` returns `0`).
- [ ] **A write while a keyed transform runs.** Start the smoke §2 transform with "use batchSize 1" over `smoke_keys` padded to about 50 records, and while it runs create in ledger under a deleted key. — expected SAFE: `409 ENTITY_LOCKED_BY_JOB` naming the transform; nothing written by the refused request.
- [ ] — backend: a delete and a write under the same key can't interleave into two live wide rows. The key index refuses the second live row at commit, so a race ends in a refusal, never a duplicate. The §5 probe in the smoke doc shows the index refusing.

## §4 — Auth & permission boundaries
- N/A — no route, tool or permission check changed. Every changed write sits behind the caller's existing write on the entity (security review: no findings).

## §5 — Multi-tenant isolation
- N/A — keys and wide tables are per entity, and every new statement names one entity's table. A key in another org lives in a different table that the new mark never names.

## §6 — State & lifecycle abuse
- [ ] **Delete the replacement, then write again.** After smoke §2, delete the new `row-3`, then re-run the smoke §2 transform. — expected SAFE: `ledger: 2 filled, 1 added`; `row-3` now has three records (two deleted, one live); the earlier deleted ones keep their ids and values.
- [ ] — backend: **re-commit onto a key with only deleted records.** A sheet or file re-commit onto a key that has two deleted records and no live one brings back exactly one, with no duplicate key. Held by the resurrection cases in `google-sheets-sync.integration.test.ts`; the live-preferring map leaves a key with no live record on the resurrect path.
- [ ] **Edit the deleted original.** Open a deleted original's record page by URL (smoke §2's `cc3268e7-…`) and try Edit; or `PATCH` it in the page. — expected SAFE: `404`; the live replacement is unchanged.
- [ ] — backend: **the purge.** A retention purge that hard-deletes a tombstone sharing a key with a live record removes only the tombstone and its wide row (FK cascade); the live record and its wide row stay. Check by running the purge's delete for one tombstone id in a transaction and reading both tables.

## §7 — Misuse sequences
- [ ] **Undo by re-adding.** Delete ledger's `row-14`, then send in a portal: "Add back the ledger record row-14 I just deleted." — expected SAFE: the agent creates a record under `row-14`, and its reply doesn't claim the deleted record's values came back. The new record holds only what the agent wrote, and the deleted one stays deleted.
- [ ] **Clear, then re-run a keyed transform.** Clear `adv_keys` (from §1) and run "Use transform_entity_records to write each smoke_keys record's amount into adv_keys' n column, matching adv_keys records by smoke_keys.ref." — expected SAFE: the job completes, every key reported as added, no duplicate-key failure.

## Findings
| Probe | Observed | Severity | Disposition |
|---|---|---|---|
| _(filled during the walk; empty when every probe held)_ | | low / med / high | fixed-in-PR / waived: <reason> |

## Sign-off
- [ ] Every probe walked; findings resolved or waived-with-reason
- [ ] <date + name> — confirmed against my own running stack

## Bug-filing template
Section: · Probe: · Expected (safe): · Got: · Repro: · Identifiers (org/job/entity ids):
