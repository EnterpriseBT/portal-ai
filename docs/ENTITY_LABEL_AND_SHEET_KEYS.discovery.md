# Entity label and sheet entity keys — Discovery

**Issue:** [EnterpriseBT/portal-ai#1480](https://github.com/EnterpriseBT/portal-ai/issues/1480) · Bug · full

**Why this exists.** Two bugs in the spreadsheet import, both visible on the first import most users make.

1. **The label is lost.** A user creates an entity in the region editor and types a label, but the entity is stored with its key as the label. The label lives only in the workflow's `stagedEntities` state. The commit request has no field for it, and the commit service writes `label: targetId`.
   - The survey found this is worse than the issue says. `upsertByKey` writes `label` onto the existing row too, so every recommit and every Google Sheets or Excel sync resets the label back to the key. That undoes a rename the user made on the entity page.
2. **Sheet entity keys clash.** A sheet's picker option uses the server's sheet id (`sheet_0_sheet1`) as the entity key. Entity keys are unique per organization, so a second spreadsheet whose first tab is "Sheet1" can't commit. The refusal names a raw connector id, and the Review step offers no way out.
   - The editor has a pre-check that was meant to catch this. It compares the key against the search result's `value`, which is the entity's id, so it never matches.

This is the fix that keeps the label a user typed, and gives each sheet entity a key that's free in the organization before the user ever reaches Commit.

## The current shape

### The label path

| Piece | Location | Note |
|---|---|---|
| Staged entities | `FileUploadConnectorWorkflow.component.tsx:477-488`, `GoogleSheetsConnectorWorkflow.component.tsx:119-131`, `MicrosoftExcelConnectorWorkflow.component.tsx:121-131` | `EntityOption[]` `{value: key, label, source: "staged"}`; `handleCreateEntity` is the same code three times |
| Create dialog | `apps/web/src/modules/RegionEditor/NewEntityDialog.component.tsx:43-55,112-120,160` | local `slugify` builds the key from the label until the user edits the key; returns `onSubmit(key, label)` |
| Dialog caller | `RegionConfigurationPanel.component.tsx:268-271,965-979` | `existingKeys` = picker values (includes sheet ids); sets `targetEntityLabel` on the region draft |
| Label dropped | `layout-plan-mapping.util.ts:862-870` (`draftsToRegions`) | the plan region carries only `targetEntityDefinitionId` (`spreadsheet-parsing/src/plan/region.schema.ts:139`) |
| Draft commit body | `connector-instance-layout-plans.contract.ts:242-272` | strict: `connectorDefinitionId`, `name: nameField()`, `plan`, one source id; no labels. The comment at `:248-250` already says plan text "becomes the new entities' labels" |
| Draft job | `layout-plan-draft.service.ts:132` (`prepareDraftCommit`), `:260-270` (metadata `kind: "draft"` carries `plan`), `:283-312` (`runCommitDraft` → `commit`) | the plan travels in the job metadata |
| Recommit | `connector-instance-layout-plans.router.ts:600-618` → `prepareRecommit` (`:477`) → `runRecommit` (`:554-576`) | body `CommitLayoutPlanRequestBodySchema` (`contract.ts:91-106`) carries only the source |
| Sync | `google-sheets.adapter.ts:137`, `microsoft-excel.adapter.ts:140` | replay the stored plan through `commit()` |
| The write | `layout-plan-commit.service.ts:317-333` | `upsertByKey({key: targetId, label: targetId, …})` per target |
| Label overwrite | `connector-entities.repository.ts:310-318` | same-connector match updates `label: data.label`, so the label goes back to the key on every recommit and sync |
| Other callers | `demo-seed.service.ts:601` (`upsertByKey`, label from the seed definition); `connector-entity.router.ts:632`, `connector-entity-create.tool.ts:171-204` (create with their own label) | |
| Labels already read back | `layout-plan-commit.service.ts:427-438` | replay warnings are re-labelled from stored entity labels, which today are keys |

### The sheet key path

| Piece | Location | Note |
|---|---|---|
| Sheet id | `apps/api/src/utils/workbook-preview.util.ts:36-40` (`sheetId`) | `` `sheet_${index}_${slug}` ``; the slug only lowercases and turns whitespace into `_`, so "Q3-Sales" gives `sheet_0_q3-sales`, which fails the key pattern `^[a-z][a-z0-9_]*$` (`connector-entity.model.ts:18`) |
| Minted by | `file-upload-session.service.ts:166,187`; `google-sheets-connector.service.ts:240,364`; `microsoft-excel-connector.service.ts:336,546,662` | it addresses tabs in stored plans (`region.sheetId`), so it must not change |
| Picker options | `layout-plan-mapping.util.ts:967-976` (`entityOptionsFromWorkbook`) | `{value: sheet.id, label: sheet.name}`, merged with staged extras by `mergeStagedEntityOptions` (`:985-992`); all three workflows (`FileUpload :682-690`, `GoogleSheets :339-347`, `Excel :350-358`) |
| Default target | `use-spreadsheet-workflow.util.ts:580-596` | a drawn region starts with `targetEntityDefinitionId: null`; the user picks the tab's option, and nothing assigns it automatically. Interpret copies the hint's target as is (`detect-regions.ts:24`) |
| Uniqueness | `connector-entities.table.ts:33-34`, `drizzle/0043_connector_entities_org_unique_key.sql:17` | partial unique index `(organization_id, key) WHERE deleted IS NULL` |
| Refusal | `connector-entities.repository.ts:302-308` | the only place `CONNECTOR_ENTITY_KEY_IN_USE_BY_OTHER_CONNECTOR` is thrown: HTTP 400, message names `existing.connectorInstanceId`, details `{conflictingConnectorInstanceId}` |
| Broken pre-check | `FileUploadConnectorWorkflow.component.tsx:707-722` (and `GoogleSheets :326-338`, `Excel :337-349`); `use-binding-editor-resolvers.util.ts:83`; `connector-entities.api.ts:33-36` | `validateEntityKey` matches `String(r.value) === key`, but `sdk.connectorEntities.search()` maps `value: entity.id`. It never fires, and only the dialog test (which mocks `validateKey`) covers it |
| Org entity lookup | `connector-entity.router.ts:135-200` (`GET /api/connector-entities`, substring `search`, RBAC-narrowed at `:186-188`); `connector-entities.repository.ts:147` (`findByOrganizationAndKey`) | no exact-key, org-wide availability check exists |
| How errors show | `use-spreadsheet-workflow.util.ts:156-164,752-758` → `FormAlert` (`FormAlert.component.tsx:13-27`) above Review | Review offers "Back to regions" (`ReviewStep.component.tsx:565-572`) but no rekeying; Sheets/Excel navigate away on the 202, so a job failure shows on the connector page |
| Re-edit | `EditLayoutPlan.view.tsx:420,606-617,70-82`; catalog from `connector-instance-layout-plans.service.ts:355-366` | picker locked (`entityAssociationLocked`), keys come from the stored plan and the entity catalog; the view creates no new entity, but a recommit commits whatever keys the stored plan targets, so the recommit route checks them too (corrected in review) |

### Tests to build on

- API: `__integration__/routes/layout-plans.router.integration.test.ts` covers draft commit (`:649`), recommit (`:949`), `runRecommit` called directly (`:1877`) and duplicate targets (`:1899`). `__integration__/db/repositories/connector-entities.repository.integration.test.ts:320-360` covers the upsert, including the key-in-use throw (`:338-351`). No test checks an entity's label after a commit.
- Web: `layout-plan-mapping.util.test.ts:877-906` (`entityOptionsFromWorkbook`, `mergeStagedEntityOptions`), `NewEntityDialog.test.tsx:106-200` (`validateKey`), and the three `*ConnectorWorkflow.test.tsx`, none of which cover `validateEntityKey` or `stagedEntities`.

## The design space

### Decision 1 — Where the typed label travels and is stored

- **A. A label map on the draft commit request.** `entityLabels: Record<key, nameField>`, optional, bounded to the plan's targets. It rides in the draft job metadata next to `plan` and is used only when an entity is inserted. It is stored on the entity, nowhere else.
- **B. A label on the plan region** (`targetEntityLabel` in `LayoutPlanSchema`). It is stored in the plan, so recommit and sync have it for free.
- **C. Pre-create entities** in `prepareDraftCommit` with their labels. The commit then only finds them.

| | A | B | C |
|---|---|---|---|
| Contract change | one optional field in core | `spreadsheet-parsing` schema plus a core text limit | none |
| Stale copy | none | the plan holds a label that drifts after a rename | none |
| Rollback | nothing extra | nothing extra | `rollbackFailedDraftCommit` must also delete entities |
| Covers recommit/sync | not needed: they create no entity from the UI | yes | no |

**Lean: A**, together with **label only on insert**: `upsertByKey` stops writing `label` on the update branch. A label is the user's once the entity exists, and only PATCH renames it.
- A keeps the entity row as the one place the label lives. Recommit and sync never create a UI-named entity, since the re-edit picker is locked.
- A target with no label in the map falls back to its key, as today. That covers API callers that don't send labels.
- The web fills the map from `stagedEntities` and from the sheet options' labels, which are the tab names. So a sheet entity is created as "Sheet1", not `sheet1`.

### Decision 2 — Unique keys for sheet entities

The sheet id stays as it is, because stored plans address tabs by it. Only the picker option's **value** (the entity key) changes for new sheet options. Existing entities keep their keys: stored plans carry their `targetEntityDefinitionId`, and recommit, sync and re-edit read those.

- **A. Check and bump on the web.** Derive a key from the tab name. Ask the API which candidate keys are taken in the organization. Then step to a free one: the tab name alone, then the workbook name plus the tab, then a numeric suffix.
- **B. A connector-scoped prefix.** Always `<workbook>_<tab>`. Still clashes on a re-upload of the same file, so it needs A's check anyway.
- **C. Bump on the server at commit.** The server rewrites clashing targets. The user never sees the final key before Commit, and the server would have to rewrite the plan and any reference bindings that point at the key.

| | A | B | C |
|---|---|---|---|
| Readable keys | `sheet1` when free, `q3_forecast_sheet1` when not | always long | depends |
| Key known before Commit | yes | yes, but can still clash | no |
| Needs an availability API | yes | yes | no |
| Touches stored plans | no | no | yes |

**Lean: A.**
- The key derivation is `sourceFieldToNormalizedKey` (`packages/spreadsheet-parsing/src/plan/normalized-key.ts:42`, re-exported from `@portalai/core/contracts` at `spreadsheet-parsing.contract.ts:168`). It always satisfies `^[a-z][a-z0-9_]*$` and is at most 58 characters (`DERIVED_KEY_MAX_LENGTH`). A leading digit gets `f_`, and a name with no usable characters gives `field`. That also fixes today's `sheet_0_q3-sales`.
- A numeric suffix is added after clipping, so the base is clipped to leave room for it and the result stays at most 58 characters.
- Keys are settled once, when the workbook loads. They then stay fixed for the session, so a re-interpret (which sends them back as hints) keeps them.
- The availability check is new: `POST /api/connector-entities/keys-in-use` with `{keys: string[]}` (bounded, e.g. 200). It returns the taken keys with their connector id and name, across the whole organization, not RBAC-narrowed. Object names aren't sensitive, and it returns no records.
- The same endpoint fixes `validateEntityKey`. It replaces the search-based check in all three workflows, moved into the shared `useBindingEditorResolvers` or a sibling hook so it lives in one place.

### Decision 3 — What the user sees on a clash

A clash can still happen: another user takes the key between the check and the commit, or the user types a taken key by hand.

- **Editor.** The dialog's existing "already used by *connector name*" error (which works once Decision 2 fixes the lookup).
- **Server, before enqueue.** `prepareDraftCommit` checks the plan's new targets against other connectors' keys. It refuses with a 409 `CONNECTOR_ENTITY_KEY_IN_USE_BY_OTHER_CONNECTOR` that names the connector by **name**, so file upload's Review shows it and Sheets/Excel don't navigate away into a failed job.
- **Commit transaction.** `upsertByKey` keeps the authoritative refusal, its message switched from the id to the connector's name (`details` keep the id).
- **Review step.** The Review step's `FormAlert` adds a "Back to regions" pointer for this code. Rekeying stays in the draw step's picker and "+ Create new entity".

**Lean: all four.** The 400 → 409 change is right for a conflict. The web maps the code to plain copy naming the connector.

### Decision 4 — Re-commit stability

Recommit and sync replay the stored plan, so their keys are the stored `targetEntityDefinitionId`s. Re-edit keeps the stored keys (the picker is locked). Only a new draft computes new keys.

**Lean: no change.** A test pins that a recommit keeps both the key and a renamed label.

## Tradeoff comparison

|  | D1: label map + insert-only label | D2: check and bump | D3: name the connector, refuse before enqueue | D4: stored keys |
|---|---|---|---|---|
| Spread to spec | Yes (core contract) | Yes (new endpoint) | Yes (error code status, copy) | Test only |
| Packages | core, api, web | core, api, web | api, web | api |

## Recommendation

1. Add an optional `entityLabels: Record<string, string>` to `LayoutPlanCommitDraftRequestBodySchema`.
   - Validation: keys are among the plan's targets, values are `nameField("Label")`, at most one entry per target. The check goes in the existing `superRefine`.
   - The labels ride in the draft job metadata.
2. `LayoutPlanCommitService.commit` takes an optional `labels` map. It inserts a new entity with `labels.get(targetId) ?? targetId`.
3. `upsertByKey` no longer writes `label` when the row exists, so recommits, syncs and demo re-seeds keep the current label.
4. The three workflows send `entityLabels` from `stagedEntities` plus the sheet options' labels. Extract the duplicated `handleCreateEntity` and `validateEntityKey` into the shared spreadsheet hooks.
5. `entityOptionsFromWorkbook` takes the taken keys and the workbook name. Keys are derived with `sourceFieldToNormalizedKey`, so #1481's later switch to `labelToKey` is a one-line change at rebase. Each tab's key is chosen in this order:
   - the tab name's key, if it's free and not generic (`sheet\d+`);
   - otherwise the workbook name plus the tab;
   - then `_2`, `_3`…, with the base clipped so the key stays at most 58 characters.

   The label is the tab name. `mergeStagedEntityOptions` dedupes on those keys.
6. Add `POST /api/connector-entities/keys-in-use`.
   - It is org-scoped, has bounded input, and returns `{key, connectorInstanceId, connectorName}[]`: names only, never records.
   - Anyone who may create a connector may call it (the same permission the draft commit route needs).
   - The workflows call it once per workbook load and from `validateEntityKey`.
7. Add a pre-enqueue check in `prepareDraftCommit` against other connectors' keys. Make `CONNECTOR_ENTITY_KEY_IN_USE_BY_OTHER_CONNECTOR` a 409 whose message names the connector, and map that code to readable copy in the web.
8. Docs and notes:
   - a `troubleshooting.util.ts` entry for "this key is already used by another connector";
   - a `kind: fix` release note;
   - Swagger for the new endpoint.
9. Regression proof (`npm run regression-proof` at /smoke): each test must fail on the pre-fix source, on an assertion, through an interface that exists there.
   - "A recommit keeps a renamed label": PATCH the label, then recommit through the existing route. Fails today: the label is reset to the key.
   - "A draft commit with `entityLabels` stores the label": the strict schema rejects the field today, so the 202 assertion fails.
   - "The refusal names the connector": calls `upsertByKey` directly.
   - "`entityOptionsFromWorkbook` gives a valid key, not the sheet id, when the tab's key is taken": today it returns `sheet_0_…`.
   - "`validateEntityKey` reports a clash": render the workflow with a mocked SDK.

## Settled questions

Confirmed with the user on review of this discovery; each is now a decision.

1. **Key preference order.** The tab name's key comes first when it's free and isn't generic (`sheet\d+`). Otherwise the workbook name plus the tab, then a numeric suffix (Recommendation 5).
2. **Demo seed relabels.** The demo seed doesn't rely on `upsertByKey` updating a label: demo orgs are seeded fresh, and a label is the user's once created. Insert-only labels apply to every caller (Recommendation 3).
3. **Who may call `keys-in-use`.** The endpoint is in scope, open to anyone who may create a connector, and returns connector names only (Recommendation 6).
4. **Pending-instance path.** On the Sheets/Excel draft path that reuses an existing pending instance (`isExistingInstance`), entities left by an earlier failed commit belong to the same connector. They are reused and keep their labels. Accepted, and a test covers it.
5. **Review step affordance.** No dedicated affordance. Copy that names the connector and says to pick or create another entity is enough, since the draw step already has the tools.

## Enterprise-scale considerations

- **Concurrency & correctness.** The web check is advisory. The pre-enqueue check and `upsertByKey`'s in-transaction refusal, backed by the partial unique index, stay authoritative. Two users importing "Sheet1" at once: one wins, the other gets the 409 naming the connector. Lean: no lock beyond the unique index.
- **Accuracy & auditability.** N/A because labels and keys aren't billing or compliance data; `updated`/`updatedBy` no longer change on a recommit that only re-ran the label write.
- **Failure modes.** If `keys-in-use` fails, the editor falls back to the tab-derived key and the server refusal still protects the commit. Fail-open is safe here, because the server stays fail-closed.
- **Scale & unbounded growth.** `keys-in-use` input is bounded, and it is one indexed query on `(organization_id, key)`. The `entityLabels` size is bounded by the plan's targets.
- **Multi-tenancy.** Keys are checked only within the caller's organization. The endpoint can't probe another org.
- **Contract stability.** `entityLabels` is optional, so older clients still commit. The status 400 → 409 change is the one breaking bit; only the web reads this code.
- **Data lifecycle.** N/A because no retention or windows are involved; soft-deleted entities free their keys (the index is partial).

## What this doesn't decide

- **#1481's shared label-to-key derivation.** #1481 ("Generate the key from the label as the user types…") replaces `NewEntityDialog`'s `slugify` with one shared derivation. The two tickets touch in two places:
  - #1480's sheet-key helper (Recommendation 5) is a label-to-key derivation. #1481's discovery chose `labelToKey` in core and keeps `sourceFieldToNormalizedKey` unchanged. #1480 therefore builds on `sourceFieldToNormalizedKey`; both give a leading digit `f_`. #1481 switches the helper's one call at rebase, and the uniqueness stepping stays in #1480's code.
  - Both edit around `NewEntityDialog`: #1480 changes its caller's `existingKeys` and the `validateKey` it receives, while #1481 changes the dialog's derivation.

  **Recommend landing #1480 first.** It is a bug fix with a narrower contract change, and #1481's audit then sees the corrected dialog wiring.
- **Renaming existing entities' keys, or rewriting stored plans.** Out of scope: keys are stable identifiers, and nothing about this bug needs them changed.
- **Exact-key search on `GET /api/connector-entities`.** That list is RBAC-narrowed by design. The availability check is a different question and gets its own endpoint.
- **The sheet id format (`sheetId()`).** Stored plans depend on it. Only the entity key stops borrowing it.
- **The POST /connector-entities duplicate key returning a 500** (`connector-entity.router.ts:633-641`). That is its own bug, [#1484](https://github.com/EnterpriseBT/portal-ai/issues/1484), which also covers column definitions.

## Next step

`/spec 1480` writes `docs/ENTITY_LABEL_AND_SHEET_KEYS.spec.md`: the `entityLabels` field, the `keys-in-use` endpoint, the 409 and its copy, and the acceptance criteria from the issue. `/plan 1480` then slices it test-first:

1. insert-only label in `upsertByKey`, with a recommit test;
2. `entityLabels` through the contract, job metadata and commit;
3. the refusal naming the connector, plus the pre-enqueue check;
4. `keys-in-use`;
5. web: the shared `validateEntityKey`, unique sheet keys, and sending labels;
6. docs and the release note.

Each slice's tests are written to fail on the pre-fix source for the regression proof.
