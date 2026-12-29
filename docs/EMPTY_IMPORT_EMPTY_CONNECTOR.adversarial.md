# EMPTY_IMPORT_EMPTY_CONNECTOR — Adversarial Review

Adversarial probes for [#1458](https://github.com/EnterpriseBT/portal-ai/issues/1458): a header-only file imports as an entity with no records, an empty file is refused by name (in the browser and, authoritatively, in the parse job), a header-only region warns, and a sync that finds a region empty removes its records and says how many. **Branch under test:** `fix/1458-empty-import-empty-connector` (PR [#1477](https://github.com/EnterpriseBT/portal-ai/pull/1477)).

The change's surfaces: the upload intake check (browser), the parse job's emptiness check (server), the commit target set (which entities are created, kept or reaped), the header-only predicate and notice (region editor), and the sync's emptied-region warning. Untagged probes are browser-walkable; `— backend` probes drive the API or read the database; `— manual` probes need a real Google or Microsoft account.

## Preflight

### Environment
- [ ] The smoke doc's Preflight (`docs/EMPTY_IMPORT_EMPTY_CONNECTOR.smoke.md`): branch checked out, core and spreadsheet-parsing built, dev stack up, signed in.

### Fixtures
- [ ] The smoke doc's fixture files in `/tmp/smoke_1458`, plus:
  - `printf ' \n' > $F/smoke_1458_space.csv` (one space, then a newline)
  - `printf '\xef\xbb\xbf' > $F/smoke_1458_bom.csv` (a byte-order mark and nothing else)
  - `: > "$F/smoke_1458_<img src=x onerror=alert(1)> \"quoted\".csv"` (zero bytes; markup and quotes in the name; a file name can't hold a `/`, so no closing tag)
- [ ] Label everything created `smoke_1458 …`.

### Reset between runs
- [ ] Delete the `smoke_1458 …` connectors. Refused uploads write nothing to reset.

## §1 — Boundary & limit inputs

- [ ] Upload `smoke_1458_space.csv` (a single space, which the user decided counts as data). Expected SAFE: accepted, not refused as empty; the sheet shows one cell. Close without committing.
- [ ] Upload `smoke_1458_bom.csv` (3 bytes, so the browser's zero-byte check passes it). Expected SAFE: the parse job refuses it with `"smoke_1458_bom.csv" has no data. Add rows to it, or upload a different file. (FILE_UPLOAD_PARSE_EMPTY)`; nothing imported.
- [ ] Upload `smoke_1458_one_empty_tab.xlsx` (one empty tab, one with data). Expected SAFE: accepted; the empty tab is still listed and shows no cells; nothing is refused because one tab is empty.
- [ ] On `smoke_1458_people.csv`, draw a one-cell region over `A1` with a row header. Expected SAFE: the "Header only" warning shows (one header row, no records), and Commit plan stays enabled.
- [ ] Draw a region over `A1:B1` and add a **column** header axis instead (records run across, each column a record). Expected SAFE: no "Header only" warning, since two columns means two records.
- [ ] Draw `A1:B3` and promote it to a crosstab (add both header axes). Shrink it to one row. Expected SAFE: no "Header only" warning on a crosstab.

## §2 — Malformed & injection input

- [ ] Choose the zero-byte file named `smoke_1458_<img src=x onerror=alert(1)> "quoted".csv`. Expected SAFE: the upload step's message shows the name as literal text, `"smoke_1458_<img src=x onerror=alert(1)> "quoted".csv" has no data. …`; no image element is created and no script runs.
- [ ] Bypass the browser's zero-byte check: from the signed-in page, call `POST /api/file-uploads/presign` with `{ files: [{ fileName: "smoke_1458_api_zero.csv", contentType: "text/csv", sizeBytes: 0 }] }`; if it issues a URL, PUT zero bytes to it, confirm the upload and start the parse. Expected SAFE: refused at presign (a 4xx), or the parse job fails with `FILE_UPLOAD_PARSE_EMPTY` naming `"smoke_1458_api_zero.csv"`; never an import session with sheets — backend
- [ ] Declare a size the file doesn't have: presign `sizeBytes: 10` for `smoke_1458_api_liar.csv`, PUT zero bytes, confirm and parse. Expected SAFE: the server doesn't trust the declared size; the upload is refused (at confirm, or by the parse job with `FILE_UPLOAD_PARSE_EMPTY`) — backend

## §3 — Concurrency & races

- N/A — no new writer and no new lock. The commit's target set and the emptied-region count run inside the existing commit, under its existing per-entity locks; a refused parse writes nothing.

## §4 — Auth & permission boundaries

- N/A — no permission check was added or changed. Upload, commit and sync keep their existing guards; the new messages name only the user's own files and regions.

## §5 — Multi-tenant isolation

- N/A — no endpoint takes a new id. The emptied-region count reads the committing instance's own entities, after the commit has checked that instance belongs to the caller's organization.

## §6 — State & lifecycle abuse

- [ ] After a refused upload (`smoke_1458_blank_lines.csv`), choose `smoke_1458_people.csv` in the same dialog and press Upload. Expected SAFE: the error clears, the new file parses and its sheet shows; nothing of the refused upload lingers.
- [ ] Read the refused parse job in `jobs`. Expected SAFE: `status = failed`, `attempts = 1`, error holding `FILE_UPLOAD_PARSE_EMPTY`; no second attempt is queued, so the refusal is final at once — backend
- [ ] Commit a header-only file (smoke §1), then delete that connector. Expected SAFE: the delete succeeds and leaves no orphan entity, field mapping or record for it — backend (rows in `connector_entities`, `field_mappings`, `entity_records` are soft-deleted or gone)
- [ ] A transiently empty source: on a synced Sheets connector, empty the tab, sync, then restore the rows and sync again. Expected SAFE: the first sync removes the records and the toast says how many; the second sync reads the rows back as new records; nothing is merged or duplicated — manual
- [ ] On a Sheets connector, delete the tab **and** sync. Expected SAFE: the records stay, and the toast names the missing sheet; it never says the region found no records — manual

## §7 — Misuse sequences

- [ ] Commit past the warning: on `smoke_1458_header_only.csv`, keep the region on the header row and Commit plan. Expected SAFE: the connector is created with the entity, its fields and 0 records, and no error. Re-open the entity: still 0 records, no stale "importing" state.
- [ ] Draw a region over the header plus two **blank** rows below it (use a file with a header and trailing empty lines, e.g. `printf 'name,city\n,\n,\n' > $F/smoke_1458_header_blank_rows.csv`). Expected SAFE (accepted risk): no "Header only" warning, since the warning is geometric; committing yields an entity with whatever rows the blank lines read, and no error.
- [ ] Toggle the Extent: set it to grow (warning gone), then back to fixed bounds. Expected SAFE: the warning returns at once, and the region keeps its bounds.
- [ ] Choose `smoke_1458_zero.csv`, then `smoke_1458_people.csv`, then `smoke_1458_zero.csv` again. Expected SAFE: the zero-byte file is never listed; the message names it each time; the good file stays listed once (not duplicated).

## Findings

| Probe | Observed | Severity | Disposition |
|---|---|---|---|
| _(filled during the walk; empty when every probe held)_ | | | |

## Sign-off

- [ ] Every probe walked; findings resolved or waived-with-reason
- [ ] <date + name> — confirmed against my own running stack

## Bug-filing template

Section: · Probe: · Expected (safe): · Got: · Repro: · Identifiers (org / connector instance / entity / job ids):
