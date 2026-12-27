# Keyed transform blank key — Condensed design (#1443)

**Issue:** [EnterpriseBT/portal-ai#1443](https://github.com/EnterpriseBT/portal-ai/issues/1443) · Bug · **small / condensed** (discovery + spec + plan + smoke in one doc).

**Why.** A transform that writes to another entity matches its records by the source's `keyField`. A source row whose key is empty takes `''` as its key (or `'null'` when the key is NULL on the SQL path), and `upsertSuccesses` adds a target record with that `source_id`. Every blank-key row then folds into the same junk record, last one winning, and the report counts it as "1 added". The fix: a blank key (NULL, empty, or whitespace only) on a key-matched write becomes a per-record failure, `BULK_TRANSFORM_KEY_MISSING`, and nothing is written. Packages: `api`, plus a `core` troubleshooting entry.

## Current shape

| Piece | Location | Note |
|---|---|---|
| SQL path key | `bulk-transform.processor.ts:541` (`runBatch` rows) | `String(row["__src_key"])`: NULL becomes `"null"` |
| Staged (whole-source) path key | `bulk-transform.processor.ts:738` (`readStagedPage` rows) | same `String(...)` |
| Tool path key | `bulk-transform-tool.dispatcher.ts:117` | `String(row[keyField] ?? "")`: NULL becomes `""` |
| Key projection | `bulk-transform.service.ts:530`, `:594` | `${keyExpr}::text AS "__src_key"`; NULL stays NULL |
| Per-key dedupe | `bulk-transform.service.ts:525–527` (`DISTINCT ON (keyExpr)`), `:605–606` (`DISTINCT ON ("__src_key")`) | on only when every write targets another entity (`dedupesByKey`, `processor.ts:391`). NULLs count as equal, so all NULL-key rows collapse into one |
| Shared write seam | `fanOutBatch`, `processor.ts:847` | groups by target. The source target is filled by record id (`updateInPlace`), any other by key (`upsertSuccesses`) |
| Per-target failure shape | `processor.ts:973–985` | `{ sourceKey, targetConnectorEntityId, column, error: { code, message } }`; `unwrittenIds` counts by record id (#1425) |
| Keyed upsert | `bulk-transform.service.ts:737` `upsertSuccesses` | dedupes by `sourceKey`, then writes it as `source_id` |
| Tool contract | `transform-entity-records.tool.ts:141`, `:190` | `keyField` description; the "adds a record for each key no record holds" rule |
| Help | `packages/core/src/content/troubleshooting.util.ts:991` (#1422 entry) | neighbour for the new entry |

## Decision — where the blank-key check lives

- **A. Each of the three key-derivation sites** (two processor maps, the dispatcher) rejects a blank key. That's three copies, and it would also fail a row whose only write is an in-place fill of its own record, which needs no key.
- **B. `fanOutBatch`'s key-matched branch** checks the key before `upsertSuccesses`. That is one seam shared by all three paths, and in-place writes are left alone.

**Decision: B.** The key stays a string. The SQL and staged maps read `__src_key` through `sourceKeyText`, which gives `""` for NULL, never `"null"`. The dispatcher already gives `""` for a missing value, so it's unchanged. In `fanOutBatch`, for a target that isn't the source, records whose key trims to `""` are split out. Each one gets a failure `{ sourceKey, targetConnectorEntityId, column, error: { code: "BULK_TRANSFORM_KEY_MISSING", message, recommendation } }` and its `recordId` goes into `unwrittenIds`. The rest go to `upsertSuccesses` as today, and a target whose whole batch is blank gets no upsert call. A record that also writes its own entity in place still gets that fill, and it counts as unwritten because it missed a target (the #1425 rule). The code is in `ApiCode` with a default recommendation.

The message names the record and the target, not the key column, because `keyField` is a wide-column name (`c_ref`) and not a word the user knows: *"Record <id> has no value in the column the transform matches by, so it matches no record in <target label>. Nothing was written to <target label> for it, and no record was added."* The terminal hook passes only `sourceKey` and `error` to the portal's failures table, for every per-target failure (that predates this ticket), so the message has to carry the record and the target itself. `missingKeyFailures` builds the failures for both call sites.

**The tool path checks before the tool runs.** When every write targets another entity (`dedupesByKey`), blank-key rows fail before `dispatchBatch`, so a metered or external tool is never called for a result that would be thrown away. They count as processed and unwritten. When a write also fills the source entity in place, the row is still dispatched, because the in-place fill needs the tool's result, and the other target fails in the fan-out.

**Retry leaves blank keys out.** The failures table's Retry button builds a `sourceFilter` over the failed keys. A blank key can't scope it and isn't retried until it has a value, so `BulkFailuresTableBlock` drops blank keys from the retry, and hides Retry when every failure is blank. A blank-key row's details toggle is named "Details for failure N (no key)", so the toggles don't share one name.

**The dedupe must not merge blank keys.** Both `DISTINCT ON` clauses group by `dedupeGroupSql`: `<blank>, CASE WHEN <blank> THEN <record id> ELSE <key> END`, where `<blank>` is `COALESCE(key, '') !~ '[^<class>]'` and the class is POSIX `[:space:]` plus the Unicode space separators and the BOM. That is at least JS's `\s`, which `isBlankKey` tests, so the two can't disagree in the direction that merges blank keys. A key SQL keeps apart that JS doesn't call blank just reaches `upsertSuccesses`, which already merges a repeated key, last one winning. Every blank-key row is its own group, and a real key is still matched exactly, so `"abc"` and `" abc"` stay two records, as the upsert writes them. The leading flag means a record id can never group with a real key. Without this, five NULL-key rows would reach the fan-out as one, and the report would show 1 failure, not 5.

**Whitespace-only counts as blank** (any whitespace, tabs and no-break spaces included). A key of `"  "` would add a target record that no user can tell apart from an empty one. No legitimate `source_id` is whitespace only.

## Plan — one slice

**Files**
- Edit: `apps/api/src/queues/processors/bulk-transform.processor.ts`: `sourceKeyText`, `isBlankKey`, `missingKeyFailures`; the SQL and staged maps read keys through `sourceKeyText`; `fanOutBatch` splits out blank keys on key-matched targets; the tool path fails them before dispatch when every write targets another entity.
- Edit: `apps/web/src/components/BulkFailuresTableBlock.component.tsx`: Retry leaves blank keys out (hidden when none are left); a blank-key row's toggle has its own name.
- Edit: `apps/api/src/constants/api-codes.constants.ts`: `BULK_TRANSFORM_KEY_MISSING` + its default recommendation.
- Edit: `apps/api/src/services/bulk-transform.service.ts`: `BLANK_KEY_CLASS` + `dedupeGroupSql`, used by `runBatch` and `computeStaging`.
- Edit: `apps/api/src/tools/transform-entity-records.tool.ts` `keyField` description + the retry sentence (a `BULK_TRANSFORM_KEY_MISSING` failure can't be retried until its record has a key); same wording in the mirror, `packages/core/src/registries/builtin-toolpacks.ts`.
- New: `packages/core/src/content/troubleshooting.util.ts` entry after #1422's: "A transform to another entity reported records with no key as failed", with the delete path for the record an earlier run added (its id blank or the word null).
- New: `release-notes/unreleased/1443-keyed-transform-blank-key.md`, `kind: fix`.

**Tests**
- `apps/api/src/__tests__/queues/processors/bulk-transform.processor.test.ts` ("a source record with no key (#1443)"): NULL, `""` and `"  "` keys on a key-matched target make three failures and never reach `upsertSuccesses`; an all-blank batch calls no upsert; a mixed job still fills the blank-key records in place and fails only the other target; the same on the whole-source path; on the tool path a blank key (NULL, or a no-break space and a tab) fails without a tool call, and the message names the record and the target; a tool job that also fills the source still dispatches the blank-key row. Three older fixtures that had no `__src_key` now carry one, as real rows do.
- `apps/api/src/__tests__/__integration__/services/bulk-transform-whole-source.integration.test.ts`: with dedupe on, `computeStaging` and `runBatch` both keep two NULL keys, a tab-and-spaces key and a no-break-space key as four rows (never keyed `"null"`), and still collapse a repeated real key.
- `apps/web/src/__tests__/BulkFailuresTableBlock.test.tsx`: Retry sends only real keys and is hidden when every key is blank; blank-key toggles have distinct names.
- `npm run test:unit` / `test:integration` (`--testPathPattern`), `type-check`, `lint` in api + core; `npm run lint:release-notes`.

## Smoke (manual, against your dev stack)

1. In the e2e org, take a target entity `ledger` and a source `adv_keys` with a `ref` column. Post three records to `adv_keys`: `ref: ""`, one with no `ref`, and `ref: "  "`. Add two whose `ref` matches a `ledger` `source_id`.
2. In a portal: "Use transform_entity_records to write each adv_keys record's amount into ledger's probe column, matching ledger records by adv_keys.ref." The report shows 2 filled, 0 added, and 3 failed. The failures table has three rows, each naming its record and `ledger`, and Retry is hidden (every failure is a blank key).
3. The `ledger` records list has no record with a blank id, and none was created by the job.
4. Run it again: still 2 filled, 0 added, 3 failed. Nothing folds into a keyless record.
5. Write the same source to its own entity (no `keyField`): every record, blank `ref` included, gets filled, with no failures.
6. Help → Troubleshooting, search "transform no key": the new entry comes up.

## Out of scope

- Removing keyless records earlier runs added. There's no prod data at risk (memory, 2026-12-21), and the troubleshooting entry gives the delete path.
- Refusing the job up front when the source has blank keys. A per-record failure keeps the good records flowing, matching how other per-record failures behave.
- Key normalization beyond blank-ness (trimming real keys, case folding). A key is matched as text, exactly as #1422 documents.
