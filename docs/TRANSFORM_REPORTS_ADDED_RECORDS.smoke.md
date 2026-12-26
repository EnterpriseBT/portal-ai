# TRANSFORM_REPORTS_ADDED_RECORDS — Smoke Suite

Manual smoke test for [#1422](https://github.com/EnterpriseBT/portal-ai/issues/1422): a transform that writes to another entity reports, for each entity, how many records it filled and how many it added. The counts show in the job report and the progress block, and the tool description warns the agent before it writes.

**Branch under test:** `fix/1422-transform-reports-added-records` (PR [#1440](https://github.com/EnterpriseBT/portal-ai/pull/1440)).

Steps tagged `— manual` need a person (model judgment, timing a cancel). Steps tagged `— backend` are held by tests or a DB check rather than the browser. Every other step can be walked by `/smoke-walk`.

## Preflight

### Environment

- [ ] `git checkout fix/1422-transform-reports-added-records && git pull --ff-only`
- [ ] `npm install`, then `npm run build --workspace @portalai/core` (the dev servers read core's built output). No migration.
- [ ] `npm run dev` boots cleanly (API :3001, web :3000).

### Fixtures

- [ ] Signed in as the e2e owner, in the `e2e-fixture` org, on the **Playground** station.
- [ ] The station has the `ledger` entity attached: 1,500 records from a file import with position-based ids (`row-2` … `row-1501`) and a `probe` number column.
- [ ] Open a new portal on Playground and send: "Create an entity called smoke_keys with a text column ref and a number column amount, and add three records: ref row-2 amount 10, ref row-3 amount 20, ref L-9 amount 90." Wait for the reply.
  - Expected: `smoke_keys` exists with those 3 records.

### Reset between runs

- [ ] Remove the records the walk added to `ledger`. Filter its records list to the ones whose `day` is empty (an added record has only `probe` set) and delete them in one bulk action. Then send "Clear the probe column on ledger" in a portal.
- [ ] Delete the `smoke_keys` entity, then delete the walk portals.

## §1 — Keys that partly match: filled and added (spec AC1, AC2)

- [ ] In the portal, send: "Use transform_entity_records to write each smoke_keys record's amount into ledger's probe column, matching ledger records by smoke_keys.ref."
- [ ] Expected, before dispatch: the agent sets `keyField` to the `ref` column and runs the job. The progress block appears and the composer locks.
- [ ] Expected, live: once the job completes, the progress block shows the chip "Completed" and a list titled "Records written per entity", with one line: `ledger: 2 filled, 1 added`.
- [ ] Expected, job report: the message after the block reads (the name in code style) `Done — 3 records written in Ns. "ledger": 2 filled, 1 added. Added records are new records on that entity; they matched no existing record.`
- [ ] Expected, data: in ledger's records, `row-2` and `row-3` have `probe` 10 and 20, and one new record has `probe` 90 and every other column empty.
- [ ] Reload the page. Expected: the same block still shows `ledger: 2 filled, 1 added` (from the job snapshot), and the same report text.
- [ ] Ask "How many ledger records did that fill?" Expected: the agent says 2 were filled and 1 was added as a new record. It doesn't claim all 3 matched.

## §2 — Every key matches: nothing added (spec AC3)

- [ ] Send: "Update smoke_keys: change ref L-9 to row-4." Then send the §1 transform prompt again.
- [ ] Expected, block: `ledger: 3 filled, 0 added`.
- [ ] Expected, report: `Done — 3 records written in Ns. "ledger": 3 filled, 0 added.`, with no "Added records are new…" sentence.

## §3 — A transform onto its own entity: the report is unchanged (spec AC4)

- [ ] Send: "Use transform_entity_records to set ledger's probe to amount times 2 on every ledger record."
- [ ] Expected, block: "Completed", `1,500 / 1,500 records`, and no per-entity list.
- [ ] Expected, report: exactly `Done — 1500 records written in Ns.`, with no per-entity clause.

## §4 — Older reports (spec AC6)

- [ ] Open a portal on Playground whose bulk transform finished before this branch, if one exists. Expected: its block and report render as before, with no per-entity list and no error. If there is none, report could-not-automate.

## §5 — The agent is told before it writes (spec AC7)

- [ ] — manual: in a new portal, send "Fill ledger's probe column from smoke_keys' amount, matching on ref", without mentioning ids.
  - Expected: before or alongside the dispatch, the agent says that a key no ledger record holds adds a record, or checks ledger's ids. Model wording varies, so judge whether the warning came through. The report then says what was filled and added either way.
- [ ] — backend: the tool description and its copy in the built-in toolpack list carry the keyed-write sentence and the `row-2` clause. `transform-entity-records.tool.test.ts` holds this ("matches its mirror in the built-in toolpacks").

## §6 — Help (spec AC8)

- [ ] Open Help, Troubleshooting, and search "key matched no records". Expected: "A transform to another entity added records instead of filling the ones it has" is among the top results. Its fix names the Identity field and bulk delete.
- [ ] Search "transform created duplicate records". Expected: the existing entry "A transform added new records instead of filling a column on my records" still ranks.

## §7 — Error and edge cases (spec Risks, code-review amendments)

- [ ] — manual: cancel a keyed transform part-way. Send the §1 prompt with "use batchSize 1" over a `smoke_keys` with about 50 records (ask the agent to add them), and press Cancel after the first batches land.
  - Expected: without a reload, once the job stops at its next batch, the block shows "Cancelled", the records it wrote (`N / M records`) and a per-entity list.
  - Expected: without a reload, the report reads (the name in code style) `Cancelled at N records. Already-committed batches are preserved. "ledger": … filled, … added.`
- [ ] — backend: a key repeated across batches, and a retried attempt, count each added record once as added. These are held by `bulk-transform-writes-by-target.integration.test.ts` ("counts a key repeated across batches once…", "counts what a failed attempt added as added after its retry").
- [ ] — backend: while the §1 job runs, a second transform into `ledger` is refused with `ENTITY_LOCKED_BY_JOB`. The job's lock on its targets is what keeps the end-of-job counts exact. A concurrent job's report can't include another writer's records.
- [ ] Rename the target for a moment: rename `ledger` to `ledger "quoted"`, run the §2 prompt, then rename it back.
  - Expected: the report shows the name in code style, with its escapes: `"ledger \"quoted\""`.
  - Expected: the block shows `ledger "quoted": …` unquoted.

## Sign-off

- [ ] Every section above verified
- [ ] <date + name>: confirmed against my own running stack

## Bug-filing template

Section: · Expected: · Got: · Repro: · Identifiers (org/portal/job/entity ids):
