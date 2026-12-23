# A transform onto its own entity fills its records — Spec

Pins the contract for filling a transform's own source entity in place: the conditional `keyField` rule, the in-place writer, the record identity carried from the page read to the writer, and the result. Discovery: `docs/TRANSFORM_ONTO_OWN_ENTITY.discovery.md`. Issue: [#1418](https://github.com/EnterpriseBT/portal-ai/issues/1418) (Bug).

## Key decisions (flag for review)

1. **A write to the source entity is a write by identity.** Its value goes to the source record the row came from (`entity_record_id`), scoped by org and entity, and only to a live record. It never inserts, and never changes a record's `source_id`, `origin`, `created_by`, `source_portal_id`, `data` or validation.
2. **`keyField` is conditional.** Required when any write targets another entity; refused when every write targets the source. Writes to other entities keep today's semantics, including inserting when no record has the key.
3. **Every source row reaches a source write.** No dedupe by key for a job that writes its source (`DISTINCT ON` runs only when every write targets another entity); other targets keep the writer's last-wins dedupe by key.
4. **A source record deleted before its write is skipped and counted** (`recordsSkipped`), never re-created.
5. **No data migration** for duplicates made before the fix: a sync or re-import reaps them, and a troubleshooting entry says how to delete them (discovery open question 1). Revalidation after a transform write stays out of scope (open question 2). The tool kind follows the same rule, keyed by `entity_record_id` (open question 3).

## Scope

### In scope

- The tool's key rule and its two new refusals; `keyField` optional in the tool schema, the job metadata and the mirror.
- `BulkTransformService.updateInPlace`; `runBatch` and the tool dispatcher carrying each source row's `entity_record_id`; `fanOutBatch` routing a source write to the in-place writer.
- The result's `recordsSkipped`; the tool description, `expression.value`, `sql-projection.util.ts`'s message; a troubleshooting entry; the release note.

### Out of scope

- Cleaning up existing duplicates; revalidating records after a write; keeping `entity_records.data` in step with wide columns.
- #1417's compute phase (it reuses this rule: stage `entity_record_id` beside the key).

## Surface

### Tool input — `apps/api/src/tools/transform-entity-records.tool.ts`

```ts
keyField: z
  .string()
  .optional()
  .describe(
    "Only for writes to another entity: the source wide-column matched " +
      "against that entity's `source_id` (a record with no match is " +
      "inserted), e.g. `c_parcel_id`. Leave it out when every write " +
      "targets the source entity: those fill the source records themselves."
  ),
```

The SQL `expression.value` description drops "Leave out `keyField`: it is written to the target's `source_id` automatically" and says instead that a write to the source entity fills the record each row came from. The tool description (`:179–190`) gains one sentence with the same rule. `transform_entity_records`'s budget in `apps/api/src/__tests__/services/agent-prefix.budgets.ts` is re-measured (raised only if needed, with the reason in the commit).

**Pre-flight key rule**, before the existing wide-column check (`:289–312`), with `selfWrites = writes.filter(w => w.targetConnectorEntityId === sourceConnectorEntityId)`:

| Writes | `keyField` | Result |
|---|---|---|
| all to the source | absent | OK; no key check |
| all to the source | present | `400 BULK_JOB_KEY_FIELD_NOT_ALLOWED` |
| any to another entity | absent | `400 BULK_JOB_KEY_FIELD_REQUIRED`, `details.targetConnectorEntityIds` = the other targets |
| any to another entity | present | today's `BULK_JOB_KEY_FIELD_INVALID` check, then OK |

Both refusals are typed tool results (the tool's existing `ApiError` → result path), returned before `enqueueExclusive`.

### Error codes — `apps/api/src/constants/api-codes.constants.ts`

- `BULK_JOB_KEY_FIELD_REQUIRED`: "keyField is required: a write targets another entity, and keyField picks which of its records each source row fills." Recommendation: "Pass the source column whose values match the other entity's records (its `source_id`)."
- `BULK_JOB_KEY_FIELD_NOT_ALLOWED`: "keyField applies only to writes to another entity; every write here targets the source entity, which is filled record by record." Recommendation: "Leave out keyField."

### Job metadata — `packages/core/src/models/job.model.ts`

`BulkTransformMetadataSchema.keyField` becomes `z.string().optional()`, documented as "Matches source rows to another target's records by `source_id`; absent when every write targets the source." The stale "read-only during the job, no lock" on `sourceConnectorEntityId` becomes "locked during the job (`JOB_LOCK_SCOPES`)". Jobs queued before the change carry a `keyField` and run as before, except that their writes to the source go in place.

`BulkTransformResultSchema` gains:

```ts
/** #1418: source records whose write was skipped because the record was
 *  deleted after the page read. Absent when none. */
recordsSkipped: z.number().int().positive().optional(),
```

### Mirror — `packages/core/src/registries/builtin-toolpacks.ts:959–993`

`keyField` loses its `required` entry and takes the new description; the descriptions match the tool's. `builtin-toolpack-schema-parity.test.ts` holds it.

### Writer — `apps/api/src/services/bulk-transform.service.ts`

```ts
export interface UpdateInPlaceOptions {
  /** The job's source entity: the only entity this writes. */
  connectorEntityId: string;
  organizationId: string;
  jobId: string;
  /** One per source record; `recordId` is its entity_record_id. */
  successes: Array<{ recordId: string; value: Record<string, unknown> }>;
  /** The job's actor, stamped as updated_by. */
  userId: string;
}
export interface UpdateInPlaceResult {
  rowsUpdated: number;
  /** Records deleted (or not in this org/entity) since the page read. */
  rowsSkipped: number;
  droppedKeys: string[];
}
static async updateInPlace(opts: UpdateInPlaceOptions): Promise<UpdateInPlaceResult>;
```

One statement:

```sql
WITH input_rows("rid", "v_0", …) AS (VALUES …),
updated_records AS (
  UPDATE "entity_records" er
     SET "synced_at" = <now>, "updated" = <now>, "updated_by" = <userId>
    FROM input_rows ir
   WHERE er."id" = ir."rid"                 -- entity_records.id is text
     AND er."organization_id" = <org>
     AND er."connector_entity_id" = <entity>
     AND er."deleted" IS NULL
  RETURNING er."id", er."source_id", er."is_valid")
INSERT INTO "er__<entity>" ("entity_record_id", "organization_id", "synced_at", "is_valid", "source_id", <cols>)
SELECT ur."id", <org>, <now>, ur."is_valid", ur."source_id", ir."v_i"::<pgType> …
  FROM updated_records ur JOIN input_rows ir ON ir."rid" = ur."id"
ON CONFLICT ("entity_record_id") DO UPDATE SET <cols> = EXCLUDED.<cols>, "synced_at" = EXCLUDED."synced_at"
```

The wide row is upserted so a record whose mirror row is missing gets one; an existing row keeps every column it isn't written. `rowsSkipped = successes.length − |updated_records|`. Column resolution, `droppedKeys` and the `::pgType` casts are the same helper `upsertSuccesses` uses (extracted, not copied). Duplicate `recordId`s can't occur (one per source row) and are asserted.

`upsertSuccesses` is unchanged.

### Page read and dispatch

- `runBatch` (`bulk-transform.service.ts:285–341`): `keyField` becomes optional, plus `dedupeByKey: boolean`. `DISTINCT ON` runs only when `dedupeByKey`. `__src_key` is the keyField's value, or `entity_record_id::text` when there's no key; `__cursor` is unchanged.
- `bulk-transform-tool.dispatcher.ts`: `keyField?: string`; `sourceKey = String(row[keyField ?? "entity_record_id"])`; each success and failure carries `recordId = String(row.entity_record_id)`.
- `fetchSourceBatch`: `keyField` optional (it already selects `entity_record_id`).

### Processor — `apps/api/src/queues/processors/bulk-transform.processor.ts`

- `FanOutRecord` gains `recordId: string`; the SQL loop fills it from `__cursor`, the tool loop from the dispatcher. The tool loop keys `sourceRowsByKey` by `recordId`.
- `dedupeByKey = keyField !== undefined && writes.every(w => w.targetConnectorEntityId !== sourceConnectorEntityId)`.
- `fanOutBatch` takes `sourceConnectorEntityId`; the source's bucket calls `updateInPlace` with `{recordId, value}`, every other target `upsertSuccesses` with `{sourceKey, value}`. A failed in-place write becomes `partialFailures` with `code: "BULK_TRANSFORM_TARGET_UPSERT_FAILED"` as today; `sourceKey` there is the key, or the record id when there's none.
- `recordsSkipped` sums `rowsSkipped`; skipped records count in `recordsProcessed` (they were read and handled) but not in `recordsSucceeded`.

### Messages and help

- `apps/api/src/utils/sql-projection.util.ts:43–46`: "If this is the upsert key, pass it via `keyField` … the key is written to source_id automatically" becomes "A projection needs an alias for every value. To match another entity's records, pass the column as `keyField` instead."
- `packages/core/src/content/troubleshooting.util.ts`: symptom "A transform added new records instead of filling a column on my records"; cause: before this fix, a transform onto its own entity inserted a record per row (each with only the new column filled); fix: run the transform again (it now fills the records) and delete the extra records, which have only that column set, or re-import or sync the entity, which removes them. Aliases: "duplicate records after transform", "transform created records".
- `release-notes/unreleased/1418-transform-onto-own-entity.md`: `kind: fix`, "Asking the assistant to fill a new column on an entity's own records now fills those records, instead of adding a new record for each one."

## Migration

None. No schema change; metadata and result changes are JSON fields.

## Seed

None.

## TDD test plan

Run from each package: `cd apps/api && npm run test:unit -- --testPathPattern <pattern>` / `npm run test:integration -- --testPathPattern <pattern>`; `cd packages/core && npm run test:unit -- --testPathPattern <pattern>`.

### api unit — `apps/api/src/__tests__/tools/transform-entity-records.tool.test.ts`

1. All writes to the source, no `keyField` → enqueues; metadata has no `keyField`.
2. All writes to the source, `keyField` given → `BULK_JOB_KEY_FIELD_NOT_ALLOWED`, nothing enqueued.
3. A write to another entity, no `keyField` → `BULK_JOB_KEY_FIELD_REQUIRED` naming that target.
4. Mixed writes with a valid `keyField` → enqueues.
5. A write to another entity with an unknown `keyField` → still `BULK_JOB_KEY_FIELD_INVALID`.

### api unit — `apps/api/src/__tests__/queues/processors/bulk-transform.processor.test.ts`, `bulk-transform-tool.dispatcher.test.ts`

6. `fanOutBatch` sends the source's bucket to `updateInPlace` with record ids, another target's to `upsertSuccesses` with keys.
7. `dedupeByKey` is false for a job with a source write, true for a cross-entity-only job with a key.
8. `recordsSkipped` sums the writer's skips; absent when 0.
9. The dispatcher's `sourceKey` falls back to `entity_record_id`; successes and failures carry `recordId`.

### api integration — new `apps/api/src/__tests__/__integration__/services/bulk-transform-self-target.integration.test.ts`

Fixture: an entity whose records have `source_id` `row-2` … (as a file import makes), with a `c_loan` column holding duplicates and a target column.

10. The issue's repro, end to end through the processor: each record gets its value; the record count is unchanged; no record has `source_id` equal to a `c_loan` value.
11. Provenance: `created_by`, `origin`, `source_portal_id`, `source_id`, `data`, `is_valid` unchanged; `updated_by` is the job's actor.
12. Unwritten wide columns keep their values.
13. Two records sharing a `c_loan` value both get their own value.
14. A record soft-deleted after the page read is skipped, counted in `recordsSkipped`, and not re-created.
15. `updateInPlace` never writes a record of another entity or org, given its id.
16. A mixed job fills the source records in place and upserts the other target by key (inserting a missing key, as today).
17. A tool-kind job onto its own entity fills in place.
18. A record with no wide row gets one, holding the written column.

### core unit — `packages/core/src/__tests__/models/` (bulk transform metadata), `content/help-findability.test.ts`

19. Metadata without `keyField` parses; with one parses.
20. The new troubleshooting entry is found for "transform created duplicate records".

Existing guards that must stay green: `builtin-toolpack-schema-parity.test.ts`, the prompt-prefix budget in `tools.service.test.ts`, `bulk-transform-multi-write.integration.test.ts`, `bulk-transform-provenance.integration.test.ts`, `bulk-transform-sql-gate.integration.test.ts`, `permission-copy` guards.

**Totals ≈ 20 cases** (9 unit, 9 integration, 2 core).

## Acceptance criteria

- [ ] The issue's repro (file-imported `loans`, "Add a column payment to loans with PMT(0.06/12, 360, noi)") fills `payment` on L1 and L2; `loans` still has two records.
- [ ] A transform onto its own entity never inserts a record and never changes a record's identity or provenance.
- [ ] Two source rows sharing a column value each get their own computed value.
- [ ] A key passed for a transform whose every write targets the source is refused before any job starts, naming the rule; a write to another entity without a key is refused the same way.
- [ ] Cross-entity transforms behave exactly as before.
- [ ] A record deleted mid-job is skipped and reported, not re-created.
- [ ] The tool's descriptions, its mirror and the help no longer say the key is written to `source_id` automatically.

## Risks & rollback

- **An agent still passes a key for a self-target transform.** It gets a 400 naming the rule and retries without one (fail closed, before any job or charge). The description says it up front.
- **A queued pre-fix job** with a key and a source write now writes in place, which is what it meant.
- **A large self-target transform** issues one `UPDATE … FROM VALUES` per page, the same row count as today's upsert; no new lock or connection.
- **Rollback:** revert the PR. No schema or data migration; jobs queued with no `keyField` would fail metadata parsing on the old code, so revert while no such job is pending (or cancel them).

## Files touched

- Edit: `apps/api/src/tools/transform-entity-records.tool.ts`, `apps/api/src/services/bulk-transform.service.ts`, `apps/api/src/queues/processors/bulk-transform.processor.ts`, `apps/api/src/queues/processors/bulk-transform-tool.dispatcher.ts`, `apps/api/src/utils/sql-projection.util.ts`, `apps/api/src/constants/api-codes.constants.ts`, `apps/api/src/__tests__/services/agent-prefix.budgets.ts` (if needed).
- Edit: `packages/core/src/models/job.model.ts`, `packages/core/src/registries/builtin-toolpacks.ts`, `packages/core/src/content/troubleshooting.util.ts`.
- Tests: the tool, processor and dispatcher unit tests; new `bulk-transform-self-target.integration.test.ts`; core model and help-findability tests.
- New: `release-notes/unreleased/1418-transform-onto-own-entity.md`.

## Next step

`docs/TRANSFORM_ONTO_OWN_ENTITY.plan.md` slices this into about four commits: (1) `updateInPlace` with its integration cases (11–15, 18); (2) the page read, dispatcher and processor carrying record ids and routing source writes (6–10, 13, 16, 17); (3) the key rule, codes, schema, metadata and mirror, descriptions and budget (1–5, 19); (4) the message, troubleshooting entry and release note (20).
