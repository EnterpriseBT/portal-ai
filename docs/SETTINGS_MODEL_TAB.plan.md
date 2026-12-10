# Choose AI models in Settings — Plan

**This plan sequences #1180 as test-first slices:**
- the settings GET's new fields;
- the platform account's name;
- the Settings section;
- the attribution label on each AI output;
- Help.

Spec: `docs/SETTINGS_MODEL_TAB.spec.md`. Discovery: `docs/SETTINGS_MODEL_TAB.discovery.md`. Issue: #1180 (epic #1175). It builds on #1179 (the settings API and stored portal-message models) and #1178 (the section UI and `ModelAttributionLabelUI`), both merged into `epic/ai-model-control`.

The plan has eight slices. Each has its own green test suite and leaves the repo compilable, and each lands as a **commit on `feat/1180-settings-model-tab`** (PR #1270): one feature, one PR (`docs/ISSUE_PR_WORKFLOW.md` → "Phase = commit, not PR").

Run tests from each package; never invoke jest directly:

```bash
cd packages/core && npm run test:unit -- --testPathPattern <pattern>
cd apps/api && npm run test:unit -- --testPathPattern <pattern>
cd apps/api && npm run test:integration -- --testPathPattern <pattern>
cd apps/web && npm run test:unit -- --testPathPattern <pattern>
```

Each slice:
1. Write failing tests.
2. Make the smallest change that greens them.
3. Run the focused tests.
4. At the boundary, run `npm run lint && npm run type-check`, and after a core change, `npm run build` in core.
5. Move to the next slice.

Sequencing rationale:
- **Slices 1–2** are data and naming with no UI. The section needs both.
- **Slice 3** mounts the section, which is the core of the ticket.
- **Slice 4** builds the shared `ModelAttribution` container on portal turns, the label's most visible place.
- **Slices 5–7** add one label surface each, so each contract change lands beside its one consumer. Slice 6 holds the only API behaviour change, the classifier.
- **Slice 8** adds the Help copy last, so it describes what actually shipped.

No migration.

---

## Slice 1 — The GET's new fields

Core gains the role `sends` copy, `AI_PROVIDER_NAMES` and `AiConnectionTypeSchema`. The contract gains `provider`, `sends`, `excluded` and `selected.displayName`, and `describe()` fills them. The release note lands here, the first source change.

**Files**

- **Edit:**
  - `packages/core/src/registries/ai-model-roles.ts`: `sends`, `AI_PROVIDER_NAMES`, `AiConnectionTypeSchema`.
  - `packages/core/src/contracts/organization-ai-models.contract.ts`: the schema fields.
  - `apps/api/src/services/ai-model-selection.service.ts`: `toChoice` gets `provider`; `describe` gets `sends`, `excluded` and `selected.displayName`.
- **New:** `release-notes/unreleased/1180-choose-ai-models.md`, `kind: feature`, with the spec's sentence.
- **Tests:** core `__tests__/registries/ai-model-roles.test.ts`, `__tests__/contracts/organization-ai-models.contract.test.ts`; api `__tests__/services/ai-model-selection.service.test.ts`, `__tests__/__integration__/routes/organization-ai-models.router.integration.test.ts`.

**Steps**

1. **Tests:** core registry (2), core contract (3), API service (4), API integration (2). Run them and see them fail.
2. **Verify each `sends` line against its call site** before writing it:
   - `agent`: `system.prompt.ts`, `portal.service.ts`;
   - `chart_codegen`: `visualize-d3.tool.ts`, its prompt;
   - `spreadsheet_interpret`: `spreadsheet-parsing` `interpret/llm/prompt.ts`;
   - `api_field_classifier`: `classifier.ai.ts`;
   - `api_transform_suggester`: `jsonata-suggest.ai.ts`;
   - `view_filter_suggester`: `curated-view-filter-suggest.ai.ts`.

   Correct any line that overstates or understates the payload, update the spec's table in the same commit, and note the change in the hand-back.
3. **Implement.** The tests go green.
4. Run lint and type-check, and the core build.

**Done when:** the GET and PATCH responses carry the new fields for a downgraded org (integration), and the web still compiles, since it doesn't read the new fields yet.

**Risk:** a `sends` line is copy users rely on about their data. Step 2 is its check.

---

## Slice 2 — The platform account's name

The runtime config, the Helm value, and `aiAccountName`.

**Files**

- **Edit:**
  - `apps/web/scripts/render-config.mjs`: `RUNTIME_KEYS` gets `AI_PLATFORM_ACCOUNT_NAME`.
  - `apps/web/src/utils/runtime-config.util.ts`: `aiPlatformAccountName`.
  - `deploy/helm/portalai/values.yaml`, `values.schema.json`, `templates/_env.tpl`, `README.md`.
- **New:** `apps/web/src/utils/ai-account-name.util.ts`.
- **Tests:** web `__tests__/runtime-config.util.test.ts` (1), `__tests__/ai-account-name.util.test.ts` (3), plus the existing render-config test if there is one (key emitted).

**Steps:** tests (4), then implement, then `helm template` locally if the chart has a render test (`deploy/helm` tests), then lint and type-check.

**Done when:** a residency `config.js` carries the name, and `aiAccountName` returns "Portals AI" on SaaS.

**Risk:** low. The chart's schema allows extra keys, but the new value is still declared as a string in `values.schema.json`, so a mistyped value fails at install rather than rendering oddly.

---

## Slice 3 — The section in Settings

The container, the view mapping, the Settings mount, and the `#ai-models` link target.

**Files**

- **Edit:**
  - `apps/web/src/utils/ai-models-view.util.ts`: `toAiModelRoleViews`.
  - `components/AiModelsSection.component.tsx`: `sectionId` on the UI, and the container `AiModelsSection`.
  - `components/AiModelRoleRow.component.tsx`: `unavailableLabel` uses `displayName ?? modelId`.
  - `utils/routes.util.ts`: `AI_MODELS_SETTINGS_HREF`.
  - `views/Settings.view.tsx`: the mount and the hash scroll.
  - stories and fixtures, if the view type changes.
- **New:** `__tests__/AiModelsSection.integration.test.tsx`.
- **Tests:** `ai-models-view.util.test.ts` (3), `AiModelsSection.test.tsx` (1), `AiModelsSection.integration.test.tsx` (5), `Settings.view.test.tsx` (2).

**Steps**

1. **Tests:** 11 cases, with the SDK mocked through `jest.unstable_mockModule`. Assert:
   - the PATCH body sends only the changed roles;
   - `invalidate` gets `aiModelSaveKeys()`;
   - the toast text;
   - `reset()` runs on reopen;
   - read-only without `ai_model.write`.
2. **Implement.** The tests go green.
3. Run lint, type-check, and the guards: `--testPathPattern guard`, which covers mutation-toast, mutation-invalidate, dialog-contract R4 and action-gate.

**Done when:** a member opens Settings → Organization and sees AI models. With `ai_model.write`, a member can save through the confirmation and gets the toast.

**Risk:**
- **R4:** the container must call `update.reset()`.
- **Toast placement:** the toast goes in `mutateAsync`'s `toast` option, never in a per-call callback.

---

## Slice 4 — The attribution label and portal turns

**Files**

- **Edit:**
  - `packages/core/src/contracts/portal.contract.ts`: `model` on the message response and on `done`.
  - `apps/api/src/services/portal.service.ts`: the three `done` sends.
  - `apps/web/src/utils/portal-stream.util.ts`: copy `done.model` into the finalised message.
  - `components/PortalMessage.component.tsx`: render `<ModelAttribution>` after an assistant turn.
- **New:** `apps/web/src/components/ModelAttribution.component.tsx`.
- **Tests:**
  - core `portal.contract.test.ts` (2);
  - api `portal.service.test.ts` and the cancel-path test (2);
  - web `ModelAttribution.test.tsx` (3), `PortalMessage.test.tsx` (2), and the portal-stream test (1).

**Steps:** tests (10), then implement, then the core build, lint and type-check.

**Done when:**
- A finished turn shows "<model> · <account>" without a reload, and a reloaded turn does too.
- A turn from before attribution shows nothing.

**Risk:**
- **`done.model` is required on the contract but optional when read.** The web must tolerate an older API during a rolling deploy.
- **`PortalMessageUI` stays pure.** It receives the label as a node or the model as a prop, and the container part is `ModelAttribution`.

---

## Slice 5 — Charts

**Files:** edit `components/VisualFigure.component.tsx` to take an optional `model` and render the label, and edit the `visualize_d3` block renderers to pass `program.model` (in the portal and in pinned results). The tests are `VisualFigure.test.tsx` (1) and the pinned-result test, if it reads the figure.

**Steps:** test, then implement, then lint and type-check.

**Done when:** a chart in a portal turn, and the same chart pinned, both read "Written by <model> · <account>".

---

## Slice 6 — Interpret, field matching and transform suggestions

The only API behaviour change: the classifier returns its models.

**Files**

- **Edit:**
  - core `contracts/api-connector.contract.ts`: `DiscoverColumnsResultSchema.models`.
  - API `adapters/rest-api/classifier.types.ts`, `classifier.ai.ts`, `rest-api.adapter.ts`.
  - web `workflows/_shared/spreadsheet/use-spreadsheet-workflow.util.ts`: hold `models`.
  - `modules/RegionEditor/ReviewStep.component.tsx`: the `models` prop.
  - `workflows/RestApiConnector/EndpointColumnReview.component.tsx`, `TransformSuggester.component.tsx`, `RestApiConnectorWorkflow.component.tsx`: pass and keep the model.
- **Tests:**
  - API `classifier.ai.test.ts` (1), `rest-api.adapter.test.ts` (2), plus every test with a fake classifier, updated to the new return type;
  - core contract (1);
  - web `ReviewStep`, `EndpointColumnReview` and `TransformSuggester` tests (3).

**Steps:** tests (7), then implement, then the core build, lint and type-check, then the RegionEditor and RestApiConnector workflow suites in full, since their fixtures build these payloads.

**Done when:** each of the three shows a "Suggested by" label after its AI step. A probe that fell back to the heuristic shows none.

**Risk:** fixtures across the RestApi tests build `DiscoverColumnsResult`. A required `models` breaks each until it's added, so sweep them in this slice.

---

## Slice 7 — Filter suggestions

**Files:** edit `components/CuratedViewEditorDialog.component.tsx` to keep the suggestion's `model`, show it under the filter field, and clear it when the filter is edited. The tests are in `CuratedViewEditorDialog.test.tsx` (2).

**Steps:** tests, then implement, then lint, type-check, and the dialog guard.

**Done when:** a suggested filter shows "Suggested by …", and editing the filter removes the label.

---

## Slice 8 — Help

**Files**

- **Edit:**
  - core `content/glossary.util.ts`: "AI model".
  - `content/faq.util.ts`: the new entry, and the existing one now points to Settings.
  - `content/troubleshooting.util.ts`: two entries.
  - `content/help-search.util.ts`: aliases, if needed.
  - web `utils/glossary-routes.util.ts`: "AI model" goes to Settings.
- **Tests:** core `help-findability.test.ts` (3), plus the existing glossary-route, permission-copy and paraphrase tests (help-paraphrases fixtures).

**Steps:** tests, then implement, then the core build, lint and type-check.

**Done when:** Help finds each entry, no copy names a role, and the "AI model" glossary entry links to Settings.

---

## Sequence summary

| Slice | Lands | Check |
|---|---|---|
| 1 | GET fields, `sends`, provider names, release note | core + API unit, API integration |
| 2 | Platform account name (runtime config, Helm) | web unit |
| 3 | Settings section, container, link target | web unit + integration, guards |
| 4 | `ModelAttribution`, portal turns | core, API, web unit |
| 5 | Charts | web unit |
| 6 | Interpret, field matching (classifier API), transform | API + web unit, workflow suites |
| 7 | Filter suggestions | web unit, dialog guard |
| 8 | Help | core Help tests |

## Cross-slice notes

- **Core rebuild.** After slices 1, 4, 6 and 8, run `npm run build` in `packages/core` before web and API tests: `.js` extensions, and the API dev server keeps stale core.
- **Partial module mocks.** Web tests that fake `api.util` or the SDK partially break when a module gains an export. Extend those mocks when `ai-models.api.ts` or `routes.util.ts` change.
- **Doc sync.** The Helm README (slice 2), Help (slice 8) and the release note (slice 1). Recheck `docs/DEPLOYMENT_SECURITY_REVIEW.md` for nothing new: there's no new egress, and the label only names a model. The accessibility conformance report needs no row change (spec decision 6). The `platform_help` mirror needs nothing, since the tool contract is unchanged.
- **Smoke.** A real browser walk of Settings and of one label per surface. `/smoke` scaffolds it after slice 8.

## Next step

Implementation starts on this branch with slice 1, tests first, one commit per slice, once this plan is confirmed.
