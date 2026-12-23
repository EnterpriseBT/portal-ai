# TRANSFORM_ONTO_OWN_ENTITY — Smoke Suite

Manual smoke test for [#1418](https://github.com/EnterpriseBT/portal-ai/issues/1418): a transform whose write targets its own source entity fills the records the values came from (by record id), instead of inserting new records keyed by a column value. `keyField` is required only for a write to another entity, and refused when every write targets the source. Filled values survive a revalidation, and the failures block names its key column for a retry. **Branch under test:** `fix/1418-transform-onto-own-entity` (PR [#1420](https://github.com/EnterpriseBT/portal-ai/pull/1420)).

Run **§Preflight** once. After it, each section is independent unless it says otherwise. Steps without a tag are agent-walkable by `/smoke-walk`; `— manual` needs a person; `— backend` is checked in `psql` / `db:studio` or with an in-page API probe.

Filing bugs: open an issue against `EnterpriseBT/portal-ai`, type `Bug`, link this file's section (template at the bottom).

---

## Preflight

### Environment

- [ ] `git checkout fix/1418-transform-onto-own-entity && git pull --ff-only`
- [ ] `npm install`, then `npm run build --workspace=packages/core` (the job model, the tool mirror and the troubleshooting content changed; the dev servers run core's dist). No migration.
- [ ] Restart `npm run dev` with its output captured, so a refusal's wording can be read: `npm run dev 2>&1 | tee /tmp/portalai-dev.log`. It boots cleanly (API :3001, web :3000); log in lands on the dashboard.

### Fixtures

| Alias | What | How |
|---|---|---|
| **station** | A station with the Entity Management pack (it carries `transform_entity_records`) | The org's Playground station, or any station with the pack; check its packs on the station page |
| **loans** | A file-imported entity `loans` with `loan` (text), `noi` and `debt_service` (numbers) | Connectors → Catalog → File Upload, a CSV with header `loan,noi,debt_service`: L1,120000,100000 · L2,80000,0 · L3,80000,5000; region `A1:C4`, new entity `loans`. Attach the connector to **station**. Its records get `source_id` `row-2`, `row-3`, `row-4`: no column holds them. L2 and L3 share `noi = 80000` on purpose |
| **summary** | A second entity `loan_summary` with a `loan` (text) column, holding records L1 and L2 | A CSV with header `loan,label`: L1,first · L2,second; region `A1:B3`, new entity `loan_summary`, attached to **station**. A file import gives its records source ids `row-2`, `row-3`, so a key of `L1` matches none of them (§4) |
| **views** | Curated views `loans` and `loan_summary`, all columns, attached to **station** | The agent sees an entity only through a view attached to the station. In a portal on **station**: "Create a curated view named loans over the loans entity with all its columns, and one named loan_summary over the loan_summary entity with all its columns, and attach both views to this station." |

Note the `loans` entity id (`connector_entities.id`) and its wide table `er__<id>`; the backend steps read them.

### Reset between runs

- [ ] Delete the `payment`, `ratio` and `bad` columns the walk maps on **loans**, and the `loan_count` column and the records §4 inserts on **summary** (or delete and re-import both entities). Re-importing resets `entity_records.data` too.
- [ ] `transform_entity_records` is an expensive tool with a per-minute rate window: two transforms within a minute can return `TOOL_USAGE_RATE_LIMITED`. Wait a minute and ask the agent to retry.
- [ ] The walk uses about 10 agent turns.

---

## §1 — The issue's repro fills the records (slices 1–3)

In a portal on **station**:

- [ ] Prompt: **"Add a column payment to loans with PMT(0.06/12, 360, noi)."** The agent maps a `payment` column and calls `transform_entity_records` with source and target **loans** and **no `keyField`** (inspect the tool-call panel's input).
- [ ] The job completes: the progress block reads **3 / 3** records, with no failures.
- [ ] The **loans** records view shows **3 records**, not 6. L1's payment is **-719.46**; L2's and L3's are each **-479.64**. Each row's `loan`, `noi` and `debt_service` are unchanged.
- [ ] `psql`: `SELECT source_id, origin, created_by, source_portal_id, data->>'payment' FROM entity_records WHERE connector_entity_id = '<loans id>' AND deleted IS NULL ORDER BY source_id` returns exactly `row-2`, `row-3`, `row-4`, with their original `origin`/`created_by`/`source_portal_id` (the import's, not the portal's) and `payment` `-719.46` / `-479.64` / `-479.64`. — backend

## §2 — Two rows sharing a value each get their own result (slice 2)

- [ ] Prompt: **"Add a column ratio to loans with noi divided by (debt_service + 1)."** The agent writes to **loans** with no `keyField`.
- [ ] The records view shows L2's ratio **80000** and L3's ratio ≈ **15.99** (80000 / 5001): two rows with the same `noi` keep their own values, and there are still **3 records**.

## §3 — The key rule (slice 3)

The refusals come before a job starts. Read them in the tool-call panel's result (or in `/tmp/portalai-dev.log`).

- [ ] Prompt: **"Call transform_entity_records on loans to fill payment with PMT(0.06/12, 360, noi), and pass keyField c_loan."** The call is refused with **`BULK_JOB_KEY_FIELD_NOT_ALLOWED`**, recommendation "Leave out keyField."; the agent retries without the key (or says why it can't). No `bulk_transform` job row was created by the refused call (`jobs` table, newest first). — backend for the job-row check
- [ ] Prompt: **"Fill a new column loan_count on loan_summary with the constant 1 for each loans row (expression 1 AS loan_count). Call transform_entity_records once without a keyField first; if it is refused, retry with the key it asks for so loans rows match loan_summary records by loan."** (Use a per-row value: an aggregate such as `COUNT(*)` is refused as `PORTAL_SQL_FORBIDDEN` before the key rule runs.) The call without a key is refused with **`BULK_JOB_KEY_FIELD_REQUIRED`**, its details naming **loan_summary**'s entity id, recommendation "Pass the source column whose values match the other entity's records (its `source_id`)." The agent then retries with `keyField: "c_loan"`.

## §4 — A write to another entity behaves as before (slice 2)

- [ ] Continuing §3's second prompt: the keyed job upserts on **loan_summary**'s `source_id`, as before this change. Its imported records have source ids `row-2`/`row-3`, so no key matches: the job **inserts three records** with source ids `L1`, `L2`, `L3`, `origin = portal` and only `loan_count = 1` set (data `{"loan_count": "1"}`). **loan_summary** has 5 records; **loans** is unchanged (3). (A write to another entity matches only a record whose `source_id` holds the key; filling another entity's imported records by a column value is not this ticket's.) — backend for the `source_id`/`origin` check

## §5 — Filled values survive a revalidation (review fix)

Needs §1 done.

- [ ] On the **loans** entity page, click **Re-validate All** (or edit a field mapping in a way that revalidates the records, such as marking `noi` required) and wait for the revalidation job to finish.
- [ ] The records view still shows each record's **payment** (-719.46 / -479.64 / -479.64) and **ratio** (1.20 / 80,000.00 / 16.00, at the column's scale): nothing was cleared.
- [ ] `psql`: `SELECT data FROM entity_records WHERE connector_entity_id = '<loans id>' AND deleted IS NULL` shows `payment` and `ratio` keys in every record's `data`. — backend

## §6 — A failed in-place write can be retried (review fix)

- [ ] Prompt: **"Add a number column bad to loans and fill it with the text 'n/a' for every record."** If the agent writes the text (rather than refusing to), the job ends with failures and a **failures table** appears listing three keys that are record ids (UUIDs), not loan names. If the agent won't write a non-number, note it and skip this section.
- [ ] Click **Retry failed only**. The message sent to the agent names the key column: it contains `values of the source column "entity_record_id"` and asks for a `sourceFilter.whereSqlFragment` of `"entity_record_id" IN (...)` over those ids.
- [ ] The agent's retry call carries that `whereSqlFragment` (tool-call panel, or `jobs.metadata->'sourceFilter'`). (It fails the same way, since the value is still text; the point is that the filter addresses the failed records.) Known issue, from before this change: the button posts the message but starts no agent turn (it stays on "Retrying…"); send "Go ahead with the retry above." from the composer to run it. Tracked in [#1421](https://github.com/EnterpriseBT/portal-ai/issues/1421).

## §7 — Copy and help (slice 4)

- [ ] Help → search **"transform created duplicate records"**: the troubleshooting entry **"A transform added new records instead of filling a column on my records"** is a top result. Its fix says to ask for the column again and to delete the extra records with one bulk action by filter (naming the edit permission it needs), or to sync or re-import.
- [ ] Prompt: **"Run a transform on loans whose SQL value is `noi * 2` with no alias."** If the agent sends a projection without an alias, the refusal says "A projection needs an alias for every value. To match another entity's records, pass the column as `keyField` instead." and does **not** say the key is written to `source_id` automatically. — manual (the agent usually aliases correctly; skip when it can't be provoked)
- [ ] Help → Version history (or `release-notes/unreleased/1418-transform-onto-own-entity.md` before release) reads: "Asking the assistant to fill a new column on an entity's own records now fills those records, instead of adding a new record for each one. …" — manual

## §8 — Error & edge cases

- [ ] **A record deleted mid-job is skipped, not re-created.** On a larger copy of **loans** (a few thousand rows, so the job runs long enough), start a self-target fill, then soft-delete one record from `psql` (`UPDATE entity_records SET deleted = <now ms>, deleted_by = 'smoke' WHERE id = '<a record not yet written>'`) before its page is written. The job completes; its result in `jobs.result` carries `recordsSkipped: 1`; the deleted record is still deleted and no new record with its `source_id` exists. — manual (timing) / backend
- [ ] **The source is locked during the job.** While a self-target fill on the large copy runs, try to edit a record of that entity in its records view: the edit is refused with the entity-locked message naming the transform job.

## Sign-off

- [ ] Every section above verified
- [ ] <date + name> — confirmed against my own running stack

## Bug-filing template

Section: · Expected: · Got: · Repro: · Identifiers (org/job/entity ids):
