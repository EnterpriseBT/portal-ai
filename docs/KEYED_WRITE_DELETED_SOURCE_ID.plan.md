# A write that brings back a deleted record's key — Plan

**Make each wide table's key index count live rows only: first in `ensureTable` for new tables, then through a migration for existing ones, each slice behind failing-first integration tests.**

Spec: `docs/KEYED_WRITE_DELETED_SOURCE_ID.spec.md`. Discovery: `docs/KEYED_WRITE_DELETED_SOURCE_ID.discovery.md`. Issue: #1442. Builds on #450 (wide rows keep `deleted`) and #1422 (the transform's added count).

2 slices, each behind a green test suite and each leaving the repo compilable. They land as **commits on `fix/1442-keyed-transform-deleted-key`**, one feature in one PR (per `docs/ISSUE_PR_WORKFLOW.md` → "Phase = commit, not PR").

Run tests from the package (never invoke jest directly):

```bash
cd apps/api && npm run test:integration -- --testPathPattern <pattern>
cd apps/api && npm run test:unit -- --testPathPattern guard
```

Each slice: (1) write failing tests; (2) smallest change to green them; (3) focused run; (4) `npm run lint && npm run type-check` at the boundary, plus the API guard tests (#1444's CI failure was a repo-wide guard a touched-files run missed); (5) next slice.

Sequencing rationale:
- **Slice 1:** the writer tests create their entities fresh, so `ensureTable` alone greens them. It carries the release note, since it's the first change to shipped source.
- **Slice 2:** the migration reaches tables that existed before slice 1. Its tests build an old-shaped table by hand, so it depends on nothing but slice 1's DDL wording.

---

## Slice 1 — New wide tables count live rows only

`ensureTable` creates `__source_id_unique` partial on `deleted`. Every write path that creates a record for a deleted key passes on a newly created entity, and the masking test deletes the way the product does.

**Files**

- Edit: `apps/api/src/services/wide-table-reconciler.service.ts`: the index statement gains `WHERE "deleted" IS NULL`, with a #1442 comment.
- Edit: `apps/api/src/__tests__/__integration__/services/wide-table-reconciler.service.integration.test.ts` (spec cases 1–2).
- New: `apps/api/src/__tests__/__integration__/services/deleted-source-id-rewrite.integration.test.ts` (cases 7–9).
- Edit: `apps/api/src/__tests__/__integration__/routes/entity-record.router.integration.test.ts` (cases 10–11).
- Edit: `apps/api/src/__tests__/__integration__/tools/entity-management.integration.test.ts` (case 12).
- Edit: `apps/api/src/__tests__/__integration__/services/bulk-transform-writes-by-target.integration.test.ts:271-290` (case 13).
- New: `release-notes/unreleased/1442-deleted-record-key.md`: `kind: fix`, e.g. "Adding, importing, syncing or transforming a record under the key of one you deleted now works, instead of failing the whole write."

**Steps**

1. **Tests (cases 1, 2, 7–13).**
   - Case 13 swaps its hard `DELETE` of the wide row for `RecordBatchWriteService.deleteMany`.
   - Cases 7–12 delete through the same path.
   - Run them. Every case that writes a deleted key fails with 23505 on `__source_id_unique`; case 1 fails on the `indexdef`. Case 9 (rewriting a live key) passes already. It's there as a guard, not a failing-first case.
2. **Implement** the `WHERE "deleted" IS NULL` predicate in `ensureTable`. Green.
3. Lint + type-check; `npm run lint:release-notes` from the root; the API guard tests.

**Done when:** cases 1, 2 and 7–13 pass; the transform, record, sync and tool suites the spec names still pass (`--testPathPattern '(wide-table|bulk-transform|entity-record|entity-management|entity-records)'`).

**Risk:** a test helper elsewhere may create wide tables its own way and still assert a full index. The wider pattern run catches it.

---

## Slice 2 — Existing wide tables, through migration 0173

A hand-written migration re-marks wide rows whose record is deleted, then rebuilds each table's `__source_id_unique` as partial.

**Files**

- New, generated: `apps/api/drizzle/0173_wide-table-source-id-partial.sql`, `meta/0173_snapshot.json`, and the `meta/_journal.json` entry, from `npm run db:generate -- --custom --name wide-table-source-id-partial` in `apps/api`. The `DO $$` body is filled by hand, as the spec's Surface pins it.
- New: `apps/api/src/__tests__/__integration__/db/wide-table-source-id-partial.integration.test.ts` (spec cases 3–6), shaped like `unique-entity-tag-name.integration.test.ts`: read the `.sql`, split on `--> statement-breakpoint`, execute.

**Steps**

1. **Tests (cases 3–6).** The setup creates an `er__` table with the **old** full index by hand, a drifted tombstone (record deleted, wide row live), a correctly marked tombstone, and live rows. Run; they fail because the migration file doesn't exist yet.
2. **Implement**: generate the empty migration, then write the loop. Its table filter matches `er\_\_%` with `deleted`, `source_id` and `entity_record_id`. Per table: the `UPDATE … FROM entity_records` re-mark, `DROP INDEX IF EXISTS`, then `CREATE UNIQUE INDEX … WHERE "deleted" IS NULL` under the same name, with the header comment. Green.
3. `npm run lint:migrations` from the root (no destructive patterns; a literal-principal check doesn't apply); then `npm run db:migrate` against the local database, checking that `pg_indexes` shows both local `er__` tables partial. Lint + type-check; guards.

**Done when:** cases 3–6 pass, `lint:migrations` passes, the local database's wide indexes are partial after `db:migrate`, and re-running the transform from #1422's adversarial §1.4 adds `row-3` (smoke).

**Risk:**
- The journal and snapshot must be committed with the `.sql` (a drizzle migration missing its journal entry never runs).
- Fresh-DB CI runs all migrations in one transaction, so the loop must run cleanly when there are no `er__` tables. Case 5's no-op run, and CI's fresh database, both cover it.

---

## Sequence summary

| Slice | Lands | Gate |
|---|---|---|
| 1 | Partial index for new tables; per-writer tests; fixed masking test; release note | Cases 1, 2, 7–13 green; related integration suites green |
| 2 | Migration 0173 for existing tables | Cases 3–6 green; `lint:migrations`; local `db:migrate` shows partial indexes |

## Cross-slice notes

- **The local database needs slice 2's migration before any manual smoke.** Slice 1 changes only new tables, and ledger's table predates it. `npm run dev` seeds but doesn't migrate, so run `npm run db:migrate` in `apps/api` before smoke.
- **The spec named slice 2 for the release note;** the plan moves it to slice 1, the first to change shipped source, so `lint:release-notes` never fails the branch.
- **Docs to sync:** no tool description, Help entry or durable doc describes the old behavior. The failure only ever showed as a raw `BULK_TRANSFORM_TARGET_UPSERT_FAILED` (23505), so nothing user-facing needs rewording. `troubleshooting.util.ts` has no entry citing it (checked).
- **After merge:** the next prod release runs `0173`. Add it to the prod release checklist's migration list, with the write-lock note.

## Next step

Implementation starts on this branch with slice 1, tests first, one commit per slice, once discovery, spec and plan are confirmed.
