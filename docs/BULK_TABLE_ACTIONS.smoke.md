# bulk_table_actions — Smoke Suite

Manual smoke test for [#1304](https://github.com/EnterpriseBT/portal-ai/issues/1304): row selection and a bulk-action bar on the entity records table, the member list and the pending invitations list, with one resumable `bulk_action` job (records: Delete, Edit; members: Add role, Remove role, Remove; invitations: Revoke, Resend), `POST /api/bulk-actions`, and the agent's `bulk_action_start`.

**Branch under test:** `feat/1304-bulk-table-actions` (PR [#1367](https://github.com/EnterpriseBT/portal-ai/pull/1367)).

Run **§Preflight** once. After that each section stands on its own. Step tags: untagged = agent-walkable (`/smoke-walk`), `— manual` = the human walks it, `— backend` = checked in the DB, the API log or with a request.

Filing bugs: open an issue against `EnterpriseBT/portal-ai`, type `Bug`, and link this file's section (template at the bottom).

---

## Preflight

### Environment

- [ ] `git checkout feat/1304-bulk-table-actions && git pull --ff-only`
- [ ] `npm install && npm run build --workspace=packages/core`. Core gained the bulk-action contract, registry, `bulk_action` job schemas and `DataTable` selection, and the dev servers run core's dist.
- [ ] `cd apps/api && npm run db:migrate && cd ../..` applies `0155_add-bulk-action-job-type.sql` (`ALTER TYPE job_type ADD VALUE 'bulk_action'`). `npm run dev` seeds but does not migrate.
- [ ] `npm run dev` boots cleanly (API :3001, web :3000). The API log shows the BullMQ worker attached, with no "unknown job type" errors.
- [ ] Sign in through the Auth0 dev tenant. You land on the dashboard in an org where you are an **owner**.

### Fixtures

| Alias | Shape | How |
|---|---|---|
| **writable** | An entity on a connector whose **Write** flag is on, with ≥ 2,500 records and at least one text field and one required field | Upload a ≥ 2,500-row CSV through the file-upload connector (or use the sandbox connector), then turn **Write** on under the connector instance's flags |
| **synced** | An entity on a connector with **Write** off | Any connector instance, with **Write** off under its flags |
| **big** | An entity with ≥ 100,000 records (as large as you can get locally) | A large CSV upload. Only §3c uses it |
| **member-a / member-b** | Two non-owner members of the org | `npx portalai member …` / invite + accept, or the e2e fixture org (`portalops local provision --e2e-org …`) |
| **inv-1..3** | Three pending invitations | Settings → Members → invite three throwaway addresses |
| **reader** | A member who can read **writable** but not write it | A custom role (or the e2e member fixture) |
| **station** | A station with the **Entity Management** and **Members** toolpacks, with **writable** in scope | Station settings |

### Reset between runs

- [ ] Deletes are soft. Re-upload the **writable** CSV (or make a new entity) before re-running §3 or §6.
- [ ] Re-invite inv-1..3 and re-add member-a/b before re-running §7 or §8.
- [ ] `npm run db:studio` (from `apps/api/`) to inspect `jobs` (`type = 'bulk_action'`, `metadata`, `checkpoint`, `result`, `status`), `entity_records` (`deleted`, `is_valid`, `validation_errors`, `data`) and `audit_logs`.

---

## §1 — Selection on the three tables (no action yet)

- [ ] Open **writable**'s entity page. The records table has a leading checkbox column and a header checkbox.
- [ ] Tick two rows. A bar appears **directly above the table**, reading **"2 selected"**, with **Edit**, a red **Delete** and **Clear selection** (with an X icon). The Cached/Live chip sits at the end of that row, next to the column settings.
- [ ] Tick the header checkbox with two rows already ticked. Every row on the page is now ticked. The bar reads **"<page size> selected"**, and the banner reads **"All <page size> on this page are selected."** with **"Select all <total> matching"**.
- [ ] Click **Select all <total> matching**. The bar reads **"All <total> selected"** and the banner **"All <total> matching are selected."**
- [ ] With all matching selected, untick one row. The selection narrows to the page's other rows (no longer "All").
- [ ] Untick one of two ticked rows. The header checkbox shows the indeterminate state.
- [ ] Click **Clear selection**. The bar collapses and the checkboxes clear.
- [ ] Click a row's checkbox. It **does not** open the record (the checkbox doesn't follow the row link). Click elsewhere on the row and it opens.
- [ ] Settings → Members. The member list and the pending invitations list each have checkboxes and their own bar: members **Add role**, **Remove role**, **Remove**; invitations **Resend**, **Revoke**.
- [ ] Open any other table (a station's list, the field mappings table, the Jobs list). There is **no** checkbox column.

## §2 — Gating and disabled reasons

- [ ] On **synced**'s entity page, select a row. **Edit** and **Delete** are disabled, and their tooltip reads **"Writes are disabled on this connector"**.
- [ ] Sign in as **reader** and open **writable**. The record bulk actions are hidden or disabled per the action gate. No write action can be started.
- [ ] As **member-a** (no `member.role.assign` / `member.remove`), open Settings → Members. The member bulk actions aren't offered.
- [ ] On **writable**, with a list of > 500 rows: tick rows across pages until more than 500 are selected (not "All matching"). The actions are disabled with **"Select up to 500 rows at a time"**. Switch to **Select all … matching** and they enable again.

## §3 — Record Delete

### §3a — Delete selected ids

- [ ] On **writable**, tick three rows and click **Delete**. The dialog **"Delete records"** reads **"Delete 3 records from <entity label>?"**, with the confirm button **"Delete 3 records"**. No typed confirmation.
- [ ] Confirm. A toast reads **"Deleting 3 records…"**, the selection clears, and the dialog closes.
- [ ] The result toast reads **"Deleted 3 records"** (success) with **View job**. The table refreshes, and the total drops by 3.
- [ ] **View job** opens Job detail: a `bulk_action` job, **completed**, with processed 3, changed 3, skipped 0.
- [ ] — backend: `jobs` row `type = bulk_action`, `metadata.actionId = "entity_record.delete"`, `result.recordsSucceeded = 3`. The three `entity_records` rows have `deleted` set. `audit_logs` has one `data.bulk_delete` entry with its outcome.

### §3b — Delete all matching (typed confirmation)

- [ ] Search the list so it matches a known subset (say, a value present in about 1,200 rows). Tick the header, then **Select all <n> matching**, then **Delete**.
- [ ] The dialog reads **"Delete all <n> records matching this list from <entity label>? Records added after you start aren't included."** A field labelled **Type "<entity label>" to confirm** keeps the confirm button disabled until the exact name is typed.
- [ ] Confirm. The toasts read **"Deleting <n> records…"**, then **"Deleted <n> records"**. Clearing the search shows only the non-matching rows remaining.
- [ ] — backend: the job's `metadata.selection.kind = "filter"` carries the search. With n > 1,000, `checkpoint` advanced over ⌈n / 1000⌉ batches (watch `checkpoint.cursor` and the counts change in `db:studio` while it runs).

### §3c — Large filter delete stays bounded — manual

- [ ] On **big**, select all matching (no filter) and Delete, typing the name. The request answers at once (Network tab: `POST /api/bulk-actions` → **202** with `jobId` and `expectedRows`). There is no request timeout.
- [ ] While it runs, the page stays usable: scroll, open a record, switch tabs. Jobs shows the job with live progress.
- [ ] — backend: the API process's memory stays flat while it runs (`docker stats` or `top`), and Postgres shows short per-batch transactions, not one long one (`select pid, xact_start, query from pg_stat_activity where state <> 'idle'`).
- [ ] It completes, and the result counts equal the row count at start.

## §4 — Record Edit

- [ ] On **writable**, tick five rows, then **Edit**. The **"Edit records"** dialog lists the entity's fields, each left unchanged until its **Set <field>** box is ticked.
- [ ] Tick **Set <text field>**, enter `smoke-bulk-edit`, and save. The toasts read **"Updating 5 records…"**, then **"Updated 5 records"**. The five rows show the new value. Every other field is unchanged (open one record to check).
- [ ] Tick **Set <required field>** and leave it empty. The dialog blocks the save with the required-field error, the same rule as the single record edit dialog.
- [ ] Store an invalid value the way the single edit would save one (for example, a non-number in a number field, if the form lets it through). The result toast reads **"Updated N records, N saved invalid"** (warning). The records show as invalid, the same as after a single edit with that value.
- [ ] — backend: in `entity_records`, the edited rows' `data` holds the normalized key. Invalid ones have `is_valid = false` and `validation_errors` set. Compare against one record edited through the single-record dialog with the same value: same shape. `audit_logs` has one `data.bulk_update`.
- [ ] A dialog `serverError` shows in the dialog (FormAlert), not as a toast. Trigger it by setting **Write** off on the connector while the dialog is open, then saving: the error reads `CONNECTOR_INSTANCE_WRITE_DISABLED`.

## §5 — The running job locks its entity

- [ ] Start an all-matching Edit or Delete on **big** (or on **writable** with ≥ 2,500 rows). While it runs, the entity page's record actions (bulk bar, row edit and delete, Delete all records) are disabled, and their reason names the running job.
- [ ] — backend: while it runs, `PATCH /api/entities/<id>/records/<recordId>` (from the browser console with the page's token) returns **409 `ENTITY_LOCKED_BY_JOB`**. A second `POST /api/bulk-actions` on the same entity also returns **409**.
- [ ] Cancel it from Job detail. It stops between batches and its status stays **cancelled**. Rows committed before the cancel stay changed. The result toast and Job detail report exactly what was committed. `audit_logs` records the outcome **cancelled**.

## §6 — Skips never undo changes; failures report what committed — backend

- [ ] Start a filter Delete on **writable**. Mid-run, remove your write on the entity (change your role, or revoke write). The remaining batches are **skipped** with the permission code. Rows deleted before the change stay deleted, and the result shows changed + skipped = processed.
- [ ] Job detail's bulk summary lists each skip reason with its count and up to 50 sample ids, and the result toast reads **"Deleted N records, skipped M"** (warning).
- [ ] Stop the API mid-job (Ctrl-C on `npm run dev`), then restart. The job resumes from its checkpoint, and the final totals equal the selection, with no row counted twice.

## §7 — Member actions

- [ ] Tick member-a and member-b, then **Add role**. The **"Add a role"** dialog has a **Role** select. Pick a role that member-a already has and member-b doesn't, and save.
- [ ] The toasts read **"Adding the role to 2 members…"**, then **"Added the role to 1 member, skipped 1"**. Job detail lists the skip as `BULK_ACTION_ROW_UNCHANGED`. member-b's roles now include it.
- [ ] **Remove role** on member-b for that role gives **"Removed the role from 1 member"**.
- [ ] Tick member-a, member-b, **yourself** and (if another owner exists) an owner, then **Remove**. The **"Remove members"** dialog reads **"Remove 4 members from the organization? They lose access immediately and can be re-invited later. You, and the last owner, are skipped."**, with **"Remove 4 members"**.
- [ ] Confirm. member-a and member-b are removed. You are skipped ("You can't remove yourself"). Removing the last owner is skipped with the single-row refusal's code. The list refreshes.
- [ ] As a non-owner admin with `member.role.assign`, **Add role** with **Owner** or **Admin** on a member. The row is skipped with the single-row action's restriction code, and no role is granted.

## §8 — Invitation actions

- [ ] Tick inv-1 and inv-2, then **Resend**. The **"Resend invitations"** dialog reads **"Resend 2 invitations? Each gets a new link, and its old link stops working."**, with an **Email the new links** checkbox. Leave it unticked and confirm.
- [ ] The toasts read **"Resending 2 invitations…"**, then **"Resent 2 invitations"**. The old link for inv-1 no longer works (open it in a private window). No email is sent.
- [ ] Resend inv-3 with **Email the new links** ticked. An email arrives with the new link — manual
- [ ] Tick inv-1..3, then **Revoke**. The **"Revoke invitations"** dialog reads **"Revoke 3 invitations? Their links stop working."**. Confirm. The toasts read **"Revoking 3 invitations…"**, then **"Revoked 3 invitations"**, and the list empties.
- [ ] — backend: `POST /api/bulk-actions` with `invitation.revoke` on an already-revoked invitation id skips it as not pending. Job detail shows the code.

## §9 — Selection lifecycle and refresh

- [ ] Select rows on **writable**, then type in the search box. The selection clears.
- [ ] Select rows, then change a column filter. The selection clears. Toggle the valid/invalid filter: it clears again.
- [ ] Select rows, then switch org with the org switcher and come back. The selection is empty.
- [ ] After any action starts, the selection clears at once. When the job completes, the table, the entity's record count and the member/invitation lists refresh without a reload.

## §10 — Keyboard and announcements

- [ ] Tab to a row checkbox and press Space. It toggles. In the grid variant, Space on the row's checkbox cell toggles it.
- [ ] Tab into the bulk bar. Every action and **Clear selection** is reachable and operable with Enter/Space. A disabled action's reason is reachable (a tooltip on focus).
- [ ] With a screen reader (VoiceOver or NVDA), ticking the first row announces **"1 selected"**, and later changes announce the new count — manual
- [ ] The Edit, Confirm and Add/Remove role dialogs trap focus, start on their first field, close with Escape, and return focus to the button that opened them.
- [ ] axe DevTools on the entity page with a selection, and on each bulk dialog open: no violations — manual

## §11 — Agent `bulk_action_start`

- [ ] In **station**'s portal, ask: **"Delete every record in <writable label> where <text field> is smoke-bulk-edit."** The agent calls `bulk_action_start` with a `filter` selection (tool-call panel). The reply shows a bulk-job progress block, and the job appears in Jobs.
- [ ] Ask: **"Give <member-b> the <role> role."** with member-b already holding it. The tool runs `member.add_role`, and the agent reports the skip (unchanged).
- [ ] On a station **without** the Members toolpack, ask it to revoke all pending invitations. The tool refuses with **`STATION_TOOLPACK_NOT_ENTITLED`**, and the agent says the pack isn't on the station. Nothing is enqueued.
- [ ] Ask it to delete records on an entity that is **not** in the station's scope. It is refused (station scope), and nothing is enqueued.
- [ ] Ask it to bulk-delete on **synced**. It reports the write-disabled refusal and doesn't retry.
- [ ] For a request over 100 records ("update the status of all 2,000 records to archived"), the agent uses `bulk_action_start`, not `entity_record_update` row by row.

## §12 — Help, Job detail and release note

- [ ] Help → Glossary has **Bulk Action**, and **Job** mentions bulk actions.
- [ ] Help → FAQ answers **"How do I change many records, members or invitations at once?"**
- [ ] Help → Troubleshooting has **some rows skipped** (names the permission, not a role) and **bulk action buttons unavailable** (the permissions, the connector's write setting, a running job, the 500-row limit).
- [ ] Help search for **"select many rows"** or **"delete lots of records"** finds the bulk-action entries.
- [ ] Job detail for a finished bulk action shows the result toast's sentence, processed, changed, saved invalid and skipped, and each skip reason with its count and sample ids.
- [ ] Help → Version history (with release notes compiled locally) lists the bulk-actions feature in the user's words — manual

## §13 — Storybook sign-off — manual

- [ ] `npm run storybook`. Core (:7006) → DataTable and BulkActionBar stories: nothing selected, some, a full page, all matching, disabled with reason, pending ("Starting…"), many mock actions. Product signs off on these screens.

## Sign-off

- [ ] Every section above verified
- [ ] <date + name>: confirmed against my own running stack

## Bug-filing template

Section: · Expected: · Got: · Repro: · Identifiers (org / entity / job / member / invitation ids):
