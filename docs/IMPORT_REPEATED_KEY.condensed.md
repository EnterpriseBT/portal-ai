# Import refuses a repeated key — Condensed design (#1449)

**Issue:** [EnterpriseBT/portal-ai#1449](https://github.com/EnterpriseBT/portal-ai/issues/1449) · Bug · **small / condensed** (discovery + spec + plan + smoke in one doc).

**Why.** `POST /api/connector-entities/:id/records/import` passes every changed row to one `entityRecords.upsertManyBySourceId` statement. When two rows share a `sourceId`, Postgres refuses the statement (`ON CONFLICT DO UPDATE command cannot affect row a second time`, 21000), and the client gets an unhelpful `500 ENTITY_RECORD_IMPORT_FAILED` with no hint of which row caused it. The import is all-or-nothing, so nothing is written, but the request can't succeed until the client finds the repeat on its own. Packages: `core` (the request contract) and `api` (tests only).

## Current shape

| Piece | Location | Note |
|---|---|---|
| Request contract | `packages/core/src/contracts/entity-record.contract.ts:107-119` | `EntityRecordImportRowSchema` + `EntityRecordImportRequestBodySchema` (`.strict()`, `records.min(1)`), with no check for repeated keys |
| Import route | `apps/api/src/routes/entity-record.router.ts:960-1060` | `safeParse` → `invalidPayload(ENTITY_RECORD_INVALID_PAYLOAD, …)`; `existingMap` by `sourceId`; counts `created`/`updated` per **row**, so a repeated key is counted twice; upsert inside `JobLockService.withUnlocked` |
| REST sync (precedent) | `apps/api/src/adapters/rest-api/rest-api.adapter.ts:965` | collapses repeated keys, later row wins, logs `rest-api.sync.duplicate-source-ids`; the source is a third party we can't tell to fix its data |
| Positional import | `apps/api/src/services/record-import.util.ts` | keys rows by row index, so it can't repeat a key; out of scope |
| Callers | `apps/web/src/api/entity-records.api.ts:63` (`sdk.entityRecords.import`) | no web view calls it; API clients are the users of this route |

## Decision — refuse the request, or collapse to the later row

- **Collapse, later row wins** (as REST sync, the sheet commit and the transform do): the request succeeds, but one of the client's rows is dropped without a word, and the 201 counts can't say so without a new response field.
- **Refuse with `400 ENTITY_RECORD_INVALID_PAYLOAD`, naming the repeated key:** the caller wrote both rows and is the one who knows which is right; it gets a message it can act on, and nothing is written.

**Decision: refuse.** Collapsing makes sense where the data comes from a source we can't correct (REST sync). Here the client sent both rows in one request, so a repeat is a client error and guessing which row it meant would hide it. The check goes in the contract (`superRefine` on `EntityRecordImportRequestBodySchema`, after `.strict()`, per the API style guide), so the route's existing `invalidPayload` path answers it: the message names the first repeated key and its row positions (`records.3.sourceId: "dup-1" repeats records.0`), with one issue per repeated row in `details.issues` (already capped at 20 by `invalidPayload`). The route needs no change. The 500 can no longer happen, and the double-counting goes with it.

## Plan — one slice

**Files**
- Edit: `packages/core/src/contracts/entity-record.contract.ts`: `superRefine` on the import body that adds an issue at `["records", i, "sourceId"]` for each row whose `sourceId` appeared earlier in the request ("`<key>` repeats records.<first>").
- Edit: `apps/api/src/routes/entity-record.router.ts`: the route's `@openapi` 400 description mentions a repeated key.
- New: `release-notes/unreleased/1449-import-repeated-key.md`: `kind: fix`, "Importing records that list the same key twice now says which key repeats, instead of failing with a server error."

**Tests**
- Edit: `packages/core/src/__tests__/contracts/entity-record.contract.test.ts`: a repeated key fails at `records.1.sourceId` naming the key; three rows with one key give two issues; distinct keys and near-miss keys (`"a"`, `"a "`, `"A"`) pass.
- Edit: `apps/api/src/__tests__/__integration__/routes/entity-record.router.integration.test.ts` (the `#745` import block): a repeated never-used key → `400 ENTITY_RECORD_INVALID_PAYLOAD` naming it, 0 records written; a repeated key whose only record is deleted → same 400, the deleted record untouched.
- `npm run test:unit -- --testPathPattern entity-record.contract` (core), `npm run test:integration -- --testPathPattern entity-record.router` (api), then `build` core, `lint`, `type-check`, `lint:release-notes`.

## Smoke (manual, against your dev stack)

1. From the browser console (same-origin `/api`, bearer from the `@@auth0spajs@@` localStorage entry), import two rows with `sourceId: "dup-1"` into a test entity → `400 ENTITY_RECORD_INVALID_PAYLOAD`, message names `"dup-1"` and both row positions; the entity's record count is unchanged.
2. Import three distinct keys into the same entity → `201 {created: 3}`; the records show in the entity's table.
3. Repeat step 1 with a key whose only record is deleted → the same 400; the deleted record stays deleted and no live one appears.
4. Import `"k"` and `"k "` in one request → `201 {created: 2}` (near-miss keys aren't repeats).

## Out of scope

- REST sync's collapse behavior: it stays later-row-wins, since its rows come from a third party.
- A size limit on the import body: separate concern, not raised by this bug.
- Reporting a repeat across two separate import requests: that's an update, as designed.

## Amendment after code review

Refusing every repeat also refused repeats that used to import: rows identical to the stored record (skipped as unchanged, so they never reached the upsert) and copies more than one write chunk apart. Now an **exact copy** (same `sourceId`, `checksum`, `data` and `normalizedData`, compared with `isEqual`) is imported once and counted once: the route keeps the first row per key. Only a key given **different** rows is refused: `400 ENTITY_RECORD_INVALID_PAYLOAD`, `"<key>" repeats records.<n> with different values`. Rows that share a checksum but differ in data count as different. Smoke step 1 uses two different rows; an added step 5 imports an exact copy (→ `201`, the key counted once).

5. Import `[{sourceId:"copy-1", …}, {sourceId:"copy-1", …same row…}]` twice → first `201 {created: 1}`, then `201 {unchanged: 1}`; one record keyed `copy-1`.
