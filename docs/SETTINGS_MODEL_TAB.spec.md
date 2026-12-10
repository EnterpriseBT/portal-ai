# Choose AI models in Settings — Spec

Pins the contract for #1180. The design is in `docs/SETTINGS_MODEL_TAB.discovery.md`, and the approved UI is #1178's (`docs/AI_MODEL_CONTROL.discovery.md` Decision 7). It covers:
- the fields the settings GET gains;
- the Settings section's container and mount;
- the name of the platform account;
- the attribution label on each AI output.

Issue: [#1180](https://github.com/EnterpriseBT/portal-ai/issues/1180), epic #1175.

## Key decisions (flag for review)

1. **The GET returns everything the section shows** (discovery D1). It gains `sends`, `excluded`, each choice's `provider`, and `selected.displayName`. The new "sends" copy lives once, in core's `AI_MODEL_ROLE_INFO`.
2. **Providers and accounts travel as ids** (D2). `AI_PROVIDER_NAMES` in core names providers, and the web names the account.
3. **The platform account's name** (D3):
   - SaaS: "Portals AI".
   - Residency: the Helm value `web.aiPlatformAccountName`, through runtime config, falling back to "your organization's install".
4. **Labels appear on suggestions without being stored** (D4). Portal turns and charts already persist attribution. Interpret, field matching, transform and filter suggestions show it only while the suggestion is on screen. The field classifier gains attribution, the one API gap.
5. **Every member sees the section** (D6). Without `ai_model.write` it is #1178's read-only state.
6. **Resolved questions:**
   - A saved model removed from the catalog sends `displayName: null`, and the picker shows its id.
   - Concurrent saves: the last write wins. The PATCH sends only changed roles, and each save is audited (#1179's lock serializes them).
   - Turns from before attribution show no label.
   - No new conformance report row.

## Scope

### In scope
- Core contract and registry additions, and `describe()`'s new fields.
- `AiModelsSection`, the container, and the Settings mount and link target.
- The runtime config value and the Helm value.
- Attribution on portal turns, charts, spreadsheet interpret, field matching, and transform and filter suggestions.
- Help entries, the release note, and the Helm README.

### Out of scope
- Provider accounts and account names other than the platform's: #1181.
- Logos: #1269.
- Residency model choice through `portalops`: #1249.
- Persisting attribution on plans, mappings or filters.

## Surface

### Core: `packages/core/src/registries/ai-model-roles.ts`

- **`AiModelRoleInfo`** gains `sends: string`, one line on what the role sends to the model. `AI_MODEL_ROLE_INFO` takes #1178's approved copy:

  | Role | `sends` |
  |---|---|
  | `agent` | "Your messages in the portal, the station's view schemas and the results of the tools it runs." |
  | `chart_codegen` | "Your chart request, the column names and types of the data it charts, and up to 10 of its rows." |
  | `spreadsheet_interpret` | "Candidate column headers with up to 8 sample values each, up to 30 axis labels, and your column definitions' names and descriptions." |
  | `api_field_classifier` | "Field names with up to 5 sample values each, cut to 80 characters, and your column definitions' names and descriptions." |
  | `api_transform_suggester` | "A sample API response, with each list cut to 5 items." |
  | `view_filter_suggester` | "Your description, the view's column names and types, and the key names inside its JSON columns. No row values." |

  Each line was checked against its call site in slice 1: `visualize-d3.prompt.ts` (query result, not a view), `interpret/llm/prompt.ts` (8 samples, 30 axis labels, definition labels and descriptions), `classifier.prompt.ts` (5 samples cut to 80 characters), `jsonata-suggest.prompt.ts` (`ARRAY_KEEP = 5`) and `curated-view-filter-suggest.ai.ts` (JSON key names).
- **New:** `export const AI_PROVIDER_NAMES: Record<AiConnectionType, string>`:

  | Id | Name |
  |---|---|
  | `anthropic` | "Anthropic" |
  | `bedrock` | "Amazon Bedrock" |
  | `azure` | "Azure OpenAI" |
  | `vertex` | "Google Vertex AI" |
  | `openai` | "OpenAI" |
  | `openai-compatible` | "OpenAI-compatible endpoint" |

- **New:** `export const AiConnectionTypeSchema = z.enum(AI_CONNECTION_TYPES)`.

### Core: `packages/core/src/contracts/organization-ai-models.contract.ts`

```ts
AiModelChoiceSchema = z.object({ modelId, displayName, retiresOn,
  provider: AiConnectionTypeSchema });                       // + provider
OrganizationAiModelRoleSchema = z.object({
  role, name, description,
  sends: z.string(),                                        // new
  default: AiModelChoiceSchema,
  selected: AiModelSelectionSchema.extend({                 // + displayName
    displayName: z.string().nullable(),
  }).nullable(),
  effective: AiModelChoiceSchema.extend({ account: AiAccountSchema }),
  fallback, choices,
  excluded: z.array(AiModelChoiceSchema),                   // new
});
```

`AiModelSelectionSchema` itself, the PATCH body, is unchanged and stays `.strict()`. `displayName` lives only on the response's `selected`.

### API: `apps/api/src/services/ai-model-selection.service.ts`

- `toChoice(entry)` adds `provider: entryConnection(entry).type`.
- `describe()`, per role:
  - `sends`: `AI_MODEL_ROLE_INFO[role].sends`.
  - `excluded`: `entriesForRole(role, now)` minus the ids in `tierEntriesForRole(role, allowed, now)`, in catalog order, mapped by `toChoice`.
  - `selected.displayName`: the catalog entry's `displayName` when the id is in `getAiConfig().catalog`, else `null`.
- The PATCH response is the same `describe()`, so it carries the new fields too.
- The `@openapi` blocks keep referencing the registered component. `swagger.config.ts` regenerates it from the schema.

### API: field classifier attribution

- `apps/api/src/adapters/rest-api/classifier.types.ts`: `ColumnDefinitionClassifier.classify` returns `Promise<{ classifications: ApiColumnClassification[]; models: AiModelAttribution[] }>`. `models` is distinct by model id and account across batches.
- `classifier.ai.ts` collects `toModelAttribution(call.attribution)` per batch.
- `packages/core/src/contracts/api-connector.contract.ts`: `DiscoverColumnsResultSchema` gains `models: z.array(AiModelAttributionSchema)`. It is empty when the classifier didn't run or degraded (`rest-api.adapter.ts:1517,1556`). A cached probe result keeps the models of the run that made it.

### API and core: portal turn attribution

- `PortalMessageResponseSchema` (`portal.contract.ts:69`) gains `model: AiModelAttributionSchema.nullable().optional()`, as the stored model has it (`portal-message.model.ts:27`).
- `DoneEventSchema` (`portal.contract.ts:552`) gains `model: AiModelAttributionSchema.nullable()`. All three `done` sends in `portal.service.ts` (`:1621`, `:1637`, `:1837`) set it to the model stored with that message, or `null` when none was.

### Web: platform account name

- `apps/web/scripts/render-config.mjs`: `RUNTIME_KEYS` gains `"AI_PLATFORM_ACCOUNT_NAME"`.
- `apps/web/src/utils/runtime-config.util.ts`: `RuntimeConfig.aiPlatformAccountName: string`, `str(raw.AI_PLATFORM_ACCOUNT_NAME).trim()`.
- **New** `apps/web/src/utils/ai-account-name.util.ts`: `aiAccountName(account: AiAccount, config: RuntimeConfig): string`.
  - On `saas` it returns "Portals AI".
  - On `residency` it returns `config.aiPlatformAccountName || "your organization's install"`.
- Helm:
  - `values.yaml`: `web.aiPlatformAccountName: ""`, with a comment naming where it shows.
  - `values.schema.json`: a string.
  - `_env.tpl`: `AI_PLATFORM_ACCOUNT_NAME: {{ .Values.web.aiPlatformAccountName | quote }}`.
  - README: a row in the web settings table.

### Web: the section

- `apps/web/src/utils/ai-models-view.util.ts`: `toAiModelRoleViews(payload, accountName: (a: AiAccount) => string): AiModelRoleView[]`.
  - It maps each role's provider id to `AI_PROVIDER_NAMES`, `account` → `accountName`, and `selected?.modelId` → `selectedModelId`.
  - A selected model missing from the options is labelled by `displayName ?? modelId`. `AiModelRoleRowUI`'s `unavailableLabel` now uses the name.
- `apps/web/src/components/AiModelsSection.component.tsx` gains the container `AiModelsSection`, with no props. It:
  - reads `sdk.aiModels.get()` and `useCapabilities()`;
  - sets `readOnlyReason` to "You can see these settings. Changing them needs permission to change the organization's AI models." when `!can("ai_model.write")`, and only once capabilities are known;
  - passes `upgradeAction={<UpgradeLink />}`;
  - on `onSaveOpen`, calls `update.reset()`;
  - on `onSave`, runs `update.mutateAsync({ selections }, { toast: { success: "AI models saved", error: … }, invalidate: aiModelSaveKeys() })`;
  - passes `saveError={toServerError(update.error)}` and `isSaving={update.isPending}`;
  - leaves `providerAccounts` unset.
- `PageSection` gets `id="ai-models"`, through a new optional `sectionId` prop on `AiModelsSectionUI`, default `"ai-models"`.
- `apps/web/src/views/Settings.view.tsx` renders `<AiModelsSection />` after Subscription & Usage and before Danger zone, for every member.
  - Settings reads `location.hash` once on mount. When it is `#ai-models`, Settings selects the Organization tab and scrolls the section into view.
  - `AI_MODELS_SETTINGS_HREF = "/settings?tab=organization#ai-models"` is exported from `apps/web/src/utils/routes.util.ts`.

### Web: attribution labels

- **New** `apps/web/src/components/ModelAttribution.component.tsx`: the container for `ModelAttributionLabelUI`.
  - Props: `{ model: AiModelAttribution | null | undefined; verb?: string }`.
  - It renders nothing without `model`.
  - Otherwise it renders the label with `accountName={aiAccountName(model.account, runtimeConfig)}`, `href={AI_MODELS_SETTINGS_HREF}` and `linkComponent={RouterLink}`.
- **Render points.** Each takes the attribution as a prop, and each `…UI` stays pure.

  | Output | Where | Verb | Source |
  |---|---|---|---|
  | Portal assistant turn | `PortalMessageUI`, after the turn's blocks | none | `message.model`. `portal-stream.util.ts`'s `done` handler copies `doneData.model` into the finalised message |
  | Chart | `VisualFigure`, beside the summary | "Written by" | `program.model` of the `visualize_d3` block, as pinned too |
  | Spreadsheet interpret | RegionEditor `ReviewStepUI`, new optional prop `models` | "Suggested by" | the interpret response's `models`, held in `use-spreadsheet-workflow.util.ts` state, one label each |
  | API field matching | `EndpointColumnReview` | "Suggested by" | `DiscoverColumnsResult.models` |
  | API transform | `TransformSuggester`, after a suggestion is applied | "Suggested by" | `SuggestTransformResponse.model`, kept until the next suggestion or a manual edit |
  | View filter | `CuratedViewEditorDialogUI`, under the filter field | "Suggested by" | `suggestion.model`, cleared when the user edits the filter |

### Help (`packages/core/src/content/`)

- **`glossary.util.ts`:** new term "AI model", routed to `ApplicationRoute.Settings` in `apps/web/src/utils/glossary-routes.util.ts`: "The model a Portals AI feature runs on. Your plan sets which models each feature may use, and Settings → Organization → AI models shows and changes them."
- **`faq.util.ts`:**
  - New: "How do I choose the AI model a feature uses?" It names the permission, and that picking the model marked "(default)" follows the default.
  - "Which AI models does my plan include?" now ends by pointing to Settings.
- **`troubleshooting.util.ts`:**
  - New: "Settings says a feature is using the default model": the saved model left the plan, was retired, or isn't offered, and the saved choice serves again once it's available.
  - New: "I can't change the AI models": needs permission to change the organization's AI models.
  - Add `help-search.util.ts` aliases if `help-findability.test.ts` misses.
- **`release-notes/unreleased/1180-choose-ai-models.md`:** `kind: feature`. "Choose the AI model each feature uses in Settings, and see which model produced each AI result."

## Migration

None: no schema change. Portal messages already store `model` (#1179).

## Seed

None.

## TDD test plan

Each package runs its own scripts: `npm run test:unit -- --testPathPattern <pattern>` and `npm run test:integration -- --testPathPattern <pattern>`, never raw jest.

### Core (`packages/core`)
- `__tests__/registries/ai-model-roles.test.ts`: every role has a non-empty `sends`; `AI_PROVIDER_NAMES` covers every `AI_CONNECTION_TYPES` id. 2 cases.
- `__tests__/contracts/organization-ai-models.contract.test.ts`:
  - the GET payload parses with the new fields;
  - the PATCH body still rejects `displayName` (strict);
  - `provider` rejects an unknown id.

  3 cases.
- `__tests__/contracts/portal.contract.test.ts`: `done` requires `model` (nullable); a message response accepts `model` and its absence. 2 cases.
- `api-connector.contract.test.ts` (or the nearest existing contract test): `DiscoverColumnsResultSchema` requires `models`. 1 case.

### API (`apps/api`)
- `__tests__/services/ai-model-selection.service.test.ts`:
  - `excluded` lists the catalog's platform entries the plan omits, in catalog order;
  - every choice carries its connection's provider;
  - `selected.displayName` is the catalog name, and `null` for an unknown id;
  - `sends` is set.

  4 cases.
- `__tests__/__integration__/routes/organization-ai-models.router.integration.test.ts`: the GET returns `excluded`, `provider`, `sends` and `selected.displayName` for a downgraded org, and the PATCH response carries them. 2 cases.
- `__tests__/adapters/rest-api/classifier.ai.test.ts`: `classify` returns `models`, distinct across batches. 1 case.
- `__tests__/adapters/rest-api/rest-api.adapter.test.ts`:
  - a probe carries the classifier's `models`;
  - degraded or no candidates gives `[]`.

  2 cases.
- `__tests__/services/portal.service.test.ts` (and the cancel path's test): every `done` event carries the stored model, or `null`. 2 cases.

### Web (`apps/web`)
- `__tests__/runtime-config.util.test.ts`: reads and trims `AI_PLATFORM_ACCOUNT_NAME`. 1 case.
- `__tests__/ai-account-name.util.test.ts`: SaaS → "Portals AI"; residency with and without a name. 3 cases.
- `__tests__/ai-models-view.util.test.ts`: `toAiModelRoleViews` maps provider names, the account name, excluded models, and a removed saved model's id fallback. 3 cases.
- `__tests__/AiModelsSection.test.tsx`: the UI takes `sectionId`. 1 case. The container is covered below.
- `__tests__/AiModelsSection.integration.test.tsx`, with the SDK mocked:
  - loads and renders the roles;
  - read-only without `ai_model.write`;
  - a save calls PATCH with only the changed roles, toasts, and invalidates `aiModels.root` and `auditLog.root`;
  - a failed save keeps the dialog open with the `FormAlert`;
  - the mutation resets on reopen.

  5 cases.
- `__tests__/Settings.view.test.tsx`:
  - the section renders between Subscription & Usage and Danger zone for a member;
  - `#ai-models` selects Organization and scrolls the section into view.

  2 cases.
- `__tests__/ModelAttribution.test.tsx`: renders nothing without a model; the residency account name; links to `AI_MODELS_SETTINGS_HREF`; axe. 3 cases.
- **Render points**, one each in the components' existing tests: `PortalMessage` (label with a model, none without), `portal-stream` (`done.model` reaches the finalised message), `VisualFigure`, `ReviewStep`, `EndpointColumnReview`, `TransformSuggester`, `CuratedViewEditorDialog` (shown after a suggestion, cleared on edit). 9 cases.

### Core Help
- `help-findability.test.ts`: the two new troubleshooting entries and the FAQ are found by "change ai model", "using the default model" and "can't change model". 3 cases.

**Totals ≈ 53 cases:** core 11, API 13, web 30.

## Acceptance criteria

- [ ] Settings → Organization shows **AI models** between Subscription & Usage and Danger zone, as #1178 approved, to every member.
- [ ] A member without `ai_model.write` sees it read-only, with the permission named. With it, a change saves only after the confirmation, then toasts "AI models saved".
- [ ] Each picker lists the plan's models with the default marked, and the plan's excluded models disabled with an upgrade link.
- [ ] Picking the model marked "(default)" saves `null`, so the role follows the default; there is no separate Use default button. The section intro says once that a role on its default follows it. In a row of cards the pickers line up.
- [ ] After a downgrade removes a saved model, the section shows the fallback notice and labels, and the picker shows the saved model by name.
- [ ] The lost-context warning shows only when the agent changes provider.
- [ ] Portal turns (live and reloaded), charts, interpret results, field matches, and transform and filter suggestions each show "<model> · <account>". The link opens Settings at the AI models section.
- [ ] On a residency install, the account reads the configured name, or "your organization's install".
- [ ] Older turns with no stored model show no label.
- [ ] Help finds the new glossary, FAQ and troubleshooting entries.

## Risks & rollback

- **A wrong "sends" line misinforms a customer about their data.** Each line is checked against its call site in slice 1, and the spec table is the review point.
- **The classifier's return type changes.** Its one caller is the REST adapter, and type-check catches any miss. A cached probe from before this change lacks `models`. The probe cache is in-memory, so it empties on deploy.
- **The `done` event shape.** The web reads `model` as optional, so an old API during a rolling deploy still works.
- **Display fails open:** a missing attribution shows no label. Saves keep #1179's server checks. Nothing here gates access, so there is no fail-closed path to add.
- **Rollback:** revert the PR. No migration and no stored state change.

## Files touched

- **Core:**
  - `registries/ai-model-roles.ts`
  - `contracts/organization-ai-models.contract.ts`
  - `contracts/api-connector.contract.ts`
  - `contracts/portal.contract.ts`
  - `content/glossary.util.ts`, `content/faq.util.ts`, `content/troubleshooting.util.ts`, possibly `content/help-search.util.ts`
  - tests
- **API:**
  - `services/ai-model-selection.service.ts`
  - `services/portal.service.ts`
  - `adapters/rest-api/classifier.types.ts`, `classifier.ai.ts`, `rest-api.adapter.ts`
  - tests
- **Web:**
  - `scripts/render-config.mjs`
  - `utils/runtime-config.util.ts`
  - `utils/ai-account-name.util.ts` (new)
  - `utils/ai-models-view.util.ts`
  - `utils/routes.util.ts`
  - `utils/glossary-routes.util.ts`
  - `utils/portal-stream.util.ts`
  - `components/AiModelsSection.component.tsx`
  - `components/AiModelRoleRow.component.tsx`
  - `components/ModelAttribution.component.tsx` (new)
  - `components/PortalMessage.component.tsx`
  - `components/VisualFigure.component.tsx`
  - `components/CuratedViewEditorDialog.component.tsx`
  - `modules/RegionEditor/ReviewStep.component.tsx`
  - `workflows/_shared/spreadsheet/use-spreadsheet-workflow.util.ts`
  - `workflows/RestApiConnector/EndpointColumnReview.component.tsx`, `TransformSuggester.component.tsx`, `RestApiConnectorWorkflow.component.tsx`
  - `views/Settings.view.tsx`
  - stories and tests
- **Deploy:** `deploy/helm/portalai/values.yaml`, `values.schema.json`, `templates/_env.tpl`, `README.md`.
- **Docs:** `release-notes/unreleased/1180-choose-ai-models.md`.

## Next step

`docs/SETTINGS_MODEL_TAB.plan.md` sequences this as about seven TDD slices on this branch:
1. core and API GET fields;
2. the platform account name (runtime config and Helm);
3. the section container and the Settings mount;
4. the attribution label container, plus portal turns;
5. charts;
6. interpret, field matching and transform, including the classifier API change;
7. filter suggestion;
8. Help and the release note, possibly folded into earlier slices.
