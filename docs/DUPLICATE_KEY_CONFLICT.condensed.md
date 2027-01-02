# Duplicate entity or column definition key — Condensed design (#1484)

**Issue:** [EnterpriseBT/portal-ai#1484](https://github.com/EnterpriseBT/portal-ai/issues/1484) · Bug · **small / condensed** (discovery + spec + plan + smoke in one doc).

**Why.** Creating an entity or a column definition with a key the organization already uses trips the org-unique index, and both create routes turn that into a `500 *_CREATE_FAILED`. The user sees "Internal server error" and no hint to pick another key. #1481 now fills keys in from labels, so this happens more often. The fix maps the unique violation to a `409` with a plain message in `apps/api`. `packages/core` gains a Help entry. `apps/web` needs no change: the dialogs already show a 4xx message.

**Sizing holds as condensed:** one new `ApiCode` (`COLUMN_DEFINITION_KEY_TAKEN`), an existing one reused, and no change to any request or response shape. The issue says the raw database text reaches the client, but it doesn't: since #687, `HttpService` answers every 500 with a fixed message (`http.service.ts:43`, `:67`). The real bug is the 500 itself.

## Current shape

| Piece | Location | Note |
|---|---|---|
| Entity create, inner catch | `apps/api/src/routes/connector-entity.router.ts:744–752` | any non-`ApiError` → `500 CONNECTOR_ENTITY_CREATE_FAILED`; outer catch `:796–809` does the same |
| Entity create OpenAPI | `connector-entity.router.ts:658–690` | no 409 listed |
| Column def create, inner catch | `apps/api/src/routes/column-definition.router.ts:497–505` | → `500 COLUMN_DEFINITION_CREATE_FAILED`; outer catch `:520–533` |
| Column def create OpenAPI | `column-definition.router.ts:403–424` | no 409 listed |
| Unique indexes | `connector-entities.table.ts:33`, `column-definitions.table.ts:70` | `(organization_id, key) WHERE deleted IS NULL`: a deleted row's key is free |
| Existing 409 for the entity index | `ApiCode.CONNECTOR_ENTITY_KEY_CONFLICT` (`api-codes.constants.ts:1028`); mapped in `api-endpoints.router.ts:600–620` and `tools/connector-entity-create.tool.ts:211–221` | the same constraint, already mapped to a 409 on two other paths |
| pg error unwrap | `apps/api/src/utils/pg-error.util.ts:17` (`unwrapPgError`) | the constraint name appears in `message`; `curated-view.service.ts:731–745` and `entity-tag.service.ts:75–82` match on it |
| #1480 holder lookup | `connector-entities.repository.ts:181` (`findKeysInUse`) | the org's live entities with given keys, with the connector's name |
| Other key writers | entity PATCH is label-only (`connector-entity.contract.ts:164`); column def key is immutable (`column-definition.router.ts:654`); layout-plan commit 409s via #1480; seeds upsert | only the two create routes have this gap |
| Web dialogs | `CreateConnectorEntityDialog.component.tsx:234`, `CreateColumnDefinitionDialog.component.tsx:402` → `FormAlert.component.tsx:13–27` | shows a 4xx message and its code. #1481's `KeyTaken` stories already expect `CONNECTOR_ENTITY_KEY_CONFLICT` / `COLUMN_DEFINITION_KEY_TAKEN` |
| Help | `packages/core/src/content/troubleshooting.util.ts:292` | the #1480 entry covers the commit path only |

## Decision — map the violation to a 409, no pre-check

**Options.** (A) Look the key up before the insert, then catch the unique violation for the race (curated views, entity tags). (B) Only catch the violation by constraint name. **Decision: B.** The index is the single source of truth, and B has no race and adds no query on the success path. Both codes are named for the key being taken, so no pre-check is needed to explain the refusal.

- **Shared helper:** add `isPgUniqueViolation(err, constraint)` to `pg-error.util.ts` (`23505` and the constraint name in the unwrapped message). Use it in both routes. Migrating the existing inline matchers is out of scope.
- **Entity: reuse `409 CONNECTOR_ENTITY_KEY_CONFLICT`**, the code this index already answers elsewhere and the one the story expects. After a violation, `findKeysInUse(org, [key])` names the holder, because the clashing entity is often on another connector: `The key "customers" is already used by an entity on the connector "CRM export". Choose another key.` If the holder is gone by then, the message is `Your organization already has an entity with the key "customers". Choose another key.` `details: { key, conflictingConnectorInstanceId?, conflictingConnectorName? }` follows the #1480 shape. Object names aren't sensitive.
- **Column definition: new `409 COLUMN_DEFINITION_KEY_TAKEN`** (the `UNIT_KEY_TAKEN` / `PERIOD_SET_KEY_TAKEN` family). Message: `Your organization already has a column definition with the key "customer_name". Choose another key.` `details: { key }`.
- OpenAPI: add a `409` response naming the code to both create blocks. Every other error keeps its 500.
- Web: no change. `FormAlert` renders the message and its code. Clearing the banner when the key is edited is #1498. It will see these two codes at the same dialogs, so this PR doesn't touch them.

## Plan — 1 slice

**Files:** edit `apps/api/src/utils/pg-error.util.ts`, `apps/api/src/constants/api-codes.constants.ts` (add `COLUMN_DEFINITION_KEY_TAKEN` with a doc comment), `apps/api/src/routes/connector-entity.router.ts`, `apps/api/src/routes/column-definition.router.ts` (the inner catch plus OpenAPI), `packages/core/src/content/troubleshooting.util.ts` (a new entry: symptom "Creating an entity or column definition says the key is already used". Cause: keys are unique in the organization, across every connector, and a deleted one's key is free again. Fix: choose another key, or find the holder by key in search. Aliases: "key already exists", "key taken"). New `release-notes/unreleased/1484-duplicate-key-conflict.md`.

**Tests.** The route tests use only pre-existing routes and string codes, so on the pre-fix source they fail on the status assertion (500 ≠ 409), not on compilation:
- `apps/api/src/__tests__/__integration__/routes/connector-entity.router.integration.test.ts`, in `POST /api/connector-entities`: a key held on another connector → 409, `code === "CONNECTOR_ENTITY_KEY_CONFLICT"`, the message names that connector, and no second row. A key held on the same connector → 409. A soft-deleted entity's key → 201.
- `apps/api/src/__tests__/__integration__/routes/column-definition.router.integration.test.ts`, in `POST /api/column-definitions`: a duplicate key → 409 `"COLUMN_DEFINITION_KEY_TAKEN"`. The same key in another org → 201.
- `apps/api/src/__tests__/utils/pg-error.util.test.ts`: `isPgUniqueViolation` for a raw error, a Drizzle-wrapped error, another constraint and another code. This is a new interface, so it isn't in the regression proof.
- `packages/core/src/__tests__/content/help-findability.test.ts`: "key already exists" finds the new entry.
- Run: `npm run test:integration -w @portalai/api -- --testPathPattern='connector-entity.router|column-definition.router'`, `npm run test:unit -w @portalai/api -- --testPathPattern=pg-error.util`, `npm run test:unit -w @portalai/core -- --testPathPattern='troubleshooting|help-findability'`, then `type-check`, `lint`, `lint:release-notes`.

## Smoke (manual, against your dev stack)

Walked in this worktree's stack, slot 1: web http://localhost:3010, API :3011. Branch `fix/1484-duplicate-key-conflict` (PR [#1521](https://github.com/EnterpriseBT/portal-ai/pull/1521)). No migration.

### Preflight

- [ ] `npm run worktree:up -- --e2e` in this worktree, then `npm run dev:agent`; `npm run -s worktree:check` prints http://localhost:3010
- [ ] Signed in to the `e2e-fixture` org with a user who may create connectors, entities and column definitions
- [ ] Two connectors in the org, called "A" and "B" below; connector A has an entity with key `customers` (create it if needed)
- [ ] A column definition with key `customer_name` exists (create it if needed)
- [ ] Reset between runs: delete any entity or column definition the steps created; the refusals write nothing

### §1 — Entity key taken

- [ ] On connector B, **Create entity** with key `customers` → the dialog shows "The key "customers" is already used by an entity on the connector "A". Choose another key." with the caption `(CONNECTOR_ENTITY_KEY_CONFLICT)`; connector B still has no `customers` entity
- [ ] On connector A itself, **Create entity** with key `customers` → the same refusal, naming connector A
- [ ] In that dialog, change the key to a free one (e.g. `customers_2`) and submit → the entity is created and appears on the connector. Whether the banner clears before the submit is #1498, not this check

### §2 — Column definition key taken

- [ ] **Create column definition** with key `customer_name` → the dialog shows "Your organization already has a column definition with the key "customer_name". Choose another key." with the caption `(COLUMN_DEFINITION_KEY_TAKEN)`; the Column Definitions list still has one `customer_name`

### §3 — Freed and foreign keys

- [ ] Delete connector A's `customers` entity, then on connector B **Create entity** with key `customers` → it is created
- [ ] Another organization can create an entity and a column definition with keys this org uses → both 201 — backend

### §4 — Docs

- [ ] Help → search "key already exists" → "Creating an entity or column definition says the key is already used" is listed, with its cause and fix
- [ ] Swagger at http://localhost:3011/api/docs lists a 409 on `POST /api/connector-entities` and `POST /api/column-definitions` — backend

### Regression proof

- [ ] Proof reviewed — backend

**Verdict: proven.** Base `origin/main`, merge base `221baf25`. Command: `npm run regression-proof -- --base origin/main`

| Test | Result |
|---|---|
| `apps/api/src/__tests__/__integration__/routes/column-definition.router.integration.test.ts` › Column Definition Router POST /api/column-definitions — a key already in use (#1484) answers 409 COLUMN_DEFINITION_KEY_TAKEN and writes nothing | caught |
| `apps/api/src/__tests__/__integration__/routes/connector-entity.router.integration.test.ts` › Connector Entity Router POST /api/connector-entities — a key already in use (#1484) answers 409 naming the connector that holds the key, and writes nothing | caught |
| `apps/api/src/__tests__/__integration__/routes/connector-entity.router.integration.test.ts` › Connector Entity Router POST /api/connector-entities — a key already in use (#1484) answers 409 when the key is held on the same connector | caught |
| `apps/api/src/__tests__/utils/pg-error.util.test.ts` › unwrapPgError (#449) reads code + message from a Drizzle-wrapped error (.cause) | could not load on old source |
| `apps/api/src/__tests__/utils/pg-error.util.test.ts` › unwrapPgError (#449) reads code from a raw (unwrapped) pg error | could not load on old source |
| `apps/api/src/__tests__/utils/pg-error.util.test.ts` › unwrapPgError (#449) returns undefined code when there is none | could not load on old source |
| `apps/api/src/__tests__/utils/pg-error.util.test.ts` › isPgUniqueViolation (#1484) matches a raw 23505 on the named constraint | could not load on old source |
| `apps/api/src/__tests__/utils/pg-error.util.test.ts` › isPgUniqueViolation (#1484) matches a Drizzle-wrapped 23505, by constraint_name or by message | could not load on old source |
| `apps/api/src/__tests__/utils/pg-error.util.test.ts` › isPgUniqueViolation (#1484) does not match another constraint | could not load on old source |
| `apps/api/src/__tests__/utils/pg-error.util.test.ts` › isPgUniqueViolation (#1484) does not match another code, or a non-pg error | could not load on old source |

112 other cases in these files passed on both sources.

`apps/api/src/__tests__/__integration__/routes/column-definition.router.integration.test.ts` › Column Definition Router POST /api/column-definitions — a key already in use (#1484) answers 409 COLUMN_DEFINITION_KEY_TAKEN and writes nothing, on the old source:

```text
Error: expect(received).toBe(expected) // Object.is equality

Expected: 409
Received: 500
    at Object.<anonymous> (apps/api/src/__tests__/__integration__/routes/column-definition.router.integration.test.ts:669:26)
    at processTicksAndRejections (node:internal/process/task_queues:103:5)
```

`apps/api/src/__tests__/__integration__/routes/connector-entity.router.integration.test.ts` › Connector Entity Router POST /api/connector-entities — a key already in use (#1484) answers 409 naming the connector that holds the key, and writes nothing, on the old source:

```text
Error: expect(received).toBe(expected) // Object.is equality

Expected: 409
Received: 500
    at Object.<anonymous> (apps/api/src/__tests__/__integration__/routes/connector-entity.router.integration.test.ts:939:26)
    at processTicksAndRejections (node:internal/process/task_queues:103:5)
```

`apps/api/src/__tests__/__integration__/routes/connector-entity.router.integration.test.ts` › Connector Entity Router POST /api/connector-entities — a key already in use (#1484) answers 409 when the key is held on the same connector, on the old source:

```text
Error: expect(received).toBe(expected) // Object.is equality

Expected: 409
Received: 500
    at Object.<anonymous> (apps/api/src/__tests__/__integration__/routes/connector-entity.router.integration.test.ts:978:26)
    at processTicksAndRejections (node:internal/process/task_queues:103:5)
```

`apps/api/src/__tests__/utils/pg-error.util.test.ts` › unwrapPgError (#449) reads code + message from a Drizzle-wrapped error (.cause), on the old source:

```text
  ● Test suite failed to run

    SyntaxError: The requested module '../../utils/pg-error.util.js' does not provide an export named 'isPgUniqueViolation'
```

`apps/api/src/__tests__/utils/pg-error.util.test.ts` › unwrapPgError (#449) reads code from a raw (unwrapped) pg error, on the old source:

```text
  ● Test suite failed to run

    SyntaxError: The requested module '../../utils/pg-error.util.js' does not provide an export named 'isPgUniqueViolation'
```

`apps/api/src/__tests__/utils/pg-error.util.test.ts` › unwrapPgError (#449) returns undefined code when there is none, on the old source:

```text
  ● Test suite failed to run

    SyntaxError: The requested module '../../utils/pg-error.util.js' does not provide an export named 'isPgUniqueViolation'
```

`apps/api/src/__tests__/utils/pg-error.util.test.ts` › isPgUniqueViolation (#1484) matches a raw 23505 on the named constraint, on the old source:

```text
  ● Test suite failed to run

    SyntaxError: The requested module '../../utils/pg-error.util.js' does not provide an export named 'isPgUniqueViolation'
```

`apps/api/src/__tests__/utils/pg-error.util.test.ts` › isPgUniqueViolation (#1484) matches a Drizzle-wrapped 23505, by constraint_name or by message, on the old source:

```text
  ● Test suite failed to run

    SyntaxError: The requested module '../../utils/pg-error.util.js' does not provide an export named 'isPgUniqueViolation'
```

`apps/api/src/__tests__/utils/pg-error.util.test.ts` › isPgUniqueViolation (#1484) does not match another constraint, on the old source:

```text
  ● Test suite failed to run

    SyntaxError: The requested module '../../utils/pg-error.util.js' does not provide an export named 'isPgUniqueViolation'
```

`apps/api/src/__tests__/utils/pg-error.util.test.ts` › isPgUniqueViolation (#1484) does not match another code, or a non-pg error, on the old source:

```text
  ● Test suite failed to run

    SyntaxError: The requested module '../../utils/pg-error.util.js' does not provide an export named 'isPgUniqueViolation'
```

### Sign-off

- [ ] Every section above verified
- [ ] <date + name> — confirmed against my own running stack

### Bug-filing template

Section: · Expected: · Got: · Repro: · Identifiers (org/connector/entity/column definition ids):

## Out of scope

- Clearing the key-taken banner when the key is edited (#1498), and moving the error onto the Key field.
- A live "key in use" hint while typing (#1481 / #1480 territory).
- Moving `api-endpoints.router.ts`, `curated-view.service.ts` and `entity-tag.service.ts` to the new helper.
- The outer catches logging an `ApiError` at error level. That is pre-existing and unrelated.

**Release note:** `kind: fix`. "Creating an entity or a column definition with a key your organization already uses now says the key is taken, instead of showing a server error."
