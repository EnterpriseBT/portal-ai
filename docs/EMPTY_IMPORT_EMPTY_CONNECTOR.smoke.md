# EMPTY_IMPORT_EMPTY_CONNECTOR — Smoke Suite

Smoke test for [#1458](https://github.com/EnterpriseBT/portal-ai/issues/1458): a file with only a header row imports as an entity with no records, an empty file is refused by name, a region drawn over only its header warns, and a sync of an emptied sheet removes its records and says so. **Branch under test:** `fix/1458-empty-import-empty-connector` (PR [#1477](https://github.com/EnterpriseBT/portal-ai/pull/1477)).

Run **Preflight** once. After it, each section stands alone. Steps tagged `— manual` need a human: a real Google or Microsoft account, or a product judgment. Steps tagged `— backend` check the API or database rather than the browser. Everything else can be walked by `/smoke-walk`.

---

## Preflight

### Environment

- [ ] `git checkout fix/1458-empty-import-empty-connector && git pull --ff-only`
- [ ] `npm install`, then `npm run build --workspace=packages/core --workspace=packages/spreadsheet-parsing` (core and spreadsheet-parsing both changed, and the dev servers read their `dist`). No migration.
- [ ] `npm run dev` boots cleanly (API :3001, web :3000; in a worktree, its slot's ports from `npm run worktree:status`).
- [ ] Sign in; the dashboard loads.

### Fixtures

Make the files once, in a scratch folder (`F=/tmp/smoke_1458 && mkdir -p $F`):

- [ ] `printf 'name,city,score\n' > $F/smoke_1458_header_only.csv` (header row only)
- [ ] `: > $F/smoke_1458_zero.csv` (zero bytes)
- [ ] `printf '\n\n\n' > $F/smoke_1458_blank_lines.csv` (blank lines only, not zero bytes)
- [ ] `printf 'name,city\nAda,London\nGrace,Arlington\n' > $F/smoke_1458_people.csv` (a normal file)
- [ ] Two workbooks, with `exceljs` (from the repo root):
  `node -e 'const E=require("exceljs");(async()=>{let w=new E.Workbook();w.addWorksheet("Empty1");w.addWorksheet("Empty2");await w.xlsx.writeFile(process.argv[1]);w=new E.Workbook();w.addWorksheet("Blank");const s=w.addWorksheet("Data");s.addRow(["name","city"]);s.addRow(["Ada","London"]);await w.xlsx.writeFile(process.argv[2]);})()' $F/smoke_1458_all_empty.xlsx $F/smoke_1458_one_empty_tab.xlsx`
- [ ] For §6 and §7 only: a Google account with a Sheets file, and a Microsoft account with an Excel workbook on OneDrive, each with a tab holding `name,email` plus two data rows — manual

Label every connector and entity you create `smoke_1458 …`.

### Reset between runs

- [ ] Delete the `smoke_1458 …` connectors (Connectors → the connector → Delete). Nothing else is written.

---

## §1 — A header-only file imports as an entity with no records (file upload)

- [ ] Connectors → Catalog → File Upload → Connect. Choose `smoke_1458_header_only.csv`, press Upload. The sheet shows the header cells `name`, `city`, `score` and no other rows.
- [ ] Drag a region from `name` to `score` (row 1 only), press "+ Add row axis", create a new entity labelled `smoke_1458 header only`.
- [ ] The region panel shows a warning region named "Header only" reading exactly: "This region holds only its header, so it has no records. Rows added to the source later won't be read unless you draw the region larger or set its Extent to grow."
- [ ] Press Interpret. On "Review interpretation", the region's card shows the same "Header only" warning, and **Commit plan is enabled**.
- [ ] Press Commit plan. The page moves to the new connector (`/connectors/<id>`), which lists the entity `smoke_1458 header only`.
- [ ] Open the entity: its fields `name`, `city`, `score` are listed, and it has 0 records.
- [ ] In `db:studio` (from `apps/api`): `connector_entities` has the row (key `smoke_1458_header_only`); `field_mappings` has 3 rows for it; `entity_records` has 0 live rows for it; the connector instance's `status` is `active` — backend

## §2 — The header-only warning follows the region (file upload editor)

Use `smoke_1458_people.csv` (a header and two data rows).

- [ ] Draw a region over row 1 only (`name` to `city`) and add a row axis. The "Header only" warning shows.
- [ ] Drag the region's bottom edge down to row 3 (or type its range `A1:B3`). The warning is gone.
- [ ] Shrink it back to row 1. The warning is back. Open the Extent control ("Extent: fixed bounds"), tick "grow until terminator". The warning is gone, and the button reads "Extent: grows until …".
- [ ] Interpret with the region on row 1 and Extent fixed: the review card shows the warning, and Commit plan is enabled. Close the dialog without committing.

## §3 — An empty file is refused at intake

- [ ] Open File Upload, choose `smoke_1458_zero.csv`. The upload step shows exactly `"smoke_1458_zero.csv" has no data. Add rows to it, or upload a different file.`, and the file is not listed.
- [ ] Choose `smoke_1458_zero.csv` and `smoke_1458_people.csv` together. The message names only `"smoke_1458_zero.csv"`; `smoke_1458_people.csv` is listed and can be uploaded.

## §4 — An empty file is refused after upload, on the first attempt

- [ ] Choose `smoke_1458_blank_lines.csv`, press Upload. After parsing, the upload step shows exactly `"smoke_1458_blank_lines.csv" has no data. Add rows to it, or upload a different file. (FILE_UPLOAD_PARSE_EMPTY)`, with no doubled code.
- [ ] Choose `smoke_1458_all_empty.xlsx`, press Upload. The same sentence names `"smoke_1458_all_empty.xlsx"`, with `(FILE_UPLOAD_PARSE_EMPTY)`.
- [ ] Choose `smoke_1458_blank_lines.csv` and `smoke_1458_people.csv` together, press Upload. The message names only `"smoke_1458_blank_lines.csv"`, and nothing is imported.
- [ ] In `db:studio` → `jobs`: each refused parse job (`type = file_upload_parse`) is `failed` with an error holding `FILE_UPLOAD_PARSE_EMPTY`, and `attempts` is 1 (not retried) — backend

## §5 — A sheet with no cells says so when a range is typed

- [ ] Upload `smoke_1458_one_empty_tab.xlsx`. It is accepted (one tab has data).
- [ ] Switch to the `Blank` tab. In the panel's Range field type `A1:B2` and press Add region. The field says "This sheet is empty. Pick a sheet with data." and no region is created.
- [ ] Type `zz` instead: the format error shows, not the empty-sheet message.
- [ ] Switch to the `Data` tab, type `A1:B2`, Add region: a region is created.

## §6 — Google Sheets and Excel

- [ ] Google Sheets: connect, pick a tab holding only a header row, draw the region over it. The "Header only" warning shows in the panel and on the review card; Commit plan is enabled; committing opens the connector with the entity, its fields and 0 records — manual
- [ ] Microsoft Excel: the same with a header-only sheet — manual
- [ ] On a committed Sheets connector, open Modify Layout Plan, narrow its region to the header row: the warning shows. Commit: the region's old records are gone (the entity shows 0 records) — manual
- [ ] Empty the source tab (keep it, delete every row including the header) and Sync. The sync toast reads "Synced, but some regions found no records", with a line `<range> on "<tab>" (<entity>) found no records this sync, so its <n> records were removed.`, and the tally's removed count equals `<n>`. The entity has 0 records — manual
- [ ] Put rows back, sync, then delete only some data rows (leave at least one) and sync: the toast does not say the region found no records, and only the deleted rows' records are gone — manual
- [ ] Rename or delete the tab and Sync: the records stay, and the toast names the missing sheet ("…which is no longer in the workbook, so it replayed nothing. Its records weren't refreshed.") — manual
- [ ] Repeat the "empty the tab" sync for Excel — manual

## §7 — Storybook

- [ ] Web Storybook (`npm run storybook` in `apps/web`): `Modules/RegionEditor/RegionConfigurationPanelUI` → "Header only — region holds just its header row" and `Modules/RegionEditor/ReviewStepUI` → the same story show the warning inside the panel and on the review card, in brand and brand dark — manual (product sign-off)
- [ ] `ConnectorInstanceSyncFeedbackUI` → "Sync complete, a region found no records (#1458)" shows the heading "Synced, but some regions found no records" and the region's line — manual (product sign-off)

## §8 — Help

- [ ] Help → Troubleshooting, search "empty file": the first result is "A file upload says the file has no data". It reads: cause "The file is empty, or holds only blank lines, so there is nothing to import. A workbook counts as empty when none of its sheets has any cells."; fix "Add rows to the file and upload it again, or upload a different file. A file with only its header row is accepted: the entity is created with its fields and no records."
- [ ] Search "file has no data": the same entry is in the top results.
- [ ] Open "An import finished but no records appeared": its cause ends "Or the file held only its header row, so the entity was created with its fields and no records." and its fix mentions Modify Layout Plan, drawing the region larger or setting its Extent to grow, and "If the source has since been emptied, a sync removes its records."
- [ ] Help → FAQ, "What happens when a synced sheet gets smaller or is deleted?": the answer says "If every line of a region is gone, or its sheet is emptied, all of its records are removed. If a region's whole sheet is gone, because the tab was deleted or renamed, that region replays nothing and its records are kept."
- [ ] `npm run lint:release-notes` passes, and `release-notes/unreleased/1458-empty-imports.md` (kind `fix`) reads "A file with only a header row now imports as an entity with no records, and an empty file is refused by name. A region drawn over only its header warns that later rows won't be read. A sync of an emptied sheet now removes its old records and says how many." — backend

---

## Sign-off

- [ ] Every section above verified
- [ ] <date + name> — confirmed against my own running stack

## Bug-filing template

Section: · Step: · Expected: · Got: · Repro: · Identifiers (org / connector instance / entity / job ids):
