# Entity label and sheet entity keys — Spec

**Issue:** [EnterpriseBT/portal-ai#1480](https://github.com/EnterpriseBT/portal-ai/issues/1480) · Bug · full · **Discovery:** `docs/ENTITY_LABEL_AND_SHEET_KEYS.discovery.md`

This spec pins the contract for three behaviours:
- A new entity keeps the label the user typed, and no recommit or sync overwrites a label.
- Each sheet's entity option gets a key that is valid and free in the organization.
- A key clash names the other connector before anything is written.

## Key decisions

**Confirmed by the user (2026-12-30):** the decisions below as written, including the 400 → 409 status change, the workbook load waiting on the key lookup before picker options exist, and picker values becoming derived keys instead of sheet ids. The Storybook stories land as their own slice, gated on product's sign-off, before any web wiring.

1. **Where the label travels.** It goes on the draft commit request as `entityLabels` and rides in the draft job metadata. It is used only when an entity is inserted. The plan schema and the recommit body don't change.
2. **Labels are insert-only.** `upsertByKey` never writes `label` on its update branch, for every caller (demo seed included). Only `PATCH /api/connector-entities/:id` renames.
3. **Sheet option keys.** They are derived with `sourceFieldToNormalizedKey`, which gives a leading digit `f_` and a name with nothing usable `field`. The order:
   - the tab name's key, if it's free and not generic (`^sheet\d+$`);
   - else the workbook name plus the tab;
   - else `_2`, `_3`…, clipped to 58 characters.

   The workbook name is the name the workflow already commits the connector with. The sheet id (`sheetId()`) is unchanged. #1481 later swaps the derivation call for `labelToKey` in one line.
4. **`POST /api/connector-entities/keys-in-use`.**
   - It is org-scoped and returns connector names only, never records.
   - Anyone allowed `ConnectorInstanceAccessService.assertCanCreate` may call it, the same check as a draft commit that creates a connector.
   - It is not RBAC-narrowed per entity, because object names aren't sensitive.
5. **Clash refusal.** `CONNECTOR_ENTITY_KEY_IN_USE_BY_OTHER_CONNECTOR` becomes **409**, and its message names the connector by name. It is raised in two places:
   - before enqueue, by `POST /api/layout-plans/commit`;
   - in the commit transaction, by `upsertByKey`, which stays authoritative together with the partial unique index.

   The message is user-facing copy, and the web shows it as is.
6. **Failure mode.** The web lookup fails open: a failed `keys-in-use` call means "nothing taken". The server stays fail-closed, so the worst case is the 409, never a wrong write.
7. **Settled in discovery:**
   - A pending instance reused by a Sheets/Excel draft keeps any entities an earlier failed commit left, with their labels.
   - The Review step gets no new affordance.

## Scope

### In scope

- The core contracts: `entityLabels`, the `keys-in-use` request and response, and the draft job metadata field.
- The API: repository, commit service, draft prepare, the commit route's pre-enqueue check, and the new route with its `@openapi` block.
- The web:
  - sheet key derivation;
  - one shared key-availability hook that replaces the three broken `validateEntityKey` copies;
  - sending `entityLabels` from the file upload, Google Sheets and Excel workflows.
- Docs: a `troubleshooting.util.ts` entry and the release note.

### Out of scope

- Changing `sheetId()`, stored plans, or any existing entity's key or label.
- Recommit and sync carrying labels. They create no UI-named entity, and the re-edit picker is locked.
- #1481's shared derivation and the `NewEntityDialog` `slugify` replacement.
- #1484 (duplicate key 500 on `POST /api/connector-entities` and column definitions).

## Surface

### Core — `packages/core/src/contracts/connector-instance-layout-plans.contract.ts`

`LayoutPlanCommitDraftRequestBodySchema` (`:242`) gains one optional field inside its `.strict()` object:

```ts
entityLabels: z.record(z.string(), nameField("Label")).optional(),
```

The existing `superRefine` adds an issue at `["entityLabels", key]` for each key that is not some `plan.regions[].targetEntityDefinitionId`. Its message is `Label given for "<key>", which no region targets`. No other change.

### Core — `packages/core/src/models/job.model.ts`

The `kind: "draft"` member of `LayoutPlanCommitMetadataSchema` (`:363`) gains:

```ts
entityLabels: z.record(z.string(), z.string()).optional()
```

`recommit` is unchanged.

### Core — `packages/core/src/contracts/connector-entity.contract.ts`

```ts
export const CONNECTOR_ENTITY_KEYS_IN_USE_MAX = 500;
export const ConnectorEntityKeysInUseRequestBodySchema = z
  .object({
    keys: z.array(keyField()).min(1).max(CONNECTOR_ENTITY_KEYS_IN_USE_MAX),
    includeNumbered: z.boolean().optional(), // also report `<key>_<n>` (n ≥ 2)
  })
  .strict();
export const ConnectorEntityKeyInUseSchema = z.object({
  key: z.string(),
  connectorInstanceId: z.string(),
  connectorName: z.string(),
});
export const ConnectorEntityKeysInUseResponsePayloadSchema = z.object({
  inUse: z.array(ConnectorEntityKeyInUseSchema),
});
```

Each schema exports its `z.infer` type.

### API — `apps/api/src/db/repositories/connector-entities.repository.ts`

- **`upsertByKey(data, client)`** (`:278`):
  - The update branch sets only `updated` and `updatedBy`, never `label`.
  - The other-connector branch throws `ApiError(409, CONNECTOR_ENTITY_KEY_IN_USE_BY_OTHER_CONNECTOR, keyInUseMessage(key, name), { conflictingConnectorInstanceId, conflictingConnectorName })`. The connector name is read from `connector_instances`.
- **New `findKeysInUse(organizationId, keys, { includeNumbered }, client = db)`** returns `{ key, connectorInstanceId, connectorName }[]`.
  - It covers live entities (`deleted IS NULL`) in the org, joined to their connector instance.
  - A row matches on `key = ANY(keys)`. With `includeNumbered`, a key equal to `<requested>_<digits>` also matches; it is filtered in SQL by prefix `LIKE` and in code by `/^<requested>_\d+$/`.
  - The keys list is bound as a `sql.join` VALUES list, never a JS array (drizzle won't bind one).
- **New exported `keyInUseMessage(key: string, connectorName: string)`** returns: `The key "${key}" is already used by the connector "${connectorName}". Pick another entity for this region, or create a new one.`

### API — `apps/api/src/services/layout-plan-commit.service.ts`

- **`commit(connectorInstanceId, planId, organizationId, userId, body: { workbook; entityLabels?: Record<string, string> }, syncOptions)`**: the per-target upsert (`:317-333`) passes `label: body.entityLabels?.[targetId] ?? targetId`.
- **New `static async assertTargetKeysAvailable(plan: LayoutPlan, organizationId: string, ownConnectorInstanceId: string | null)`**:
  - It collects the plan's distinct `targetEntityDefinitionId`s and calls `findKeysInUse` without numbered matches.
  - It throws on the first row whose `connectorInstanceId !== ownConnectorInstanceId`. The error is the same 409 code with the same message and details.

### API — `apps/api/src/services/layout-plan-draft.service.ts`

`prepareDraftCommit` (`:132`) copies `body.entityLabels` into the `draft` metadata (`:260-270`). `runCommitDraft` (`:283`) passes `metadata.entityLabels` to `commit` (`:312`).

### API — `apps/api/src/routes/layout-plans.router.ts` `POST /commit`

After `assertSourceAccessible` and the create check (`:205-211`), and before `prepareDraftCommit`, the route runs `assertTargetKeysAvailable(plan, organizationId, parsed.data.connectorInstanceId ?? null)` when the plan parses. So a clash is a synchronous 409, and nothing has been written. The `@openapi` block adds the 409 and `entityLabels`.

### API — `apps/api/src/routes/connector-entity.router.ts`

New `POST /api/connector-entities/keys-in-use`, registered before the `/:id` routes:
- It parses the body (a bad body is a 400 `CONNECTOR_ENTITY_INVALID_PAYLOAD` via `invalidPayload`) and calls `ConnectorInstanceAccessService.assertCanCreate(req.application!.metadata)`.
- It returns `200 { payload: { inUse } }` through the router's usual success helper, with an `@openapi` block.
- It never returns entity ids or records.

### Web — `apps/web/src/api/connector-entities.api.ts`

New `keysInUse: () => useAuthMutation<ConnectorEntityKeysInUseResponsePayload, ConnectorEntityKeysInUseRequestBody>({ url: \`${CONNECTOR_ENTITIES_URL}/keys-in-use\`, method: "POST" })`. It is a read, but a POST because a 500-key list doesn't fit a URL. It invalidates nothing.

### Web — `apps/web/src/workflows/FileUploadConnector/utils/layout-plan-mapping.util.ts`

- `entityOptionsFromWorkbook(workbook, opts?: { workbookName?: string; takenKeys?: ReadonlySet<string> })` returns `{ value: <sheet entity key>, label: sheet.name, source: "staged" }` per sheet, in sheet order.
  - With no `opts`, it still derives keys, with nothing taken and no workbook name.
  - No two sheets in one workbook get the same key.
- New `sheetEntityKeyCandidates(workbook, workbookName?)` returns the base keys to ask `keys-in-use` about, with `includeNumbered: true`: each tab's key and its workbook-plus-tab key.
- New `entityLabelsForRegions(drafts, options)` returns `Record<key, label>` for every distinct non-null `targetEntityDefinitionId` whose option is staged. DB-backed options are skipped, since their entity exists.
- `mergeStagedEntityOptions`: unchanged logic, now deduping on the derived keys. Its doc comment is updated.
- Derivation goes through one local `entityKeyFrom(name)` wrapping `sourceFieldToNormalizedKey` from `@portalai/core/contracts`, which is the line #1481 swaps.

### Web — new shared hook `apps/web/src/workflows/_shared/spreadsheet/use-entity-key-availability.util.ts`

`useEntityKeyAvailability()` returns two functions:
- `loadTakenKeys(candidates: string[]): Promise<ReadonlySet<string>>`. It resolves to an empty set on any failure.
- `validateEntityKey(key): Promise<{ ok: true } | { ok: false; ownedBy?: string }>`. It sends one `keys-in-use` call for `[key]` and puts `connectorName` into `ownedBy`.

It replaces the three inline `validateEntityKey` copies (`FileUploadConnectorWorkflow.component.tsx:707-722`, `GoogleSheetsConnectorWorkflow.component.tsx:326-338`, `MicrosoftExcelConnectorWorkflow.component.tsx:337-349`).

### Web — the three workflows

- When the workbook loads, each container awaits `loadTakenKeys(sheetEntityKeyCandidates(workbook, name))` before it exposes options. `name` is `deriveConnectorInstanceName(files)`, `spreadsheetTitleRef` or `workbookTitleRef`, as the commit already uses.
- It holds the set in state and builds options with `entityOptionsFromWorkbook(workbook, { workbookName, takenKeys })`.
- The commit body adds `entityLabels: entityLabelsForRegions(regions, entityOptions)`.
- `NewEntityDialog` is unchanged. Its existing copy, `Key is already used by <connector name> in this org.`, now actually appears.

### Docs

- **`packages/core/src/content/troubleshooting.util.ts`**, one entry:
  - Symptom: "Commit says an entity key is already used by another connector."
  - Cause: entity keys are unique in the organization.
  - Fix: in the regions step, pick another entity for the region or create a new one with a different key.
  - No role names.
- **`release-notes/unreleased/1480-entity-label-and-sheet-keys.md`**, `kind: fix`: "A new entity created while importing a spreadsheet keeps the name you typed, and a second spreadsheet whose tab names match an earlier one now imports without a key clash."

### Storybook sign-off (its own slice; product signs off before any web wiring)

The visible changes are copy and option values, not new components:
- `apps/web/src/workflows/FileUploadConnector/stories/FileUploadReviewStep.stories.tsx` gets a new `KeyInUseByOtherConnector` story: the Review step's `FormAlert` with the 409 message naming a connector.
- New `apps/web/src/modules/RegionEditor/stories/NewEntityDialog.stories.tsx` has a `KeyInUseByOtherConnector` story. It is the dialog's existing error state with a `validateKey` that reports `ownedBy`, which no story shows today.
- `apps/web/src/workflows/FileUploadConnector/stories/FileUploadRegionDrawingStep.stories.tsx` gets a story whose picker lists a workbook's tabs, including a taken "Sheet1" and a "Q3-Sales". The options read as tab names, and their derived keys appear where the picker shows a key.

Acceptance: product signs off these three stories.

## Migration

None. No schema change: the partial unique index `connector_entities_org_key_unique` already enforces uniqueness.

## Seed

None. `demo-seed.service.ts:601` keeps calling `upsertByKey`. A re-seed no longer rewrites existing labels, which is accepted.

## TDD test plan

Run per package: `cd apps/api && npm run test:unit -- --testPathPattern <file>` / `npm run test:integration -- --testPathPattern <file>`, and `cd apps/web && npm run test:unit -- --testPathPattern <file>`; same for `packages/core`. Cases marked **(R)** are the regression-proof set. Each goes through an interface that exists before the fix and fails there on an assertion.

### Core — `packages/core/src/__tests__/contracts/connector-instance-layout-plans.contract.test.ts` (new file)

- C1: `entityLabels` for a targeted key parses.
- C2: a label over `NAME_MAX_LENGTH` is refused at `["entityLabels", key]`.
- C3: a key no region targets is refused.
- C4: an empty label is refused.

### Core — `packages/core/src/__tests__/contracts/connector-entity.contract.test.ts`

- C5: `keys-in-use` refuses an empty list, more than 500 keys, a key breaking the key pattern, and an unknown field.

### API integration — `apps/api/src/__tests__/__integration__/db/repositories/connector-entities.repository.integration.test.ts`

- A1 **(R)**: `upsertByKey` on a row the same connector owns, with a different label, keeps the stored label.
- A2 **(R)**: the other-connector clash is a 409 whose message contains the connector's **name** and not its id; `details.conflictingConnectorInstanceId` is kept.
- A3: `findKeysInUse` returns exact matches with the connector name.
- A4: `findKeysInUse` returns `<key>_<n>` only with `includeNumbered`, and never `<key>_x` or `<key>x`.
- A5: `findKeysInUse` ignores soft-deleted entities and other orgs.

### API integration — `apps/api/src/__tests__/__integration__/routes/layout-plans.router.integration.test.ts`

- A6 **(R)**: a draft commit with `entityLabels: { contacts: "Header only contacts" }` returns 202. After the job, the entity is `key: contacts`, `label: "Header only contacts"`.
- A7 **(R)**: PATCH the label, then recommit (`runRecommit`). The label stays, and the key is unchanged.
- A8: a commit target with no label falls back to the key.
- A9 **(R)**: a draft commit whose target key belongs to another connector returns a synchronous 409 naming that connector. No new `connector_instances` or plan row exists afterwards.
- A10: an existing-instance draft (`connectorInstanceId`) whose own entities hold the keys is not refused, and their labels are kept (settled question 4).

### API integration — `apps/api/src/__tests__/__integration__/routes/connector-entity.router.integration.test.ts`

- A11: `keys-in-use` returns in-use keys with connector names, scoped to the caller's org.
- A12: `keys-in-use` refuses a caller without connector-create permission (403).
- A13: `keys-in-use` returns 400 on a malformed body.
- A14: the response carries no entity id or record field.

### API unit — `apps/api/src/__tests__/services/layout-plan-commit.read-targets.test.ts` (or a sibling)

- A15: `assertTargetKeysAvailable` passes when the owner is the same connector, and throws for another connector.

### Web — `apps/web/src/workflows/FileUploadConnector/__tests__/layout-plan-mapping.util.test.ts`

- W1 **(R)**: `entityOptionsFromWorkbook(wb)` for a tab "Q3-Sales" gives a value matching `^[a-z][a-z0-9_]*$`, at most 58 characters, with label "Q3-Sales". Today the value is the sheet id.
- W2 **(R)**: for tabs "2024" and "!!!", the values are `f_2024` and `field` (pattern-valid).
- W3: a taken tab key falls to workbook plus tab, and a taken workbook plus tab falls to `_2`, then `_3`.
- W4: a generic `Sheet1` goes straight to workbook plus tab.
- W5: two tabs that normalize alike in one workbook get distinct keys.
- W6: a 58-character base plus a suffix stays at most 58 characters.
- W7: `sheetEntityKeyCandidates` lists each tab key and each workbook-plus-tab key.
- W8: `entityLabelsForRegions` maps staged targets to labels and skips DB options and null targets.
- The existing `entityOptionsFromWorkbook` and `mergeStagedEntityOptions` cases are updated from sheet-id values to derived keys.

### Web — `apps/web/src/workflows/_shared/spreadsheet/__tests__/use-entity-key-availability.util.test.ts`

- W9: `validateEntityKey` reports `ownedBy` with the connector name when the key is in use, and `ok` when free.
- W10: `loadTakenKeys` resolves to an empty set when the call fails.

Totals ≈ 25 cases; the regression-proof set is A1, A2, A6, A7, A9, W1, W2.

## Acceptance criteria

- [ ] Creating an entity in the region editor with label "Header only contacts" and key `smoke_1458_header_only` lists it as **Header only contacts** after commit: on the entities list, the entity page and in the agent's station context.
- [ ] A sheet entity is created with the tab's name as its label.
- [ ] Renaming an entity, then recommitting or syncing its connector, keeps the new name and the key.
- [ ] A second Google Sheets or Excel connector whose first tab is "Sheet1" commits without a clash. Its entity's key is valid and differs from the first connector's.
- [ ] Every sheet entity key a new import proposes matches `^[a-z][a-z0-9_]*$` and is at most 58 characters, including for tabs named "Q3-Sales" or "2024".
- [ ] Typing a key another connector already uses in "+ Create new entity" shows "Key is already used by *connector name* in this org." before Commit.
- [ ] A commit that still clashes is refused before anything is created, with a message naming the connector by name (no id).
- [ ] Existing entities' keys and stored plans are unchanged by the deploy.
- [ ] Product has signed off the three Storybook stories under *Storybook sign-off*.

## Risks & rollback

- **Picker values change** from sheet ids to derived keys. Anything that assumed `targetEntityDefinitionId === sheet.id` breaks; the survey found none (`region.sheetId` addresses tabs). Detected by the workflow and review tests. Rollback: revert the web slice. API changes stand alone.
- **Insert-only labels** stop demo re-seeds from renaming entities. That is accepted (demo orgs are seeded fresh).
- **400 → 409**: only the web reads this code, and it shows the message as is.
- **`keys-in-use` cost:** one indexed query on `(organization_id, key)` per workbook load and per dialog submit. The input is capped at 500 keys.
- **Fail modes:** the web fails open, the server fails closed. The worst case is a 409 at Commit, never a duplicate or a wrong write.

## Files touched

- Edit:
  - `packages/core/src/contracts/connector-instance-layout-plans.contract.ts`
  - `packages/core/src/contracts/connector-entity.contract.ts`
  - `packages/core/src/models/job.model.ts`
  - `packages/core/src/content/troubleshooting.util.ts`
  - `apps/api/src/db/repositories/connector-entities.repository.ts`
  - `apps/api/src/services/layout-plan-commit.service.ts`
  - `apps/api/src/services/layout-plan-draft.service.ts`
  - `apps/api/src/routes/layout-plans.router.ts`
  - `apps/api/src/routes/connector-entity.router.ts`
  - `apps/web/src/api/connector-entities.api.ts`
  - `apps/web/src/workflows/FileUploadConnector/utils/layout-plan-mapping.util.ts`
  - `apps/web/src/workflows/{FileUploadConnector/FileUploadConnectorWorkflow,GoogleSheetsConnector/GoogleSheetsConnectorWorkflow,MicrosoftExcelConnector/MicrosoftExcelConnectorWorkflow}.component.tsx`
- New:
  - `apps/web/src/workflows/_shared/spreadsheet/use-entity-key-availability.util.ts`
  - `release-notes/unreleased/1480-entity-label-and-sheet-keys.md`
- Tests: the files named in the TDD test plan.
- Stories: the three named under Storybook sign-off.

## Next step

`docs/ENTITY_LABEL_AND_SHEET_KEYS.plan.md` sequences this in seven slices on `fix/1480-entity-label-and-sheet-keys`:
1. insert-only labels;
2. the clash 409 naming the connector;
3. `entityLabels` end to end through the API;
4. the pre-enqueue check, `findKeysInUse` and `keys-in-use`;
5. the three Storybook stories, gated on product's sign-off;
6. the web's shared availability hook;
7. web key derivation, sending labels, and the troubleshooting entry.
