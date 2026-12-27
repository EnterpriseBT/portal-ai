# Fill another entity's records by a column value — Spec

**Issue:** [EnterpriseBT/portal-ai#1441](https://github.com/EnterpriseBT/portal-ai/issues/1441) · **Discovery:** `docs/FILL_BY_TARGET_COLUMN.discovery.md`

This spec pins the opt-in `matchBy` mode of `transform_entity_records`: its input, the pre-flight refusals, the per-job match table, the fill-only writer, and the per-target counts it reports. The default `source_id` upsert is unchanged.

## Key decisions (flag for review)

1. **Per-target `matchBy`** (D1): `matchBy: [{ targetConnectorEntityId, column }]`. A listed target is filled by its column; any other target keeps the upsert. One job can mix both.
2. **Fill-only writer** (D2): `BulkTransformService.fillByColumn` joins a batch to the target's records on the match column, updates every record a key matches, and never inserts or changes identity or provenance.
3. **Per-job match table** (D3): at job start, one unlogged table per `matchBy` target in `bulk_transform_staging`, `(entity_record_id, k)` with a btree on `k`, read from the target's live rows in the job's org. Dropped when the job ends; the hourly sweep reclaims leftovers. No DDL on tenant tables.
4. **Text and number only** (D4): a match column whose wide type is `text` or `numeric`. Exact comparison, no trimming or case folding. A key that isn't a number, for a number column, fails that record (`BULK_TRANSFORM_KEY_INVALID`).
5. **Unmatched keys staged** (D5): a per-job table of distinct unmatched keys per target, counted once at the end, with up to 10 sample keys on the result. Not failures, so Retry ignores them.
6. **Discovery's open questions, as decided:** no automatic switch to `matchBy` (description guidance only); a write to a target's own match column is refused; `matchBy` on the source entity is refused; no cap on records one key fills; target records with a blank match column are never matched; unmatched keys aren't in `partialFailures`.
7. **Snapshot correctness:** the match table is correct for the whole job because the job's lock keeps other writers off its targets and the job can't write the match column. A BullMQ retry rebuilds both tables.
8. **Fail closed before writing:** a match table that can't be built fails the job before any batch is written (retryable).

## Scope

### In scope

1. `matchBy` on the tool input, the job metadata and the mirror.
2. Pre-flight refusals, each a typed 400 in `ApiCode`.
3. Match and unmatched staging tables: build, read, drop, and the sweep's widened name pattern.
4. `BulkTransformService.fillByColumn`.
5. Processor wiring in all three loops (tool, SQL-paged, whole-source) through `fanOutBatch`.
6. `writesByTarget` additions and the report in the portal text and the web progress block.
7. Tool description, mirror and prompt budget; Help (troubleshooting) and a release note.

### Out of scope

- A lasting index on any wide column; match types other than text and number; key normalization; cleaning up records earlier upserts added; any UI for transforms.
- Changing the default `source_id` upsert or `keyField`'s meaning when `matchBy` is absent.

## Surface

### Tool input — `apps/api/src/tools/transform-entity-records.tool.ts`

`InputSchema` (`:129`) gains, after `keyField`:

```ts
matchBy: z
  .array(
    z.object({
      targetConnectorEntityId: z.string(),
      column: z.string(), // target wide-column, as in writes[].column
    })
  )
  .min(1)
  .optional()
  .describe("…") // text: see "Tool description" below
```

`keyField`'s description adds: with `matchBy`, its value is compared to that target's column instead of `source_id`.

### Pre-flight — same file, after step 2b (`targetColumnMaps`, `:379`)

Checks run in this order; the first failure returns the tool's typed error (same shape as `BULK_JOB_KEY_FIELD_INVALID`), and no job starts:

| Condition | `ApiCode` | Message names |
|---|---|---|
| an entry's target is the source entity | `BULK_JOB_MATCH_TARGET_INVALID` | "the source entity is filled by record id" |
| an entry's target has no write in `writes[]` | `BULK_JOB_MATCH_TARGET_INVALID` | the target id |
| two entries name the same target | `BULK_JOB_MATCH_TARGET_INVALID` | the target id |
| `column` isn't a wide column on its target | `BULK_JOB_MATCH_COLUMN_INVALID` | the column and target |
| the column's pgType isn't `text` or `numeric` | `BULK_JOB_MATCH_COLUMN_TYPE` | the column and its type |
| a write to that target writes `column` | `BULK_JOB_MATCH_COLUMN_WRITTEN` | the column |

`keyField` stays required whenever a write targets another entity (step 2a, unchanged), so `matchBy` always has a key.

### `ApiCode` — `apps/api/src/constants/api-codes.constants.ts`

New, beside `BULK_JOB_KEY_FIELD_*`: `BULK_JOB_MATCH_TARGET_INVALID`, `BULK_JOB_MATCH_COLUMN_INVALID`, `BULK_JOB_MATCH_COLUMN_TYPE`, `BULK_JOB_MATCH_COLUMN_WRITTEN` (400s), and the per-record `BULK_TRANSFORM_KEY_INVALID`. Each gets an `ApiCodeDefaultRecommendation`.

### Job metadata — `packages/core/src/models/job.model.ts`

`BulkTransformMetadataSchema` (`:507`) gains `matchBy` with the input's shape, optional. Each entry also carries `pgType: z.enum(["text", "numeric"])`, resolved at pre-flight, so the processor doesn't re-read the target's columns. The tool enqueues it with `enqueueExclusive` (`:726–745`).

### Staging — `apps/api/src/services/bulk-transform.service.ts`

```ts
/** `bt_<hex>_m<i>` and `bt_<hex>_u<i>`, i = the entry's index in matchBy. */
export function matchTableName(jobId: string, index: number): string;
export function unmatchedTableName(jobId: string, index: number): string;

static async buildMatchTables(opts: {
  jobId: string;
  organizationId: string;
  matchBy: Array<{ targetConnectorEntityId: string; column: string; pgType: "text" | "numeric" }>;
  timeoutMs?: number; // default BULK_TRANSFORM_COMPUTE_TIMEOUT_MS
  onBackendPid?: (pid: number) => void;
}): Promise<void>;
```

For entry `i`: `CREATE UNLOGGED TABLE <m_i> AS SELECT entity_record_id, <quoteIdent(column)> AS k FROM er__<target> WHERE organization_id = <org> AND deleted IS NULL AND <column> IS NOT NULL [AND btrim(<column>) <> '' for text]`, then `CREATE INDEX ON <m_i> (k)`, and `CREATE UNLOGGED TABLE <u_i> (k text PRIMARY KEY)`. It runs on a dedicated connection with the statement timeout, like `computeStaging` (`:595`). The column name has already been validated against the target's columns and is `quoteIdent`ed.

```ts
static async unmatchedSummary(jobId: string, index: number):
  Promise<{ count: number; sample: string[] }>; // sample: ORDER BY k LIMIT 10
static async dropMatchTables(jobId: string): Promise<void>; // every bt_<hex>_m*/_u*
```

### Writer — `BulkTransformService.fillByColumn`

```ts
export interface FillByColumnOptions {
  targetConnectorEntityId: string;
  organizationId: string;
  jobId: string;
  matchIndex: number;
  pgType: "text" | "numeric";
  successes: Array<{ sourceKey: string; value: Record<string, unknown> }>;
  userId: string; // stamped as updated_by
}
export interface FillByColumnResult {
  recordsUpdated: number;
  keysMatched: number;
  keysUnmatched: number; // in this batch, before cross-batch dedupe
  droppedKeys: string[];
}
```

- Dedupes `successes` by `sourceKey`, last wins.
- One statement: `input_rows(k, v_0..)` → `matched AS (SELECT m.entity_record_id, ir.* FROM <m_i> m JOIN input_rows ir ON m.k = ir.k[::numeric])` → `UPDATE entity_records er SET data = data || <patch>, synced_at, updated, updated_by FROM matched WHERE er.id = matched.entity_record_id AND er.organization_id = <org> AND er.connector_entity_id = <target> AND er.deleted IS NULL RETURNING …` → `UPDATE er__<target>` the written columns for those ids, cast per `pgTypeByColumn`.
- Then `INSERT INTO <u_i> (k) SELECT k FROM input_rows WHERE k NOT IN matched ON CONFLICT DO NOTHING`.
- Never inserts into `entity_records` or the wide table. Reuses `resolveWriteColumns` and `dataPatchExpr`.

### Processor — `apps/api/src/queues/processors/bulk-transform.processor.ts`

- `TargetMatch` (`:919`) becomes `"record" | "key" | "column"`.
- Each loop, before its first batch: when `metadata.matchBy` is set, `buildMatchTables`. A throw fails the job before any write. Each loop's `finally` calls `dropMatchTables`.
- `fanOutBatch` (`:936`) takes the `matchBy` plan. For a planned target: blank keys still fail as `BULK_TRANSFORM_KEY_MISSING` (#1443); for `numeric`, a key that isn't a decimal number fails as `BULK_TRANSFORM_KEY_INVALID` (record and target named in the message); the rest go to `fillByColumn`, and the target is recorded as `"column"`. A throw stays `BULK_TRANSFORM_TARGET_UPSERT_FAILED` for that target only.
- A record that wrote nothing on a planned target because its key matched nothing isn't counted unwritten or failed: the key is reported as unmatched instead.
- `WritesAccumulator.toResult` (`:1194`) adds, for a `"column"` target, `matchColumn`, `keysUnmatched` and `sampleUnmatchedKeys` from `unmatchedSummary`. If the summary can't be read it's left out, like the counts.

### Result — `writesByTarget` (`job.model.ts:576`)

```ts
matchedBy: z.enum(["record", "key", "column"]),
/** #1441: "column" only — the target column records were matched on. */
matchColumn: z.string().optional(),
keysUnmatched: z.number().int().nonnegative().optional(),
sampleUnmatchedKeys: z.array(z.string()).max(10).optional(),
```

`recordsFilled` is still `targetWriteCounts`; `recordsAdded` is 0 for a `"column"` target.

### Report

- `targetWritesReport` (`portal.service.ts:129`) prints when any write is `"key"` or `"column"`. A `"column"` target reads `` `"ledger"`: 2 filled, 1 key matched no record `` (`keys` when not 1), plus, when any keys were unmatched, "Unmatched keys include: L9, L10." from the sample.
- `BulkJobProgressBlock.component.tsx` (`:356–362`) renders the same line per `"column"` target.

### Sweep — `apps/api/src/queues/processors/bulk-transform-staging-sweep.processor.ts`

`STAGING_TABLE` (`:23`) widens to `^bt_([0-9a-f]{32})(?:_[mu]\d+)?$`, so match and unmatched tables of a terminal job are dropped like its staging table.

### Tool description and mirror

The description (`transform-entity-records.tool.ts:189`) and `builtin-toolpacks.ts:959`/`:971` add one sentence: to fill another entity's existing records by one of its own columns (a target whose `source_id` isn't your key, such as a row-position import), pass `matchBy` with that column; it never adds a record, fills every record a key matches, and reports keys that matched none. `matchBy`'s field description is mirrored. `agent-prefix.budgets.ts:90` rises by the measured growth, with the reason in the commit.

### Help and release note

- `troubleshooting.util.ts`, the #1422 entry ("A transform to another entity added records…"): its fix gains "or ask the assistant to fill the records by that column, which never adds records" before the re-import advice.
- `release-notes/unreleased/1441-fill-by-target-column.md`, `kind: feature`.

## Migration

None. The staging schema exists (migration `0171`); the new tables live there and are created per job.

## Seed

None.

## TDD test plan

Run from each package with `npm run test:unit -- --testPathPattern <file>` / `npm run test:integration -- --testPathPattern <file>`.

### Tool pre-flight — `apps/api/src/__tests__/tools/transform-entity-records.tool.test.ts`
Each refusal row (6), a valid `matchBy` enqueues metadata with `pgType`, a mixed job (one `matchBy` target, one upsert target) passes. ≈ 8.

### Core model — `packages/core/src/__tests__/models/job.model.test.ts`
Metadata with/without `matchBy`; `writesByTarget` accepts `"column"` with the new fields and rejects 11 samples. ≈ 3.

### Writer and staging — new `apps/api/src/__tests__/__integration__/services/bulk-transform-fill-by-column.integration.test.ts`
On a target imported as `row-2`/`row-3`/`row-4` with `loan` L1/L2/L1: a key held by two records fills both; an unmatched key writes nothing and lands in the unmatched table once across two batches; no record is inserted and `source_id`, `created_by`, `origin` are unchanged; deleted records and other orgs' rows aren't in the match table; blank target values aren't matched; numeric matching (`1` matches `1.0`); `entity_records.data` and the wide row both carry the value; `unmatchedSummary` sample is sorted and capped at 10; `dropMatchTables` removes both tables. ≈ 11.

### Processor — `apps/api/src/__tests__/queues/processors/bulk-transform.processor.test.ts`
A planned target goes to `fillByColumn` (not `upsertSuccesses`) on each of the three paths; match tables built before the first batch and dropped on success, failure and cancel; a build failure fails the job with no write; `BULK_TRANSFORM_KEY_INVALID` for a non-numeric key on a number column; unmatched keys aren't failures or unwritten; `writesByTarget` carries `matchedBy "column"`, `keysUnmatched`, sample; a summary read failure leaves those out. ≈ 10.

### Sweep — `apps/api/src/__tests__/__integration__/queues/bulk-transform-staging-sweep.integration.test.ts`
A terminal job's `_m0`/`_u0` tables are dropped; a running job's are kept. ≈ 2.

### Report — `apps/api/src/__tests__/services/portal.service.notify-job-terminal.test.ts`, `apps/web/src/__tests__/BulkJobProgressBlock.test.tsx`
"N filled, 1 key matched no record" / "keys" plural / sample sentence; web line per column target; no line change for key or record targets. ≈ 5.

### Agent prefix and mirror — `apps/api/src/__tests__/services/tools.service.test.ts`, `builtin-toolpack-schema-parity.test.ts`
Budget holds; mirror fields match. (existing)

**Totals ≈ 39 cases.**

## Acceptance criteria

- [ ] Matching by `loan` on a `loan_summary` imported from a file (source ids `row-2`, `row-3`) fills L1 and L2, adds no record, and reports "1 key matched no record" for L3.
- [ ] Two target records holding the same key are both filled, and the report counts both.
- [ ] A match column that doesn't exist on the target is refused before the job starts, naming the column; so are an unsupported type, the source entity, and writing the match column.
- [ ] Deleted records and other organizations' records are never matched.
- [ ] The job's locks and permission checks are unchanged: write on every target, read on the source, every target and the source locked while it runs.
- [ ] Without `matchBy`, a keyed write behaves exactly as after #1443.
- [ ] A job over a large target scans it once per job; no index is added to any tenant table.
- [ ] No match or unmatched table outlives its job by more than one sweep.

## Risks & rollback

- **Match table build on a very large target** adds one scan and one index build to job start. Bounded by the compute timeout; a timeout fails the job before writing (fail closed: nothing half-written). Detected as a failed job with the timeout code.
- **Snapshot drift** if a future change lets something write a locked target mid-job. Guarded by the lock model, which the processor tests and the lock guard cover.
- **Staging leaks** if a worker dies before `finally`: the widened sweep reclaims them hourly.
- **Rollback:** revert the PR. No schema change; metadata without `matchBy` is unaffected, and an in-flight `matchBy` job at deploy fails its next attempt with an unknown-field parse, which is retryable after redeploy.

## Files touched

- Edit: `apps/api/src/tools/transform-entity-records.tool.ts`, `apps/api/src/constants/api-codes.constants.ts`, `packages/core/src/models/job.model.ts`, `packages/core/src/registries/builtin-toolpacks.ts`
- Edit: `apps/api/src/services/bulk-transform.service.ts` (`matchTableName`, `unmatchedTableName`, `buildMatchTables`, `unmatchedSummary`, `dropMatchTables`, `fillByColumn`)
- Edit: `apps/api/src/queues/processors/bulk-transform.processor.ts`, `apps/api/src/queues/processors/bulk-transform-staging-sweep.processor.ts`
- Edit: `apps/api/src/services/portal.service.ts`, `apps/web/src/components/BulkJobProgressBlock.component.tsx`
- Edit: `apps/api/src/__tests__/services/agent-prefix.budgets.ts`, `packages/core/src/content/troubleshooting.util.ts`
- New: `apps/api/src/__tests__/__integration__/services/bulk-transform-fill-by-column.integration.test.ts`, `release-notes/unreleased/1441-fill-by-target-column.md`
- Tests edited as listed above.

## Next step

`docs/FILL_BY_TARGET_COLUMN.plan.md` slices this test-first into about five commits on this branch: (1) contract, metadata, codes and pre-flight; (2) staging tables, `fillByColumn` and the sweep, with the integration suite; (3) processor wiring across the three loops; (4) `writesByTarget` additions and the report in API and web; (5) tool description, mirror, budget, Help and release note.
