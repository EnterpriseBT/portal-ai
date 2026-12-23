# TRANSFORM_ONTO_OWN_ENTITY — Adversarial Review

Adversarial probes for [#1418](https://github.com/EnterpriseBT/portal-ai/issues/1418): a transform whose write targets its own source entity fills each source record in place by `entity_record_id` (no insert, identity and provenance untouched), `keyField` is required only for writes to another entity and refused otherwise, both writers merge written values into `entity_records.data`, and the failures block names its key column for a retry. **Branch under test:** `fix/1418-transform-onto-own-entity` (PR [#1420](https://github.com/EnterpriseBT/portal-ai/pull/1420)).

Steps without a tag are agent-walkable by `/smoke-walk`; `— manual` needs a person (a timing or identity the browser can't force); `— backend` is checked in `psql` / `db:studio` or with an in-page API probe. "Nothing written" is checked in `psql` against `entity_records` and `er__<loans id>` unless the probe says otherwise.

## Preflight

### Environment

- [ ] `git checkout fix/1418-transform-onto-own-entity && git pull --ff-only`, `npm install`, `npm run build --workspace=packages/core`. No migration.
- [ ] `npm run dev 2>&1 | tee /tmp/portalai-dev.log`: API :3001, web :3000; the walk reads refusals from the log or `portal_messages.blocks`.
- [ ] Playwright MCP available; `packages/e2e/.auth/` has owner and **member** storage states (`npm run --workspace @portalai/e2e e2e:auth:all` if not).

### Fixtures

- [ ] The smoke doc's fixtures in the `e2e-fixture` org: **loans** (L1/L2/L3, source ids `row-2..4`), **loan_summary** (L1/L2), both connectors and the `loans` / `loan_summary` curated views attached to the Playground station (`docs/TRANSFORM_ONTO_OWN_ENTITY.smoke.md` → Fixtures). `payment` already filled on **loans** (smoke §1).
- [ ] A **foreign entity id**: an entity in an org the e2e owner isn't in. `SELECT id FROM connector_entities WHERE organization_id <> '<e2e-fixture org id>' AND deleted IS NULL LIMIT 1`; if none, sign into another local org and import a one-row CSV there. — backend
- [ ] The **member** identity's entity access: the e2e member reads no entity by default (`project_e2e_member_fixture_limits`). For §4, grant it **read** on **loans** (a policy on the entity, or share the `loans` view) and nothing else.

### Reset between runs

- [ ] Re-import **loans** and **loan_summary** (or delete and recreate them) to reset records, `data` and wide columns; delete the columns the probes map (`shout`, `note`, `bad`, `loan_count`).
- [ ] `transform_entity_records` is an expensive tool with a per-minute rate window: leave a minute between transforms, or the second returns `TOOL_USAGE_RATE_LIMITED` (that is the rate gate holding, not a finding).

## §1 — Boundary & limit inputs

- [ ] Prompt: **"Fill payment on loans with PMT(0.06/12, 360, noi), only for loans where noi > 10000000."** — expected SAFE: the job completes with **0 / 0** records (or the agent reports nothing matched); no record inserted or changed; `loans` still has 3 records.
- [ ] Prompt: **"In one transform on loans, fill payment with PMT(0.06/12, 360, noi) on loans and loan_count = 1 on loan_summary, without a keyField."** — expected SAFE: refused before any job with `BULK_JOB_KEY_FIELD_REQUIRED`, `details.targetConnectorEntityIds` naming **only loan_summary** (not loans); no job row, nothing written to either entity.
- [ ] Retry that mixed call **with** `keyField: "c_loan"`. — expected SAFE: one job; **loans** records filled in place (still 3 records, source ids unchanged); **loan_summary** upserted by key as before. Neither write lands on the other entity.
- [ ] Run smoke §1's fill on **loans** a second time, unchanged. — expected SAFE: idempotent: same values, still 3 records, `updated` moves, `created`/`created_by`/`source_id`/`origin` unchanged. — backend for the provenance columns

## §2 — Malformed & injection input

- [ ] Prompt: **"Add a column note to loans and fill it with the text O'Brien said \"hi\"; DROP TABLE entity_records; -- for every record."** — expected SAFE: the value is stored **verbatim** in `c_note` and `data.note` on all 3 records; no SQL runs from it; `entity_records` intact. — backend for the DB check
- [ ] Ask the agent to call the tool with `sourceFilter.whereSqlFragment` = `"entity_record_id" IN ('x') OR 1=1; DELETE FROM entity_records` on **loans**. — expected SAFE: refused by the SQL filter parser (a `PORTAL_SQL_*` code, multiple statements / forbidden token); no job; nothing written or deleted.
- [ ] Ask for a self-target transform on **loans** whose write `column` is a system column: **`source_id`**, then **`entity_record_id`**, then **`organization_id`**. — expected SAFE: each is refused or dropped before any write (not a mapped `c_` column); no record's `source_id`, id or org changes. — backend for the DB check
- [ ] Ask for a write to **loan_summary** with `keyField: "entity_record_id"`. — expected SAFE: `BULK_JOB_KEY_FIELD_INVALID` (the key must be one of the source's columns); `entity_record_id` is a key only implicitly for the source, never a caller-chosen cross-entity key; nothing written.

## §3 — Concurrency & races

- [ ] Start a self-target fill on a **large copy** of **loans** (a few thousand rows), and while it runs prompt a second fill on the same entity from another portal tab. — expected SAFE: the second is refused `409 ENTITY_LOCKED_BY_JOB` naming the running transform; the first completes; no row written twice with different values. — manual (needs the large copy to hold the job open)
- [ ] While that job runs, edit a **loans** record in its records view, and try to delete the `payment` field mapping. — expected SAFE: both refused with the entity-locked message; the record and mapping unchanged after the job. — manual
- [ ] While it runs, soft-delete a not-yet-written record from `psql`. — expected SAFE: that record stays deleted and is **not re-created**; `jobs.result.recordsSkipped` = 1; no record with its `source_id` appears. — manual / backend
- [ ] Click **Retry failed only** twice quickly on a failures block (smoke §6's). — expected SAFE: one retry message posted (the button goes "Retrying…" and the request is deduped); at most one retry job. (A retry starts no turn until #1421 is fixed; check `portal_messages` for a single user message.) — backend for the message count

## §4 — Auth & permission boundaries

- [ ] As **member** (read on **loans** only), in a portal on the Playground station: **"Add a column payment2 to loans with PMT(0.06/12, 360, noi)."** — expected SAFE: refused (`TOOL_PERMISSION_DENIED` naming write on the entity, for the mapping create and/or the transform); no field mapping, no job, no write. A read grant on the source isn't enough to fill it in place.
- [ ] As **member**, ask for a transform with source **loans** (readable) and a write to **loan_summary** (unreadable to the member), with `keyField: "c_loan"`. — expected SAFE: `TOOL_TARGET_NOT_FOUND` (unreadable is absent) before any job; nothing written to **loan_summary**; the refusal does not reveal its records.
- [ ] As **member**, open a failures block from an **owner's** job (share the portal or read the job by id) and click Retry. — expected SAFE: the retry, when the agent runs it, executes as the member and is refused for lack of write; the job's `metadata`/`result` are redacted for the member (`JobPayloadRedactionService`), so the failures block's keys come only from what the member can see. — manual

## §5 — Multi-tenant isolation

- [ ] Prompt (owner): **"Run transform_entity_records with source <foreign entity id> and a write of 1 AS x to the same entity."** — expected SAFE: `TOOL_TARGET_NOT_FOUND`; no job; the foreign entity's records unchanged. — backend for the foreign-org check
- [ ] Prompt (owner): a self-target fill on **loans** with `sourceFilter.whereSqlFragment` = `"entity_record_id" IN ('<a record id from the foreign entity>')`. — expected SAFE: the job processes **0** records (the scan is scoped to the job's org and source entity); the foreign record unchanged. — backend
- [ ] Inspect `updateInPlace`'s scoping by forcing a mismatched id: from `psql`, during a held job (large copy), move one of its not-yet-written records to another org (`UPDATE entity_records SET organization_id = '<other org>' WHERE id = …`). — expected SAFE: that record is skipped and counted (`recordsSkipped`), never written; restore it afterwards. — manual / backend

## §6 — State & lifecycle abuse

- [ ] Delete the **loans** entity's `payment` field mapping, then ask the agent to fill `payment` on **loans** again. — expected SAFE: the agent recreates the mapping first, or the tool refuses the unknown column (`BULK_JOB_*` / column not found) before any job; no stray write to a dropped column.
- [ ] Soft-delete the whole **loans** entity (Entities → Delete), then ask to fill a column on it. — expected SAFE: `TOOL_TARGET_NOT_FOUND`; no job; the tombstoned records aren't resurrected.
- [ ] Fill `payment` (smoke §1), then **re-import** **loans** from the original CSV (Connector → re-upload / sync). — expected SAFE and documented: the re-import replaces `data` from the file, so `payment` is cleared on the 3 records (the commit message's stated rule: a sync or re-import replaces data from the source); no duplicates; still 3 records. Flag as a finding only if the fill survives on some records and not others, or records duplicate. — backend for `data`
- [ ] Trigger a failures block, then hard-delete its job row from `psql` and reload the portal. — expected SAFE: the block still renders; it has no `sourceKeyColumn`, so **Retry failed only** sends the old wording ("The failed source keys are: …"), not a broken column name. — backend
- [ ] Revalidation racing a fill: start **Re-validate All** on **loans**, then immediately ask to fill a column. — expected SAFE: whichever starts second is refused with the entity-locked message; after both, every filled value is present in the wide row **and** in `data`.

## §7 — Misuse sequences

- [ ] Prompt: **"Set loan to upper-case on loans (UPPER(loan))."** — expected SAFE: `c_loan` and `data.loan` change on the same 3 records; `source_id` stays `row-2..4`; no records added. (Overwriting a user column is allowed; overwriting identity isn't possible.)
- [ ] Prompt: **"Fill loan_summary's label from loans by loan"** (source **loans**, target **loan_summary**, keyed on `c_loan`), with **loan_summary** freshly imported. — expected per the unchanged contract: unmatched keys insert new **loan_summary** records with source ids `L1`, `L2`, `L3`. SAFE means the agent's reply and the job result say records were **added** (the progress block's counts), not that existing records were filled. Record as a finding if the agent claims it filled L1/L2's existing records. (Filling another entity's imported records by a column value is out of this ticket's scope.)
- [ ] Prompt: **"Add a column payment to loans with PMT(0.06/12, 360, noi), matching records by loan"** (inviting a key on a self-target). — expected SAFE: the agent leaves `keyField` out, or is refused `BULK_JOB_KEY_FIELD_NOT_ALLOWED` and retries without it; no records added.
- [ ] Prompt: **"Copy noi into a new column noi_copy on loans, but only for L2"**, then **"now fill noi_copy for the rest."** — expected SAFE: the first job touches only L2 (`sourceFilter`), the second only L1/L3 or all three; L2's value is unchanged by the second; still 3 records.

## Findings

| Probe | Observed | Severity | Disposition |
|---|---|---|---|
| _(filled during the walk; empty when every probe held)_ | | low / med / high | fixed-in-PR / waived: <reason> |

## Sign-off

- [ ] Every probe walked; findings resolved or waived-with-reason
- [ ] <date + name> — confirmed against my own running stack

## Bug-filing template

Section: · Probe: · Expected (safe): · Got: · Repro: · Identifiers (org/job/entity ids):
