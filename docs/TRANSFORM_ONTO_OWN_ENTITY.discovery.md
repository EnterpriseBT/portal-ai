# A transform onto its own entity fills its records — Discovery

**Issue:** [EnterpriseBT/portal-ai#1418](https://github.com/EnterpriseBT/portal-ai/issues/1418) (Bug)

**Why this exists.** The most common transform fills a derived column on an entity's own records: "add a payment column to loans with PMT(…)". `transform_entity_records` can't do that today. Its writer addresses a target record only by `source_id = <keyField value>`, and an entity's own records rarely carry their `source_id` in a column: a file import's are `row-N`, an agent-created record's a uuid. So the job matches nothing, inserts one new record per source row holding only the computed column, and reports success. The entity now has duplicates, the real records have no value, and the next sync or re-import soft-deletes the inserted rows without a word.

The tool's own text points the agent at the bug: the SQL expression's description says "Leave out `keyField`: it is written to the target's `source_id` automatically", while `keyField` is required. #1417's running balance on a ledger is the same case, so this lands first. This is the **in-place write** that fills a source entity's own records by identity, not by a key.

## The current shape

### The tool's key contract

| Piece | Location | Note |
|---|---|---|
| `keyField` | `apps/api/src/tools/transform-entity-records.tool.ts:132–137` | Required; "Source wide-column used as the upsert key on the target's `source_id`" |
| SQL `expression.value` | `:86–90` | "Leave out `keyField`: it is written to the target's `source_id` automatically" (also `apps/api/src/utils/sql-projection.util.ts:43–46`) |
| Key pre-flight | `:289–312` | `keyField` must be a source wide column; `source_id` is metadata (`apps/api/src/services/wide-table-statement.cache.ts:61, 84–94`), so `keyField: "source_id"` is refused (`400 BULK_JOB_KEY_FIELD_INVALID`) |
| Per-write checks | `:323–480` | target column, constant cast, `source_column`, aliases; nothing checks that keys address target records |
| Mirror | `packages/core/src/registries/builtin-toolpacks.ts:959–993` | `keyField` required at :991; held by `apps/api/src/__tests__/tools/builtin-toolpack-schema-parity.test.ts:181–210` |

### The writer

| Piece | Location | Note |
|---|---|---|
| Page read | `apps/api/src/services/bulk-transform.service.ts:285–341` | `runBatch` projects `__src_key` (the keyField), `__source_row`, `__cursor` (= the source record's `entity_record_id`); `DISTINCT ON (keyField)` keeps one row per key |
| Fan-out | `apps/api/src/queues/processors/bulk-transform.processor.ts:421–438, 506–616` | `sourceKey = __src_key`; `__cursor` stripped; one `upsertSuccesses` per target |
| Tool kind | `:147+, 248–251`; `bulk-transform-tool.dispatcher.ts:97` | source rows keyed by `row[keyField]` |
| Upsert | `bulk-transform.service.ts:372–572` | JS dedupe by key (:392–411); `entity_records` insert with `source_id = key`, `origin 'portal'`, `data '{}'`, `ON CONFLICT (connector_entity_id, source_id) WHERE deleted IS NULL` → `synced_at`, `updated`, `updated_by` (:558–561); wide row `ON CONFLICT (entity_record_id)` sets only the written columns (:529–532) |

No path reads or writes a target record by `entity_record_id`, though `runBatch` already selects it.

### What `source_id` is

File upload `row-N` / `col-N` / cell or column values (`packages/spreadsheet-parsing/src/replay/identity.ts:40–56`); REST `record[idField]` or `api:<jobId>:<i>` (`apps/api/src/adapters/rest-api/rest-api.adapter.ts:187–197`); agent-created a uuid unless given (`apps/api/src/tools/entity-record-create.tool.ts:33–36, 150`). Sync and re-import upsert by `source_id` (`entity-records.repository.ts:177–212`) and reap anything older than the run's watermark (`softDeleteBeforeWatermark`, `:449–505`; callers in the Sheets, Excel and REST adapters and `layout-plan-draft.service.ts:333, 592, 616`). An in-place write's `synced_at` bump is harmless: the next sync re-stamps every record it sees.

### Tests

Cross-entity writes: `__integration__/queues/bulk-transform-multi-write.integration.test.ts:339, 369, 428`; insert provenance: `__integration__/services/bulk-transform-provenance.integration.test.ts:145–180`. The only self-target test (`__integration__/services/bulk-transform-sql-gate.integration.test.ts:285`) pages with a hand-written `UPDATE` and never calls `upsertSuccesses`. **No test writes a self-target transform.**

## The design space

### Decision 1 — How a write to the source entity addresses its records

**A. By identity.** A write whose target is the source entity updates the record the value was computed from, by `entity_record_id`. No key is involved. **B. Let `keyField` name `source_id`.** Allow the metadata column as a key, so `keyField: "source_id"` matches the entity's own records. **C. Refuse only.** Keep the key semantics and refuse a self-target job whose keys match none of the target's records.

| | A. Identity | B. `source_id` key | C. Refuse |
|---|---|---|---|
| Fills the records the user meant | Always | Only if the agent picks `source_id` | Never (it refuses) |
| Can still duplicate | No | Yes, if the agent picks a column | No |
| Duplicate keys in the source (two rows `L1`) | Each record gets its own value | Last wins, one record skipped | n/a |
| Agent has to reason about keys | No | Yes | Yes |
| Works for #1417's two-phase writer | Yes (stage `entity_record_id`) | Yes | — |

**Lean: A.** "Fill a column on these records" has one meaning, so it shouldn't depend on the agent choosing a key; B keeps the trap and C only reports it.

### Decision 2 — The key contract

**A. `keyField` becomes conditional:** required when any write targets another entity, refused when every write targets the source (it would mean nothing). In a mixed job, source writes go by identity and other writes by key. **B. `keyField` optional, ignored for source writes.** **C. Keep it required and ignore it for source writes.**

| | A. Conditional | B. Optional, ignored | C. Required, ignored |
|---|---|---|---|
| Fails loudly on a meaningless key | Yes | No | No |
| Agent's call for the common case | no key | no key | must invent a key |
| Mixed fan-out | Works | Works | Works |

**Lean: A.** A key the job would silently ignore is the kind of quiet mismatch that caused this bug; a 400 naming the rule teaches the agent once. The descriptions and the mirror say the rule, and the "Leave out `keyField`" sentence goes.

### Decision 3 — Deduplication for in-place writes

Today `runBatch` keeps one row per key (`DISTINCT ON`) and `upsertSuccesses` dedupes again by key, which existed to stop a key repeating in one upsert. **A. Skip dedupe for source writes** (each record writes itself; identity is unique). **B. Dedupe by `entity_record_id`** (a no-op). **Lean: A,** with dedupe by key kept for writes to other entities. In a mixed job the page is read once without `DISTINCT ON`, and the key writes dedupe in JS as they already do.

### Decision 4 — Cross-entity writes that match nothing

Inserting into another entity when no record has the key is how a transform copies rows into a new or empty entity, and the cross-entity tests rely on it. **Lean: unchanged.** The bug is the self-target case; the cross-entity insert is the feature.

## Tradeoff comparison

|  | Identity writes | Conditional `keyField` | No dedupe for source writes | Cross-entity unchanged |
|---|---|---|---|---|
| Spread to spec | Yes | Yes | Yes | Yes (stated) |
| Tool schema / mirror change | — | Yes | — | — |
| Data migration | — | — | — | — |

## Recommendation

1. A write whose `targetConnectorEntityId` is the job's source entity updates the source record its row came from, by `entity_record_id`. It never inserts a record and never changes `source_id`, `origin`, `created_by`, `source_portal_id` or `data`; it sets `updated`, `updated_by` and `synced_at` and the written wide columns only.
2. `keyField` is required when any write targets another entity and refused (`400 BULK_JOB_KEY_FIELD_NOT_ALLOWED`, naming the rule) when every write targets the source. Writes to other entities keep today's key semantics, including inserting when no record matches.
3. The page read carries `entity_record_id` to the writer for both the SQL and tool kinds; `DISTINCT ON (keyField)` runs only when there's a key, and source writes are never deduped.
4. A source record deleted between the page read and the write is skipped and counted, never re-created (the update matches `deleted IS NULL`).
5. The tool description, the SQL `expression.value` text, `sql-projection.util.ts`'s message and the `builtin-toolpacks.ts` mirror describe the two cases; the prompt budget is re-measured.
6. A troubleshooting entry covers "a transform created new records instead of filling mine", for anyone with duplicates from before the fix.

## Open questions

1. **Existing duplicates.** Records already inserted by self-target transforms (only `origin 'portal'`, every other column NULL). Lean: no cleanup migration. There is no critical production data, a sync or re-import reaps them, and the troubleshooting entry tells a user to delete them.
2. **Validation after an in-place write.** The writer never revalidates a record (`is_valid` is untouched on conflict), so a written value that breaks a column's rule leaves the record marked valid. Lean: out of scope, as it is for every transform write today; note it on the ticket rather than widen this fix.
3. **A self-target tool-kind job.** The tool path keys source rows by `row[keyField]` for dispatch. Lean: key them by `entity_record_id` when there's no `keyField`, so both kinds follow one rule.

## Enterprise-scale considerations

- **Concurrency & correctness.** Lean: unchanged locks (source and targets). An update by `entity_record_id` is idempotent, so a retry or stall re-delivery rewrites the same values; the keyset cursor already keeps later pages from re-reading a row.
- **Accuracy & auditability.** Lean: in-place writes keep the record's provenance (`created_by`, `origin`, `source_portal_id`) and stamp `updated_by` with the job's actor; the job result reports records updated, skipped and inserted separately.
- **Failure modes.** Lean: fail closed on a meaningless key (400 before enqueue); a write that matches no live record is skipped, not inserted.
- **Scale & unbounded growth.** N/A because the write count is the same as today's and bounded by `MAX_BULK_RECORDS`; the fix removes the unbounded case (duplicates per run).
- **Multi-tenancy.** Lean: the update is scoped by `organization_id` and `connector_entity_id` as well as `entity_record_id`, so an id from another entity or org can't be addressed.
- **Contract stability.** Lean: `keyField` becomes conditional rather than required; existing cross-entity calls keep working unchanged, and the self-target calls that used to duplicate now fill.
- **Data lifecycle.** N/A because nothing new is stored; duplicates from before the fix age out through sync reaping (open question 1).

## What this doesn't decide

- **Revalidating records after a transform write** (open question 2): applies to every transform write, its own ticket if wanted.
- **Keeping `entity_records.data` in step with written wide columns:** the writer never has; not this bug.
- **#1417's compute phase:** it stages `entity_record_id` next to the key and reuses this rule.

## Next step

`docs/TRANSFORM_ONTO_OWN_ENTITY.spec.md` pins the conditional key rule and its error code, the in-place update statement, the page-read and dispatch changes, and the result counts. The plan should slice it as: (1) the in-place writer in `BulkTransformService` with integration tests over a file-import-style entity; (2) the processor and tool-kind paths carrying `entity_record_id`, and dedupe only with a key; (3) the tool's key rule, descriptions, mirror and budget; (4) the troubleshooting entry and release note.
