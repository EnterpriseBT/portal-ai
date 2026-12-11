# Choose AI models in Settings — Discovery

**Issue:** [EnterpriseBT/portal-ai#1180](https://github.com/EnterpriseBT/portal-ai/issues/1180) · epic [#1175](https://github.com/EnterpriseBT/portal-ai/issues/1175)

**Why this exists.** #1179 gave each organization a stored model choice per AI role, behind `GET`/`PATCH /api/organization/ai-models`, and #1178 designed the Settings section for it as pure UI in Storybook, approved on 2026-12-10 (`docs/AI_MODEL_CONTROL.discovery.md` Decision 7). Nothing in the app shows either yet: org admins can't choose a model, and no AI output says which model made it or whose account paid for it.

This ticket is the wiring that puts #1178's section in Settings → Organization and puts a model attribution label on every AI output the app shows.

## The current shape

### Settings → Organization

| Piece | Location | Note |
|---|---|---|
| Organization tab sections | `apps/web/src/views/Settings.view.tsx:361` | Organization (`:365`), Subscription & Usage (`:424`), `UsageLedgerDialog` (`:486`), Danger zone (`:496`). The new section goes between `:484` and `:496` |
| Permissions | `Settings.view.tsx:152-160` | `useCapabilities()` → `can("org.write")`, `can("org.delete")`, …; rename goes through `decideActionGate` (`:157`) |
| Container to copy | `apps/web/src/components/MembersTab.component.tsx:217` | Container + pure UI; `sdk.*` query and mutation, per-call `invalidate`, toasts |
| SDK | `apps/web/src/api/ai-models.api.ts:20-53` | Already exists (#1179): `aiModels.get()`, `aiModels.update()` (with `onPermissionDenied`), `aiModelSaveKeys()` = `[aiModels.root, auditLog.root]`; keys `api/keys.ts:47-49` |
| #1178 UI | `apps/web/src/components/AiModelsSection.component.tsx` and its parts; view types `utils/ai-models-view.util.ts:13-44` | `AiModelsSectionUI` takes `AiModelRoleView[]`, which needs `sends`, model `provider`, `excluded`, `account`, `accountName`; nothing maps the API payload into it yet |

### The settings API (#1179)

| Piece | Location | Note |
|---|---|---|
| Routes | `apps/api/src/routes/organization-ai-models.router.ts:64-87` (GET), `:142-196` (PATCH) | GET has no permission check (every member reads; route map `route-authorization.map.ts:395`). PATCH checks `ai_model.write` and audits `ai_model.update` per change |
| `describe` | `apps/api/src/services/ai-model-selection.service.ts:157-199` | Per role: name, description, `default`, `selected`, `effective`, `fallback`, `choices` (`tierEntriesForRole` → `toChoice`) |
| `toChoice` | `ai-model-selection.service.ts:74` | `{modelId, displayName, retiresOn}`: no provider |
| Contract | `packages/core/src/contracts/organization-ai-models.contract.ts:14-89` | `OrganizationAiModelRoleSchema` (`:40-55`) has no `excluded`, `provider`, `sends`, or name for a saved model |
| Role info | `packages/core/src/registries/ai-model-roles.ts:66-92` | `AI_MODEL_ROLE_INFO`: name and description only; the "sends" copy exists only in story fixtures (`apps/web/src/stories/ai-models-fixtures.ts`) |
| Catalog | `apps/api/src/config/ai-catalog.config.ts` | `entriesForRole` (`:660`, what the platform's account can serve), `tierEntriesForRole` (`:704-735`), `entryConnection(e).type` = provider (`:650`), `servingForSelection` (`:745-775`) |
| RBAC | `packages/core/src/models/permission.model.ts:65,168,377` | `ai_model` has only `write`; `ai_model.write` is in the caller capability map; owner/admin hold it through `*`/`*`, member doesn't |

### Attribution, per AI feature

`AiAttribution` and the user-facing `AiModelAttributionSchema` (`{modelId, displayName, account}`) live in `packages/core/src/registries/ai-model-roles.ts:115-137`. `ModelAttributionLabelUI` (#1178) isn't used outside its story.

| Feature | Attribution today | Web today |
|---|---|---|
| Portal turns | Stored: `portal_messages.model` (`apps/api/src/db/schema/portal-messages.table.ts:33`), set at `portal.service.ts:1514` | `PortalMessageResponseSchema` (`portal.contract.ts:69-76`) and the stream's `DoneEventSchema` (`:552`) carry no model; `PortalMessage.component.tsx` shows none |
| `visualize_d3` charts | `model` on the program (`d3-widget.contract.ts:59`), set by `visualize-d3.tool.ts:157,207,233,243`, kept in the tool block | `D3Widget`, `VisualFigure`, `PinnedResultCard` don't read it |
| Spreadsheet interpret | `models[]` on both interpret responses (`connector-instance-layout-plans.contract.ts:52,212`); not stored on the plan | Ignored by `use-spreadsheet-workflow.util.ts` and RegionEditor |
| REST transform suggestion | `model` on `SuggestTransformResponseSchema` (`api-connector.contract.ts:207`) | Dropped at `RestApiConnectorWorkflow.component.tsx:537-541` |
| REST field classifier | **Missing**: `classifier.ai.ts:129` keeps the id for logs only; `DiscoverColumnsResultSchema` (`api-connector.contract.ts:63-93`) has no model | Nothing to show |
| View filter suggestion | `model` on the response (`curated-view.contract.ts:272`) | `CuratedViewEditorDialog.component.tsx:408-447` uses only the SQL and warning |

### Help

- **FAQ:** "Which AI models does my plan include?" (`faq.util.ts:122-136`) doesn't mention Settings.
- **Glossary:** "Plan Entitlement" (`glossary.util.ts:338-344`) mentions models, and there is no "AI model" term.
- **Troubleshooting:** the AI entries (`troubleshooting.util.ts:376-410`) cover errors, not choice or fallback.
- **Glossary routes:** Settings terms route through `apps/web/src/utils/glossary-routes.util.ts:54-64`.

### Deploy mode

The web knows `saas` vs `self_hosted` (`apps/web/src/utils/deploy-mode.util.ts`, from `window.__RUNTIME_CONFIG__.DEPLOY_MODE`). #1178's `ModelAttributionLabel` story shows a residency install naming its operator's account, but no config holds that name.

## The design space

### Decision 1 — Where the section's missing fields come from

A. **The GET returns them.** Per role, `excluded`: `entriesForRole` minus `tierEntriesForRole`, through `toChoice`. Each choice (default, choices, excluded) gains `provider` from `entryConnection(e).type`. `selected` gains `displayName`, read from the catalog while the id is still in it. The new `sends` copy lives in core's `AI_MODEL_ROLE_INFO` beside the role's name and description.
B. **The web fills them in.** It can't: the web has no catalog, tier list or connection data.

**Lean: A.** Only the server knows the install's catalog and the org's plan. Core holds `sends` once, so Help and the agent's own `platform_help` answers can quote the same line. The change is additive to the contract.

### Decision 2 — How a provider and an account are named on screen

A. **The server sends ids, and the web maps them to names.** A model's `provider` is the `AiConnectionType` (`anthropic`, `bedrock`, …). A new core record, `AI_PROVIDER_NAMES`, maps each to a name ("Anthropic", "Amazon Bedrock"). The account id `"platform"` is named on the web.
B. **The server sends display strings.** That is simpler for the web, but every surface would then print whatever the server chose, and the logo (#1269) needs the id anyway.

**Lean: A.** Ids are stable and drive the logos and #1181's provider accounts. One core record names them everywhere.

### Decision 3 — What the platform account is called on a residency install

On SaaS, the platform's account is Portals AI's. On a residency install it is the operator's own provider account, so "Portals AI" would be wrong there.

A. **A runtime config value** (`AI_PLATFORM_ACCOUNT_NAME`, from a Helm value), defaulting to "your organization's install" when unset on `self_hosted`. SaaS always shows "Portals AI".
B. **Always "Portals AI".** That is misleading on residency, where the whole point is that data stays on the customer's account.
C. **The API resolves the name.** This puts the same config on the API, plus a field on the GET and on every attribution.

**Lean: A.** It's display-only and set where the operator already configures the web (`config.js`). The Helm chart documents it.

### Decision 4 — How each feature's attribution reaches the screen

- **Portal turns:** add an optional `model` (`AiModelAttributionSchema`) to `PortalMessageResponseSchema` and to the stream's `done` event, so a turn shows its label as soon as it finishes, without a refetch. Messages from before #1172 have no model and show no label.
- **Charts:** read the program's `model` in `VisualFigure`'s caption, the same as in pinned results.
- **Spreadsheet interpret:** show `models[]` in the region editor after an interpret. It isn't persisted on the plan: the label describes the suggestion while it's on screen, and the user's edits make the plan theirs.
- **Field classifier:** add `model` to `DiscoverColumnsResultSchema` and set it from the call's attribution. This is the one API gap.
- **Transform and filter suggestions:** show the `model` they already return beside the suggestion.

The alternative, persisting attribution on every suggested artifact (plans, mappings, filters), adds three columns and migrations for outputs the user then edits.

**Lean: as listed.** A label goes on the output while it is still the AI's suggestion. Portal turns and charts persist already.

### Decision 5 — Where the label links to

A. **Settings → Organization, scrolled to the AI models section** (`?tab=organization`, plus the section's id as the hash). Every member can read it.
B. No link.

**Lean: A.** It answers "why this model?" in one click. Settings already reads `?tab=` once on mount (`apps/web/CLAUDE.md` → Addressable sections), and the hash only scrolls.

### Decision 6 — Who sees the section

A. **Every member sees it; changing models needs `ai_model.write`.** Others get #1178's read-only state, with the reason naming the permission.
B. Hide it without `ai_model.write`, like Danger zone.

**Lean: A.** It's what #1178 approved. The GET is open to every member, and seeing which model handles their data is useful to everyone. Danger zone hides because it has no read-only content.

## Tradeoff comparison

| | D1 GET fields | D2 ids + core names | D3 runtime name | D4 per-feature | D5 link | D6 read-only |
|---|---|---|---|---|---|---|
| Contract change | additive | core record | runtime config + Helm value | portal + discover-columns schemas | none | none |
| Spread to spec | Yes | Yes | Yes | Yes | Yes | Yes |

## Recommendation

1. `OrganizationAiModelRoleSchema` gains `sends: string` and `excluded: AiModelChoice[]`. `AiModelChoiceSchema` gains `provider: AiConnectionType`. `selected` gains `displayName: string | null`, which is null when the id is no longer in the catalog. `AI_MODEL_ROLE_INFO` gains `sends`.
2. Core adds `AI_PROVIDER_NAMES: Record<AiConnectionType, string>`.
3. The web names the platform account "Portals AI" on SaaS, and on `self_hosted` uses `AI_PLATFORM_ACCOUNT_NAME` from runtime config, defaulting to "your organization's install". It's a new Helm value, documented in `deploy/helm/portalai/README.md` and `values.yaml`.
4. `AiModelsSection` (the container, in `AiModelsSection.component.tsx` beside `AiModelsSectionUI`):
   - reads `sdk.aiModels.get()` and maps the payload into `AiModelRoleView[]` with `toAiModelRoleViews` (`ai-models-view.util.ts`);
   - saves with `sdk.aiModels.update()`'s `mutateAsync(…, { toast: { success: "AI models saved" }, invalidate: aiModelSaveKeys() })`, resetting the mutation when the confirmation opens;
   - passes `readOnlyReason` when `!can("ai_model.write")`;
   - passes the shared upgrade link;
   - omits `providerAccounts` until #1181.
5. `Settings.view.tsx` mounts it between Subscription & Usage and Danger zone, for every member. The section gets an id, and `?tab=organization#ai-models` scrolls to it.
6. Attribution:
   - **Portal:** `PortalMessageResponseSchema.model` and `done.model`, rendered in `PortalMessage`.
   - **Charts:** the program's `model`, in `VisualFigure`.
   - **Interpret:** `models[]`, in the region editor.
   - **Classifier:** `DiscoverColumnsResultSchema.model`, set and rendered on the field-mapping step.
   - **Transform suggestion:** rendered in the transform editor.
   - **Filter suggestion:** rendered in `CuratedViewEditorDialog`.

   Every label is `ModelAttributionLabelUI` linking to the section, and an output with no attribution shows none.
7. Help: an "AI model" glossary term routed to Settings, plus an FAQ entry "How do I choose the AI model a feature uses?". The existing FAQ points to Settings. Troubleshooting gets "Settings says a feature is using the default model" (fallback) and "I can't change the AI models" (needs `ai_model.write`). The release note is `kind: feature`.

## Open questions

1. **The display name of a removed saved model.** When an id leaves the install's catalog altogether, the GET has no name for it. Lean: send `displayName: null` and show the id with "(model unavailable)", as #1178 does now. Storing a name at save time would add a column for a rare case.
2. **A stale confirmation.** Two admins edit at once, and the second admin's dialog shows a "from" the first has already changed. Lean: last write wins. The PATCH sends only changed roles, the audit log records both saves, and the section refetches after each. A version check adds a 409 path for a six-row form.
3. **Attribution on old portal turns.** Turns from before #1172 have no stored model. Lean: show no label, rather than a guessed default.
4. **An ACR row.** The section uses existing patterns (select, confirm dialog, toast). Lean: no new row. The checklist runs at smoke, and the conformance report's date moves only if a row does.

## Enterprise-scale considerations

- **Concurrency & correctness:** #1179's per-org advisory lock serializes saves. Lean: last write wins across admins (open question 2), and the dialog lists only this admin's changes.
- **Accuracy & auditability:** each change is already an `ai_model.update` audit entry. Attribution comes from what served the call (`AiAttribution`), never from the current setting. Lean: a label always describes the call, not today's choice.
- **Failure modes:** a failing GET shows the section's load error and leaves the rest of Settings working. An output without attribution shows no label. Lean: display fails open, since no decision rests on the label.
- **Scale & unbounded growth:** N/A because there are six roles and a handful of models. Attribution adds one small object per message, already stored.
- **Multi-tenancy:** the GET and PATCH resolve the org from the caller (#1179). Lean: nothing new; attribution rides on rows that are already org-scoped.
- **Contract stability:** ids, not strings, for providers and accounts, so #1181's org accounts and #1269's logos plug in. `selected.displayName` and `excluded` are additive.
- **Data lifecycle:** N/A because nothing new is stored. Interpret and suggestion attribution is deliberately ephemeral (Decision 4).

## What this doesn't decide

- **Provider accounts** (keys, the "Use this key for" step, account names on labels): #1181.
- **Official provider logos:** #1269. This ticket shows no logos on labels.
- **Residency model choice through `portalops`:** #1249.
- **Persisting attribution on plans, mappings and filters:** not needed for a suggestion the user then edits (Decision 4).

## Next step

`docs/SETTINGS_MODEL_TAB.spec.md` pins the contract additions, the runtime-config value and the per-feature render points. `docs/SETTINGS_MODEL_TAB.plan.md` slices them as TDD commits on this branch:
1. core and API GET fields;
2. the container and the Settings mount, with the link target;
3. portal turn attribution, contract plus `done`;
4. charts;
5. interpret, classifier and transform;
6. filter suggestion;
7. Help, release note and Helm docs.
