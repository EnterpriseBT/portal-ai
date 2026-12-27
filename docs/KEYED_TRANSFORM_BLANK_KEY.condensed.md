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

The message doesn't name the key column, since `keyField` is a wide-column name (`c_ref`) and not a word the user knows: *"This record has no value in the column the transform matches by, so it matches no record in the other entity. Nothing was written for it, and no record was added."* The failure carries the target and the column, which the failures table shows.

**The dedupe must not merge blank keys.** Both `DISTINCT ON` clauses group by `dedupeGroupSql`: `(COALESCE(btrim(key), '') = ''), CASE WHEN <blank> THEN <record id> ELSE <key> END`. Every blank-key row is its own group, and a real key is still matched exactly, so `"abc"` and `" abc"` stay two records, as the upsert writes them. The leading flag means a record id can never group with a real key. Without this, five NULL-key rows would reach the fan-out as one, and the report would show 1 failure, not 5.

**Whitespace-only counts as blank.** A key of `"  "` would add a target record that no user can tell apart from an empty one. No legitimate `source_id` is whitespace only.

## Plan — one slice

**Files**
- Edit: `apps/api/src/queues/processors/bulk-transform.processor.ts`: `sourceKeyText` + `isBlankKey`; the SQL and staged maps read keys through `sourceKeyText`; `fanOutBatch` splits out blank keys on key-matched targets, pushes `BULK_TRANSFORM_KEY_MISSING` failures and adds them to `unwrittenIds`.
- Edit: `apps/api/src/constants/api-codes.constants.ts`: `BULK_TRANSFORM_KEY_MISSING` + its default recommendation.
- Edit: `apps/api/src/services/bulk-transform.service.ts`: `dedupeGroupSql`, used by `runBatch` and `computeStaging`.
- Edit: `apps/api/src/tools/transform-entity-records.tool.ts` `keyField` description + the retry sentence (a `BULK_TRANSFORM_KEY_MISSING` failure can't be retried until its record has a key); same wording in the mirror, `packages/core/src/registries/builtin-toolpacks.ts`.
- New: `packages/core/src/content/troubleshooting.util.ts` entry after #1422's: "A transform to another entity reported records with no key as failed", with the delete path for a blank-id record an earlier run added.
- New: `release-notes/unreleased/1443-keyed-transform-blank-key.md`, `kind: fix`.

**Tests**
- `apps/api/src/__tests__/queues/processors/bulk-transform.processor.test.ts` ("a source record with no key (#1443)"): NULL, `""` and `"  "` keys on a key-matched target make three failures and never reach `upsertSuccesses`; an all-blank batch calls no upsert; a mixed job still fills the blank-key records in place and fails only the other target; the same on the whole-source and tool-kind paths. Three older fixtures that had no `__src_key` now carry one, as real rows do.
- `apps/api/src/__tests__/__integration__/services/bulk-transform-whole-source.integration.test.ts`: with dedupe on, `computeStaging` and `runBatch` both keep two NULL, one empty and one spaces-only key as four rows (never keyed `"null"`), and still collapse a repeated real key.
- `npm run test:unit` / `test:integration` (`--testPathPattern`), `type-check`, `lint` in api + core; `npm run lint:release-notes`.

## Smoke (manual, against your dev stack)

1. In the e2e org, take a target entity `ledger` and a source `adv_keys` with a `ref` column. Post three records to `adv_keys`: `ref: ""`, one with no `ref`, and `ref: "  "`. Add two whose `ref` matches a `ledger` `source_id`.
2. In a portal: "Use transform_entity_records to write each adv_keys record's amount into ledger's probe column, matching ledger records by adv_keys.ref." The report shows 2 filled, 0 added, and 3 failed. The failures table has three rows, each saying the record has no value in the column the transform matches by.
3. The `ledger` records list has no record with a blank id, and none was created by the job.
4. Run it again: still 2 filled, 0 added, 3 failed. Nothing folds into a keyless record.
5. Write the same source to its own entity (no `keyField`): every record, blank `ref` included, gets filled, with no failures.
6. Help → Troubleshooting, search "transform no key": the new entry comes up.

## Out of scope

- Removing keyless records earlier runs added. There's no prod data at risk (memory, 2026-12-21), and the troubleshooting entry gives the delete path.
- Refusing the job up front when the source has blank keys. A per-record failure keeps the good records flowing, matching how other per-record failures behave.
- Key normalization beyond blank-ness (trimming real keys, case folding). A key is matched as text, exactly as #1422 documents.
