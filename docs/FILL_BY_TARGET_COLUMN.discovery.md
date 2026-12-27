# Fill another entity's records by a column value — Discovery

**Issue:** [EnterpriseBT/portal-ai#1441](https://github.com/EnterpriseBT/portal-ai/issues/1441)

**Why this exists.** `transform_entity_records` writes to another entity by matching the source's `keyField` against the target's `source_id`, and adds a record for every key no record holds. A target imported from a file keyed by row position has `source_id`s like `row-2`, so "fill loan_summary's label from loans by loan" matches nothing and adds a duplicate per key (#1422, found in #1418's adversarial walk). #1422 made the added records visible in the report and #1443 stopped blank keys adding one. Neither lets the user do what they asked: fill the target's existing records, matched on one of the target's own columns, without adding any.

This is the opt-in match mode that fills a target's records by one of its columns, counts the keys that matched nothing, and never inserts.

## The current shape

### The keyed writer (`apps/api/src/services/bulk-transform.service.ts`)

| Piece | Location | Note |
|---|---|---|
| `resolveWriteColumns` | `:261` | union of value keys → `cols`, `droppedKeys`, `pgTypeByColumn`, `normalizedKeyByColumn` |
| `valueLiteral` / cast | `:245`, `:862`, `:1055` | text literals, cast `ir."v_i"::<pgType>` |
| `dataPatchExpr` | `:312` | `jsonb_build_object` patch merged into `entity_records.data` (there is no `normalized_data`: `entity-records.table.ts:40`) |
| `upsertSuccesses` | `:763` | dedupes by key (last wins, PG 21000), one statement: `input_rows` → `INSERT INTO entity_records … ON CONFLICT (connector_entity_id, source_id) WHERE deleted IS NULL DO UPDATE` → wide upsert (`:876–911`); returns only `{ droppedKeys }` |
| `updateInPlace` | `:995` | the fill-only template: `UPDATE entity_records … FROM input_rows WHERE er.id = ir.rid AND org AND entity AND deleted IS NULL RETURNING …`, then the wide row (`:1068–1088`); never inserts, keeps identity and provenance; returns `rowsUpdated`, `rowsSkipped`, `skippedRecordIds`, `droppedKeys` |

Both write statements are server-built and not passed through the SQL gate (`assertTransformSql`, `:59`, guards only agent-influenced SELECTs). Identifiers go through `quoteIdent`, values through `valueLiteral`.

### Fan-out and reporting (#1422, #1443)

| Piece | Location | Note |
|---|---|---|
| `TargetMatch = "record" \| "key"` | `bulk-transform.processor.ts:919` | per-target match kind, collected in `FanOutResult.writes` (`:915`) |
| `fanOutBatch` | `:936` | per target: blank keys → `BULK_TRANSFORM_KEY_MISSING` (`:996`); the source → `updateInPlace` (`:1016`); others → `upsertSuccesses` (`:1032`); a throw → `BULK_TRANSFORM_TARGET_UPSERT_FAILED` (`:1061`) |
| three loops | `:178`, `:484`, `:646` | tool, SQL-paged and whole-source; each calls `fanOutBatch` and `writesAcc.toResult` |
| `WritesAccumulator.toResult` | `:1185`, `:1194` | builds `writesByTarget`; counts from `targetWriteCounts` (service `:931`: added = `created >= job.created`, filled = older and `updated >= job.created`) |
| `writesByTarget` schema | `packages/core/src/models/job.model.ts:576` | `targetConnectorEntityId`, `targetLabel`, `matchedBy: enum(["record","key"])`, `recordsFilled`, `recordsAdded` |
| report text | `portal.service.ts:129` (`targetWritesReport`), web `BulkJobProgressBlock.component.tsx:356–362` | `label: N filled, M added`, printed only when a write is key-matched |

"Unmatched" can't come from `targetWriteCounts`: it isn't a property of any record. It has to be accumulated from the keys sent minus the keys matched.

### Tool contract and pre-flight (`apps/api/src/tools/transform-entity-records.tool.ts`)

- `InputSchema` (`:129`): `keyField` (`:137`, described as matched against `source_id`), `writes[]` per expression (`WriteSchema`, `:66`), `sourceFilter`, `batchSize`, `acknowledgeCost`.
- Key rule (`:309–341`): `BULK_JOB_KEY_FIELD_REQUIRED` / `_NOT_ALLOWED`. `keyField` must be a source wide column (`:348–370`).
- Step 2b loads `targetColumnMaps` (column → pgType) per target (`:379`) and refuses a write column the target lacks (`:393`). A match-column check fits here with the map already loaded.
- Enqueue via `JobLockService.enqueueExclusive` (`:726–745`) with `BulkTransformMetadataSchema` (`job.model.ts:507`, `keyField` `:516`).
- Mirror: `builtin-toolpacks.ts:959` (description), `:2162` (capabilities), `:2366` (authorization). Prompt budget: `agent-prefix.budgets.ts:90` (`8_250`).

### Wide tables and indexes (`apps/api/src/services/wide-table-reconciler.service.ts`)

- Types (`:68`): string/enum/reference → `text`, number → `numeric`, boolean, date, datetime → `timestamptz`, arrays/json → `jsonb`/`text[]`, geometry.
- Table indexes (`:276–293`): `org_idx` and a partial unique on `source_id WHERE deleted IS NULL`. Per-column indexes (`applyAdds`, `:655–700`) are GiST for geometry and trigram GIN for text. **No `c_*` column has a btree**, and a trigram GIN can't serve an equality join, so matching on a column today is a sequential scan.
- A concurrent index build on a populated table exists as a pattern (`wide-table-search-index-sweep.processor.ts`).
- Per-job staging: schema `bulk_transform_staging` (service `:335`, migration `0171`), `stagingRelation` (`:338–346`), `computeStaging` (`:595–687`, unlogged table + PK on a dedicated connection with a timeout and the cancel watchdog), `dropStaging` (`:724`), and an hourly sweep (`bulk-transform-staging-sweep.processor.ts`).

### Locks and permissions

`JOB_LOCK_SCOPES.bulk_transform` locks every target and the source. `TOOL_AUTHORIZATION.transform_entity_records` (`builtin-toolpacks.ts:2366`) needs `write` on each `writes[].targetConnectorEntityId` and `read` on the source, enforced by `permission-gate.service.ts:229–237` and `lock-gate.service.ts:159`. A match column is part of a target the gate already checks, so it needs nothing new.

## The design space

### Decision 1 — where the mode lives in the tool input

A job can write several targets, and only some of them may need column matching.

- **A. One top-level `matchColumn`** applied to every other target. It's simple, but it fails as soon as two targets name the column differently.
- **B. A per-target list, `matchBy: [{ targetConnectorEntityId, column }]`.** A listed target is filled by that column; an unlisted one keeps the `source_id` upsert. One entry per target, refused when it names a target no write uses.
- **C. A `matchColumn` on each write.** Writes to one target would each repeat it and could disagree.

| | A | B | C |
|---|---|---|---|
| Mixed targets in one job | no | yes | yes |
| Can contradict itself | no | no (one entry per target) | yes |
| Fits the per-target fan-out | partly | exactly | needs a reduce |

**Lean: B.** The fan-out already decides per target how records are matched (`TargetMatch`); the input should say it the same way.

### Decision 2 — how a batch is written

- **A. A new `fillByColumn` writer**, `updateInPlace`'s shape with a different match: `input_rows` joined to the target's live rows on the match column, then `UPDATE entity_records … RETURNING`, then the wide rows. One statement per target per batch. It returns the keys it matched, so the rest are unmatched.
- **B. Resolve keys to record ids, then call `updateInPlace`.** Two round trips per batch, and `updateInPlace` throws on a record id repeated in a batch, which a key held by several records produces by design.

**Lean: A.** One statement per batch, no repeated-id problem, and the same never-inserts guarantee `updateInPlace` gives. It dedupes keys in the batch (last wins), like `upsertSuccesses`, since `UPDATE … FROM` with two input rows per target row picks one at random.

### Decision 3 — how matching stays fast on a large target

- **A. Join the live wide table every batch.** With no btree on `c_*`, each batch scans the whole target: batches × target size.
- **B. A lasting btree on the match column**, built `CONCURRENTLY` on first use. It speeds up later jobs too, but it adds DDL on a live tenant table mid-request, keeps storage forever for a column used once, and the build is slow on a large table while the job waits.
- **C. A per-job match table** in `bulk_transform_staging`: at job start, `CREATE UNLOGGED TABLE … AS SELECT entity_record_id, <col> AS k FROM er__<target> WHERE deleted IS NULL AND organization_id = …`, plus a btree on `k`. Each batch joins `input_rows` to it. The cost is one scan and one index build per target per job, nothing persists, and the existing sweep drops leftovers.

| | A | B | C |
|---|---|---|---|
| Cost per job | batches × target | one build, ever | one scan + build per job |
| Lasting storage / DDL on tenant tables | none | yes | none |
| Reuses existing machinery | — | sweep processor pattern | staging schema, sweep, cancel watchdog |

**Lean: C.** The snapshot stays valid because the job locks its targets (no other writer) and refuses a write to its own match column (Open question 2). It keeps the job's cost proportional to what it touches and leaves tenant tables alone.

### Decision 4 — how keys are compared

- **A. As text** (`k::text = key`). Uniform, but `1.0` ≠ `1` for a number column, and timestamps compare by their text form.
- **B. In the match column's type**, casting each key. Correct comparisons, but a key that can't cast fails the statement.
- **C. Text columns by text, number columns by number; other types refused at pre-flight.** A key that isn't a valid number for a number column is a per-record failure, not a statement error.

**Lean: C.** Text (`string`, `enum`, `reference`) and number cover the cases the issue names (an id, a loan number). Exact match, no trimming or case folding, as #1443 left keys. Booleans, dates, json, arrays and geometry are refused naming the column and its type; a later ticket can add one with a reason.

### Decision 5 — counting unmatched keys

- **A. An in-memory `Set` of unmatched keys** per target. Unbounded on a large source.
- **B. A per-job `unmatched` staging table**, `INSERT … ON CONFLICT DO NOTHING` per batch, counted once at the end. Bounded memory, deduped across batches, rebuilt by a retry (a retry re-runs every batch).

**Lean: B**, beside the match table. The result also carries up to 10 sample unmatched keys, so the agent can name some.

## Tradeoff comparison

|  | D1: per-target `matchBy` | D2: `fillByColumn` | D3: per-job match table | D4: text/number only | D5: staged unmatched |
|---|---|---|---|---|---|
| Spread to spec | Yes | Yes | Yes | Yes | Yes |
| New contract surface | tool input + metadata | service method | staging relations | pre-flight refusal | result fields |

## Recommendation

1. `transform_entity_records` gains an optional `matchBy: Array<{ targetConnectorEntityId, column }>`. A listed target is filled by that column; every other target keeps the `source_id` upsert, unchanged.
2. Pre-flight refuses, before any job starts and naming the column: a `matchBy` column the target lacks; a column whose type isn't text-like or number; a `matchBy` entry for the source entity or for a target no write uses; a duplicate entry for one target; and a write to a target's own match column. Each is a typed 400 in `ApiCode`.
3. `keyField` stays required whenever a write targets another entity; in `matchBy` it's the source value compared to the target's column.
4. A new `BulkTransformService.fillByColumn` fills by joining the batch to a per-job match table. It never inserts and never changes identity or provenance. A key held by several records fills every one; a key no record holds writes nothing.
5. At job start, for each `matchBy` target, the processor builds `bt_<job>_m<n>` (entity_record_id, key) with a btree on the key in `bulk_transform_staging`, and drops it in the job's `finally`. The hourly sweep covers leftovers.
6. A key that isn't a valid number for a number match column fails as `BULK_TRANSFORM_KEY_INVALID` for that record; a blank key keeps #1443's `BULK_TRANSFORM_KEY_MISSING`; neither is counted as unmatched.
7. `writesByTarget` gains `matchedBy: "column"`, `matchColumn` (its label), `keysUnmatched` and `sampleUnmatchedKeys` (≤ 10). `recordsFilled` comes from `targetWriteCounts` as today; `recordsAdded` is always 0.
8. The report reads `ledger: 2 filled, 1 key matched no record` in the portal text and the progress block.
9. The tool description and its `builtin-toolpacks.ts` mirror say when to use `matchBy` (a target whose `source_id` isn't the key, such as a row-position import) and that it never adds records. The prompt budget rises by what that costs, with the reason in the commit.

## Open questions

1. **Should the agent pick `matchBy` on its own when a target's `source_id`s look positional?** The tool description already tells it to check a few `source_id`s. Lean: guidance in the description only, no automatic switch: the default stays the upsert and the agent chooses per call.
2. **A write to the match column itself.** It would change which records later batches match, mid-job. Lean: refuse at pre-flight (Recommendation 2).
3. **`matchBy` on the source entity.** The source is already filled by record id, so column matching there means nothing. Lean: refuse.
4. **A key that matches a very large number of records** (a low-cardinality column such as a status). Filling all of them is what was asked, and the target is locked. Lean: no extra cap; the per-job lock and the entity's own size bound it, and the report's filled count shows it.
5. **Target records whose match column is blank.** Lean: never matched (blank keys never reach the join), and not reported, since they aren't keys the source sent.
6. **Should unmatched keys be retryable from the failures table?** They aren't failures, and a retry would match nothing again until the target changes. Lean: report only, not in `partialFailures`, so Retry ignores them.

## Enterprise-scale considerations

- **Concurrency & correctness.** The match table is a snapshot; it's correct because the job's lock keeps every other writer off its targets and pre-flight forbids writing the match column. A BullMQ retry rebuilds both staging tables from scratch. Lean: snapshot at job start under the existing lock.
- **Accuracy & auditability.** Filled counts come from the records (`targetWriteCounts`), unmatched from a deduped staging table, not an in-memory counter. Lean: both durable for the job's life and in `jobs.result` after.
- **Failure modes.** A failed match-table build fails the job before any write (nothing half-done), and is retryable. A per-target statement error stays isolated to that target, as today. Lean: fail closed before writing.
- **Scale & unbounded growth.** One scan and index build per target per job, then index lookups per batch; no lasting DDL or storage on tenant tables. The build runs on a dedicated connection with the compute timeout and cancel watchdog `computeStaging` uses. Lean: per-job staging.
- **Multi-tenancy.** The match table reads only the job's org (`organization_id` predicate) from one entity's table; staging relations are named by job id. Lean: no cross-tenant surface.
- **Contract stability.** `matchBy` is a list of objects, so a later normalization option (`caseInsensitive`, a date type) adds a field without re-plumbing. Lean: object entries, not a bare column name.
- **Data lifecycle.** Staging tables live for one job and the sweep reclaims orphans. Lean: no retention beyond the job.

## What this doesn't decide

- A lasting btree on frequently matched columns (Decision 3B): worth revisiting only if the same column is matched often enough that per-job builds show up in metrics.
- Matching on dates, booleans or composite keys: no caller yet; refused with a named error until one asks.
- Key normalization (trimming, case folding): exact match, as #1443 settled.
- Cleaning up duplicates earlier keyed writes added: out of scope in the issue; a record-delete task.
- Any UI: the agent tool is the only surface.

## Next step

`docs/FILL_BY_TARGET_COLUMN.spec.md` pins the `matchBy` input, the pre-flight refusals and codes, `fillByColumn`'s contract and the `writesByTarget` additions. `docs/FILL_BY_TARGET_COLUMN.plan.md` slices it test-first: (1) contract and pre-flight in the tool and mirror; (2) the match table and `fillByColumn` with integration tests; (3) fan-out wiring across the three loops; (4) unmatched counting and the report in API, portal text and web progress block; (5) description, budget, Help and release note.
