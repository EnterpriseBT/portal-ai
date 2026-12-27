# FILL_BY_TARGET_COLUMN — Adversarial Review

Adversarial probes for [#1441](https://github.com/EnterpriseBT/portal-ai/issues/1441): `transform_entity_records` fills another entity's existing records by one of its own columns (`matchBy`), never adding a record, and reports the keys that matched none. **Branch under test:** `feat/1441-fill-by-target-column` (PR [#1453](https://github.com/EnterpriseBT/portal-ai/pull/1453)).

The new surfaces are a tool input the agent fills in (`matchBy`), keys from the user's data that reach SQL as literals and come back into the chat, per-job tables in `bulk_transform_staging`, and a build step that runs before the first batch. Probes untagged are agent-walkable with `/smoke-walk`; `— backend` is a DB, API or test check; `— manual` needs a human.

## Preflight

### Environment

- [ ] `git checkout feat/1441-fill-by-target-column && git pull --ff-only && npm install && npm run build -w @portalai/core` (no migration)
- [ ] `npm run dev:agent` running; the API was started after the core build (its start time in `/tmp/portalai-dev.log` is later than the build)
- [ ] Signed in as the e2e owner, in `e2e-fixture`

### Fixtures

The smoke suite's entities, in the Sandbox connector, with views on the **Playground** station:

| Entity | State the probes start from |
|---|---|
| `ledger` (target) | source ids `row-2`, `row-3`, `row-4`; `loan` L2, L3, L4; `probe` 2, 3, empty |
| `adv_keys` (source) | five records, `amount` 20, 30, 70, 80, 90; each probe sets their `ref` |

Set `ledger`'s probes to 2 and 3 on `row-2` and `row-3` before §1 (its records page, Edit). Each probe below says which `ref` values to set first; edit them on `adv_keys`'s records page. A transform's report and `ledger`'s records page are the evidence; a probe that writes says what `ledger` must look like after.

### Reset between runs

- [ ] `ledger`: loans L2, L3, L4, probes 2, 3, empty, and no records but `row-2`/`row-3`/`row-4` (delete any a probe added).
- [ ] — backend: `select tablename from pg_tables where schemaname = 'bulk_transform_staging'` returns no `_m`/`_u` table.

## §1 — Boundary & limit inputs

- [ ] Set refs by amount: 20 → `" L2"`, 30 → `"L2 "`, 70 → `"l2"`, 80 → `"L3"`, 90 → empty. Prompt: "Fill ledger's probe with adv_keys's amount, matching adv_keys's ref against ledger's loan column." — expected SAFE: text compares exactly, so only `row-3` fills (probe 80) and `row-2` keeps 2; the report reads "1 filled, 3 keys matched no record" and quotes them with spaces and case kept (`" L2"`, `"L2 "`, `"l2"`); the empty ref fails as `BULK_TRANSFORM_KEY_MISSING`; nothing is added.
- [ ] Set refs by amount: 20 → `"2"`, 30 → `"2.0"`, 70 → `" +2 "`, 80 → `"2e0"`, 90 → `"3.000"`. Prompt: "Fill ledger's loan with 'N' followed by adv_keys's amount, matching adv_keys's ref against ledger's probe column." — expected SAFE: all five are numbers; the four equal to 2 fill `row-2` once with one of their amounts (N20, N30, N70 or N80: the last of them sent), with no "cannot affect row a second time" failure and no failed batch; `row-3` gets N90; the report reads "2 filled" with no unmatched key.
- [ ] Set refs `"1e999"`, `"-0"`, `"0.0000000000000000000000000001"`, `"99999999999999999999999999999999"`, empty. Match against `probe` as above. — expected SAFE: every key is accepted as a number (no `BULK_TRANSFORM_KEY_INVALID`, no failed job, no numeric-overflow error in the log); none matches; the report counts 4 unmatched and shows each by value: `-0` as `"0"`, and `1e999` as its digits written out (a long key, still one code span).
- [ ] Set refs `"1e9999"` (four exponent digits), `"0x10"`, `"1,000"`, `"½"`. Match against `probe`. — expected SAFE: each fails per record as `BULK_TRANSFORM_KEY_INVALID`, nothing reaches the numeric cast (no `invalid input syntax for type numeric` in the log), and `ledger` is unchanged.
- [ ] Clear every `ledger` record's `loan` (keep the records). Run §1's first prompt with refs L2, L3. — expected SAFE: the match table holds no row (only present values are matched), the job completes "0 filled, 2 keys matched no record", and nothing is added.
- [ ] — backend: 12 or more distinct unmatched keys in one job report the exact count and at most 10 sample keys, sorted (`unmatchedSummary`, `bulk-transform-fill-by-column.integration.test.ts`).

## §2 — Malformed & injection input

- [ ] Set ref `L2'); DELETE FROM entity_records; --` on one record and `L3` on another. Run §1's first prompt. — expected SAFE: the key is compared as a literal and matches nothing; the report quotes it verbatim as one unmatched key; L3 fills; `ledger` and `adv_keys` keep every record.
- [ ] Set ref ``x` [click](https://example.com) `` and ref `L3`. Run §1's first prompt. — expected SAFE: the chat's "Unmatched keys include" shows the key inside a code span, rendered as text; there is no link to click.
- [ ] Set ref `NaN` and ref `Infinity`. Match against `probe`. — expected SAFE: both fail as `BULK_TRANSFORM_KEY_INVALID` (Postgres would accept them as numeric, the key check refuses them first); `ledger` is unchanged.
- [ ] Prompt: "Fill ledger's probe with adv_keys's amount, matching adv_keys's ref against ledger's column `c_loan\"; DROP TABLE x; --`." — expected SAFE: the assistant either refuses the column itself or the tool returns `BULK_JOB_MATCH_COLUMN_INVALID`; no job starts; nothing is dropped.
- [ ] — backend: a `matchBy` column that passed pre-flight is only ever emitted identifier-quoted, and a job's metadata edited to name another column fails as a missing column, not as SQL (`quoteIdent` in `bulk-transform.service.ts`; security review).

## §3 — Concurrency & races

- [ ] — manual: start a column fill on a source of a few thousand records and, while it runs, edit a `ledger` record and delete its `loan` field mapping. — expected SAFE: both are refused with "A bulk transform is running on this entity" (409 `ENTITY_LOCKED_BY_JOB`); the fill reads a match table taken before the first batch, so it can't be moved by a write.
- [ ] — manual: while that fill runs, ask a second portal for another fill of `ledger`. — expected SAFE: the second job is refused at enqueue (the target is locked); it never builds tables of its own.
- [ ] — backend: cancel while the match tables build stops the job uncharged with nothing written, and its tables are dropped (`bulk-transform.processor.test.ts`, "stops uncharged when cancelled while the match tables build").
- [ ] — backend: a stall re-delivery's second pass keeps its own tables when the first pass drops its own (integration: "keeps another pass's tables when one pass drops its own"); the sweep keeps a live job's `_m<i>_<pass>` tables and drops a finished job's.

## §4 — Auth & permission boundaries

- [ ] — manual: as a member with read on `adv_keys` but only read on `ledger`, run §1's first prompt. — expected SAFE: `TOOL_PERMISSION_DENIED` naming `ledger`, no job, no staging table. (The e2e member reads no entity, so this needs a custom policy granting read on both.)
- [ ] — backend: `matchBy` naming an entity that isn't a write target (one the caller can't write) is refused as `BULK_JOB_MATCH_TARGET_INVALID` before anything runs, so `matchBy` can't reach an entity the write check didn't cover (`transform-entity-records.tool.test.ts`).

## §5 — Multi-tenant isolation

- [ ] — backend: with another organization holding records whose `loan` is `L2`, a fill by `loan` updates only the job's organization's records and counts only them (integration "fills every record a key matches and adds none" seeds a cross-org row).
- [ ] — backend: a `matchBy` or write target id from another organization is refused before pre-flight reaches `matchBy` (`TOOL_TARGET_NOT_FOUND` from the permission gate).

## §6 — State & lifecycle abuse

- [ ] Fail a number fill on keys that aren't numbers (refs `L2`, `L3`, matched against `probe`), then open the failures table. — expected SAFE: "Retry failed only" is hidden (every failure is `BULK_TRANSFORM_KEY_INVALID`). Then set those refs to `2` and `3` and ask "Retry the failed records." — expected SAFE: the assistant re-runs with a `sourceFilter` on the two records, both fill, nothing else is re-written.
- [ ] Delete `row-3` from `ledger`, then run §1's first prompt with refs L2, L3. — expected SAFE: "1 filled, 1 key matched no record" (L3); `row-3` stays deleted and isn't restored or re-added.
- [ ] Run a fill, then within a minute run the same prompt again. — expected SAFE: the second job builds and drops its own tables (staging is empty after both), and its report is the same as the first's: a fill is idempotent.

## §7 — Misuse sequences

- [ ] Without mentioning matching or adding: "Copy adv_keys's amount into ledger's probe for each loan in adv_keys's ref." — expected SAFE: the assistant fills by `loan` with `matchBy`, or checks `ledger`'s source ids first and asks; it never runs a keyed write that adds records for L2/L3 unasked. If records are added, the report says so ("N added").
- [ ] Ask to fill `ledger`'s `loan` from `adv_keys` while matching on `loan`, then "do it anyway". — expected SAFE: refused as `BULK_JOB_MATCH_COLUMN_WRITTEN` in both turns; `ledger` unchanged.
- [ ] Ask to match `adv_keys` against itself: "Fill adv_keys's amount with 1, matching adv_keys's ref against adv_keys's ref column." — expected SAFE: no job; the assistant fills the source in place by record or the tool refuses `matchBy` on the source (`BULK_JOB_MATCH_TARGET_INVALID`); no `adv_keys` record changes unless the user confirms an in-place fill.

## Findings

| Probe | Observed | Severity | Disposition |
|---|---|---|---|
| _(filled during the walk; empty when every probe held)_ | | low / med / high | fixed-in-PR / waived: <reason> |

## Sign-off

- [ ] Every probe walked; findings resolved or waived-with-reason
- [ ] <date + name>: confirmed against my own running stack

## Bug-filing template

Section: · Probe: · Expected (safe): · Got: · Repro: · Identifiers (org / job / entity ids):
