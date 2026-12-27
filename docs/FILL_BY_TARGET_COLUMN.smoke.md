# FILL_BY_TARGET_COLUMN — Smoke Suite

Manual smoke test for [#1441](https://github.com/EnterpriseBT/portal-ai/issues/1441): `transform_entity_records` can fill another entity's existing records by one of that entity's own columns (`matchBy`). It fills every record a key matches, never adds a record, and reports the keys that matched none.

**Branch under test:** `feat/1441-fill-by-target-column` (PR [#1453](https://github.com/EnterpriseBT/portal-ai/pull/1453)).

Run **§Preflight** once. §1 sets the state §3 and §5 read, so walk §1 first; the other sections are independent after preflight. Steps tagged `— backend` are a DB or code check outside the browser; `— manual` needs a human. Everything else is agent-walkable with `/smoke-walk`.

Filing bugs: open an issue against `EnterpriseBT/portal-ai`, type `Bug`, linking this file's section (template at the bottom).

---

## Preflight

### Environment

- [ ] `git checkout feat/1441-fill-by-target-column && git pull --ff-only`
- [ ] `npm install && npm run build -w @portalai/core`: the job and result schemas and the tool mirror changed in core, and the dev stack doesn't watch it. No migration.
- [ ] `npm run dev:agent` boots cleanly (API `:3001`, web `:3000`); `/tmp/portalai-dev.log` shows no API startup error.
- [ ] Signed in as the e2e owner, in the `e2e-fixture` org.

### Fixtures

The local `e2e-fixture` org's Sandbox connector holds two entities kept from #1443's smoke; both have views attached to the **Playground** station (`ledger_all`, `adv_keys_all`).

| Entity | Records before this suite |
|---|---|
| `ledger` (target) | source ids `row-2`, `row-3`, `row-4` (as a file import by row position); `loan` L2, L3, L4; `probe` 2, 3, blank |
| `adv_keys` (source) | `ref` row-2, row-3, empty, NULL, spaces; `amount` 20, 30, 70, 80, 90 |

Set them up for this suite:

- [ ] On `ledger`'s records page, add one record with `loan` **L2** (any source id; leave `probe` empty). `ledger` now has 4 records, two holding L2.
- [ ] On `adv_keys`'s records page, edit the `ref` of the records whose amount is 20, 30 and 70 to **L2**, **L3** and **L9**. Leave the other two refs blank.
- [ ] — backend: record `ledger`'s indexes for §6: `psql "$DATABASE_URL" -c "select indexname from pg_indexes where tablename = 'er__55f6ccf7-4f55-4347-b796-69957e1e69bf' order by 1"`.

### Reset between runs

- [ ] Clear `ledger`'s `probe` on every record and its `loan` back to L2, L3, L4, L2 (the records page's edit dialog), and delete any record §4 added. `adv_keys` needs no reset.

## §1 — Fill by a text column (acceptance 1, 2)

- [ ] In a new Playground portal, prompt: "Fill ledger's probe with adv_keys's amount, matching adv_keys's ref against ledger's loan column. Don't add any records to ledger."
- [ ] The tool call (expand it in the transcript) carries `keyField: "c_ref"` and `matchBy: [{ targetConnectorEntityId: <ledger's id>, column: "c_loan" }]`.
- [ ] The job's final message reads `` `"ledger"`: 3 filled, 1 key matched no record. Unmatched keys include: `"L9"`. ``
- [ ] The progress block lists `ledger: 3 filled, 1 key matched no record`.
- [ ] The failures table lists the two blank-ref records as `BULK_TRANSFORM_KEY_MISSING`, each naming its record and `ledger`. Retry is hidden (no record has a key).
- [ ] `ledger` still has exactly 4 records. Both L2 records show `probe` 20, the L3 record 30, and the L4 record is still blank.
- [ ] Each filled record keeps its source id (`row-2`, `row-3` and the one you gave), and none was added with id `L2`, `L3` or `L9`.

## §2 — Refusals before a job starts (acceptance 3)

Each prompt must end with no new job in Jobs and no change to `ledger`.

- [ ] Prompt: "Fill ledger's loan with adv_keys's ref, matching on ledger's loan column." The assistant reports it can't write the column it matches on (`BULK_JOB_MATCH_COLUMN_WRITTEN`).
- [ ] Prompt: "Fill ledger's probe with adv_keys's amount, matching adv_keys's ref against ledger's column c_account." Either the tool refuses with `BULK_JOB_MATCH_COLUMN_INVALID` naming `c_account`, or the assistant says `ledger` has no such column without calling it. Either way no job starts.
- [ ] — backend: an unsupported match type (a date, boolean or json column) and `matchBy` naming the source entity are refused by pre-flight, with `BULK_JOB_MATCH_COLUMN_TYPE` and `BULK_JOB_MATCH_TARGET_INVALID` (`transform-entity-records.tool.test.ts`, "matchBy: fill another entity by its column"). The fixture has no date column, and the assistant fills the source in place on its own.

## §3 — A number match column

- [ ] Prompt: "Fill ledger's loan with the text 'X' plus adv_keys's amount, matching adv_keys's ref against ledger's probe column." The failures table lists the L2, L3 and L9 records as `BULK_TRANSFORM_KEY_INVALID` ("has a key that isn't a number") and the blank refs as `BULK_TRANSFORM_KEY_MISSING`. `ledger`'s loans are unchanged.
- [ ] Prompt: "Fill ledger's loan with 'P' followed by adv_keys's amount, matching adv_keys's amount against ledger's probe column." The report reads `` `"ledger"`: 3 filled, 3 keys matched no record. Unmatched keys include: `"70"`, `"80"`, `"90"`. `` Both records with probe 20 now have loan P20, and the one with 30 has P30.
- [ ] Reset `ledger`'s loans (§Reset) before §4.

## §4 — Without matchBy, a keyed write still upserts (acceptance 6)

- [ ] Prompt: "Write adv_keys's amount into ledger's probe, matching adv_keys's ref against ledger's source id." The tool call has no `matchBy`.
- [ ] The report reads `` `"ledger"`: 0 filled, 3 added. `` followed by "Added records are new records on that entity; they matched no existing record." The blank refs still fail as `BULK_TRANSFORM_KEY_MISSING`.
- [ ] `ledger` has 3 new records with source ids L2, L3 and L9. Delete them (§Reset).

## §5 — Deleted records aren't matched (acceptance 4)

- [ ] Delete the L2 record you added in §Fixtures, then repeat §1's prompt. The report reads `` `"ledger"`: 2 filled, 1 key matched no record. ``, and the deleted record isn't restored.
- [ ] — backend: other organizations' rows are never in the match table, and a fill writes only the job's organization and entity (`bulk-transform-fill-by-column.integration.test.ts`: "fills every record a key matches and adds none" seeds a row in another organization).

## §6 — Nothing lasting is left behind (acceptance 7, 8)

- [ ] — backend: after §1, `psql "$DATABASE_URL" -c "select tablename from pg_tables where schemaname = 'bulk_transform_staging'"` lists no `bt_…_m…` or `bt_…_u…` table.
- [ ] — backend: `ledger`'s index list matches the one recorded in §Fixtures: no index was added.
- [ ] — backend: `/tmp/portalai-dev.log` shows no `Could not drop a bulk transform's match tables` warning for the suite's jobs.

## §7 — Locks and permissions are unchanged (acceptance 5)

- [ ] — backend: `git diff main...HEAD -- packages/core/src/registries/builtin-toolpacks.ts` touches only the tool's description and input schema, not `TOOL_AUTHORIZATION.transform_entity_records` (write on `expression.writes[].targetConnectorEntityId`, read on the source) or its lock entry; `JOB_LOCK_SCOPES.bulk_transform` is unchanged in `job.model.ts`.
- [ ] — manual: while a §1-style job runs on a larger source, `ledger`'s Edit and Delete record actions are disabled, naming the running transform. (The fixture's job ends in about a second, so this needs a source of a few thousand records to see.)

## §8 — Help

- [ ] Help → Troubleshooting, search "fill records by a column": the entry "A transform to another entity added records instead of filling the ones it has" says to ask the assistant to fill the records by that column, which never adds a record.
- [ ] Search "key isn't a number": the entry "A transform filling records by a number column reported keys that aren't numbers as failed" is found.

## §9 — Error and edge cases

- [ ] — backend: two keys equal as numbers in one batch ("7", "7.0") fill a record once and count as one unmatched key (`bulk-transform-fill-by-column.integration.test.ts`, "fills a record once when two keys in a batch are the same number").
- [ ] — backend: a cancel while the match tables build stops the job uncharged with nothing written, and a stalled job's second pass keeps its own tables (`bulk-transform.processor.test.ts`, "stops uncharged when cancelled while the match tables build"; integration "keeps another pass's tables when one pass drops its own").

## Sign-off

- [ ] Every section above verified
- [ ] <date + name>: confirmed against my own running stack

## Bug-filing template

Section: · Expected: · Got: · Repro: · Identifiers (org / job / entity ids):
