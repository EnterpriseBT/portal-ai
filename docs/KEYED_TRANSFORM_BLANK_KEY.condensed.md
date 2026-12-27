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

**Decision: B.** The three sites keep the raw key, and `null` stays distinguishable: `FanOutRecord.sourceKey` becomes `string | null`, so the SQL/staged maps pass `row["__src_key"] ?? null` and the dispatcher passes `null` for a missing value, not `""`. In `fanOutBatch`, on the bucket for a target that isn't the source, records whose key is `null` or trims to `""` are split out. Each one gets a failure `{ sourceKey: "", targetConnectorEntityId, column, error: { code: "BULK_TRANSFORM_KEY_MISSING", message } }` and its `recordId` goes into `unwrittenIds`. The rest go to `upsertSuccesses` as today. A record that also writes its own entity in place still gets that fill, and it counts as unwritten because it missed a target (the #1425 rule).

Message, in the user's terms: *"This record has no `<keyField>` value, so there's no record in `<target label>` to fill and none was added. Give it a value, then retry it."* `fanOutBatch` gains the `keyField` it needs for that message.

**The dedupe must not merge blank keys.** Both `DISTINCT ON` clauses switch to a group key that keeps every blank-key row on its own: `COALESCE(NULLIF(btrim(<key>::text), ''), 'rec:' || "entity_record_id"::text)`. Without this, five NULL-key rows reach the fan-out as one and the report shows 1 failure, not 5. The `'rec:'` prefix keeps a blank-key group from colliding with a real key that happens to equal a record id. A repeated real key still collapses, last one winning, as before.

**Whitespace-only counts as blank.** A key of `"  "` would add a target record that no user can tell apart from an empty one. No legitimate `source_id` is whitespace only.

## Plan — one slice

**Files**
- Edit: `apps/api/src/queues/processors/bulk-transform.processor.ts`: `FanOutRecord.sourceKey: string | null`; the SQL and staged maps pass `?? null`; `fanOutBatch` takes `keyField`, splits out blank keys on key-matched targets, pushes `BULK_TRANSFORM_KEY_MISSING` failures, and adds them to `unwrittenIds`.
- Edit: `apps/api/src/queues/processors/bulk-transform-tool.dispatcher.ts:117`: a missing key value gives `null`, not `""` (types follow through `DispatchSuccess`/`DispatchFailure`; failure entries serialize `null` as `""`).
- Edit: `apps/api/src/services/bulk-transform.service.ts:525`, `:605`: the dedupe group key above.
- Edit: `apps/api/src/tools/transform-entity-records.tool.ts` `keyField` description + the write-rules sentence: "a source record with no key value writes nothing to that entity and is reported as a failure"; the retry sentence adds that a `BULK_TRANSFORM_KEY_MISSING` failure isn't retried until the record has a key (its blank key can't scope a `sourceFilter`). Same wording in the hand-authored mirror, `packages/core/src/registries/builtin-toolpacks.ts:961` and its `keyField` at `:972`.
- New: `packages/core/src/content/troubleshooting.util.ts` entry, next to #1422's: symptom "A transform to another entity reported records with no key as failed". The cause and fix name the missing key value and give the delete path for a keyless record an earlier run added (filter to the blank id, bulk delete; needs permission to edit the entity).
- New: `release-notes/unreleased/1443-keyed-transform-blank-key.md`, `kind: fix`.

**Tests** (`npm run test:unit -- --testPathPattern …` / `npm run test:integration -- --testPathPattern …` in `apps/api`; `npm run test:unit` for the core content test)
- `apps/api/src/__tests__/queues/processors/bulk-transform.processor.test.ts`: fan-out with `null`, `""` and `"  "` keys on a key-matched target makes three `BULK_TRANSFORM_KEY_MISSING` failures and never calls `upsertSuccesses` for them. A blank-key record that also writes the source in place gets the fill plus one failure for the other target and counts as unwritten. A record with a real key in the same batch is still upserted.
- `apps/api/src/__tests__/queues/processors/bulk-transform-tool.dispatcher.test.ts`: a row missing the key field yields `sourceKey: null`.
- `apps/api/src/__tests__/__integration__/services/bulk-transform-writes-by-target.integration.test.ts`: the #1443 repro (one `""` and two NULL keys plus real keys) leaves no target record with `source_id` in `('', 'null')`, reports `recordsAdded` without them and `recordsFailed` = 3, and gives three failure entries.
- `apps/api/src/__tests__/__integration__/services/bulk-transform-whole-source.integration.test.ts`: the same on the staged path (two NULL keys, both reported).
- `type-check`, `lint` in api + core; `npm run lint:release-notes`.

## Smoke (manual, against your dev stack)

1. In the e2e org, take a target entity `ledger` and a source `adv_keys` with a `ref` column. Post three records to `adv_keys`: `ref: ""`, one with no `ref`, and `ref: "  "`. Add two whose `ref` matches a `ledger` `source_id`.
2. In a portal: "Use transform_entity_records to write each adv_keys record's amount into ledger's probe column, matching ledger records by adv_keys.ref." The report shows 2 filled, 0 added, and 3 failed. The failure table has three rows saying the record has no `ref` value.
3. The `ledger` records list has no record with a blank id, and none was created by the job.
4. Run it again: still 2 filled, 0 added, 3 failed. Nothing folds into a keyless record.
5. Write the same source to its own entity (no `keyField`): every record, blank `ref` included, gets filled, with no failures.
6. Help → Troubleshooting, search "transform no key": the new entry comes up.

## Out of scope

- Removing keyless records earlier runs added. There's no prod data at risk (memory, 2026-12-21), and the troubleshooting entry gives the delete path.
- Refusing the job up front when the source has blank keys. A per-record failure keeps the good records flowing, matching how other per-record failures behave.
- Key normalization beyond blank-ness (trimming real keys, case folding). A key is matched as text, exactly as #1422 documents.
