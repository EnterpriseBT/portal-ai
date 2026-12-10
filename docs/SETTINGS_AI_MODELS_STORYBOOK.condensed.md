# Settings AI models section in Storybook — Condensed design (#1178)

**Issue:** [EnterpriseBT/portal-ai#1178](https://github.com/EnterpriseBT/portal-ai/issues/1178) · Feature · **small / condensed** (discovery + spec + plan + smoke in one doc). Epic #1175; branch `feat/1178-settings-model-tab-storybook` off `epic/ai-model-control`.

**Why.** Before #1180 wires anything, the "AI models" section of Settings → Organization is built as pure UI in `apps/web` and approved in Storybook. It covers:
- every state of the model list: all six roles, in-plan and out-of-plan choices, read-only, fallback, loading and error;
- the provider-accounts part that #1181 will wire;
- the confirmation shown before a save;
- the attribution label each AI output carries.

Nothing is fetched, routed or mounted. The decisions this review settles go back into `docs/AI_MODEL_CONTROL.discovery.md` (#1170, Decision 7).

## Current shape

| Piece | Location | Note |
|---|---|---|
| Settings → Organization sections | `apps/web/src/views/Settings.view.tsx:365,424,496` | `PageSection`s: Organization, Subscription & Usage, Danger zone; the new section goes between the last two (#1180 mounts it) |
| Per-role settings payload | `packages/core/src/contracts/organization-ai-models.contract.ts:40` | `OrganizationAiModelRole`: name, description, default, selected, effective (+account), fallback reason, in-plan `choices` |
| Role names and descriptions | `packages/core/src/registries/ai-model-roles.ts:65` | `AI_MODEL_ROLE_INFO`; no "what it sends" text yet |
| What each role sends | `docs/AI_MODEL_CONTROL.discovery.md:13` | Call-site table; the source for each row's "Sends" line |
| Agreed layout | `docs/AI_MODEL_CONTROL.discovery.md:116` | Groups *Portal* / *Connector & view setup*, *Provider accounts* gated separately, lost-context wording, fallback label |
| Attribution shape | `packages/core/src/registries/ai-model-roles.ts:130` | `AiModelAttribution {modelId, displayName, account}` |
| Tier gating | `apps/web/src/components/UpgradeLink.component.tsx:33` | Shared upgrade CTA |

## Decision — props and data shape

The UI takes the core contract's types where they exist: `OrganizationAiModelRole`, `AiModelChoice` and `AiModelAttribution`. Some parts have no contract yet. These get local types in the component files, and #1180 and #1181 settle them:
- each role's group and "Sends" line;
- the models the plan excludes;
- provider accounts and their states.

Core does not change on this ticket. That keeps it condensed: no contract changes before the design is approved.

## Decision — what the section shows

1. **Two groups**, *Portal* (agent, chart builder) and *Connector & view setup* (the other four). Each row shows:
   - the role's name and where it appears;
   - what it sends, one line from the call-site table;
   - its model picker;
   - the account it runs on (*Portals AI* today).
2. **The picker** lists:
   - Every model the plan offers, once, the current default marked "(default)". Picking any model saves that model, the default included, and it stays when the operator changes the default (decided in #1178's code review, 2026-12-10, reversing #1179's "a default pick saves nothing").
   - A role that follows the default shows the default model selected and says it follows the default. A role with a saved choice offers **Use default**, which saves `null`.
   - Then the models the plan excludes, disabled, with the shared upgrade link.
   - A retiring model shows its retirement date.
3. **Saving** happens once per section, with **Save** and **Discard** shown only while something has changed, because the API's PATCH takes every change at once. Save opens a confirmation dialog that lists each change as "role: old → new".
   - When the agent's provider or account changes, the dialog adds #1170's warning: "Earlier turns stay; the new model may not pick up every detail from them."
4. **Fallback:** a notice at the top of the section names the roles that fell back. Each such row's label explains why:
   - "default (your plan changed)" for `not_in_plan`;
   - "default (model retired)" for `retired`;
   - "default (model unavailable)" for `not_in_install`.
5. **Permissions** (reading #1170's recommendation 4):
   - Without `ai_model.write`, the model list is **read-only**: values are shown, pickers and Save are disabled, and a caption names the permission.
   - Without `ai_credential.manage`, *Provider accounts* is **hidden**.
6. **Provider accounts** (#1181's states, props only):
   - Each provider shows its masked key with Replace and Remove.
   - A save can be pending ("Testing key…") or failed (with the provider's reason).
   - A rejected key shows that AI is **paused** for the roles it covers. This is distinct from the fallback notice.
   - Without bring-your-own on the plan, the whole subsection is disabled with an upgrade link.
   - After a key is saved, a "Use this key for" step lists that provider's roles, ticked.
7. **Attribution label:** "<display name> · <account>", for example "Claude Haiku 4.5 · Portals AI". On a residency install it shows the operator's name. It links to the section.

## Plan — 2 slices

**Slice 1: the model list, confirmation and label.**
- New files, each holding one pure component (`…UI` naming per the component file policy):
  - `apps/web/src/components/AiModelsSection.component.tsx`
  - `AiModelRoleRow.component.tsx`
  - `AiModelPicker.component.tsx`
  - `AiModelsSaveDialog.component.tsx`
  - `ModelAttributionLabel.component.tsx`
- A stories file for each in `apps/web/src/stories/`, covering:
  - default, mixed selections, retiring model, excluded models, fallback for each reason, read-only, loading, error;
  - dirty with Save and Discard, the confirmation with and without the agent warning;
  - both themes.
- Tests in `apps/web/src/__tests__/`, one per component (`AiModelsSection.test.tsx` and the rest):
  - picker options and their order;
  - "Default" maps to `null`;
  - disabled excluded models;
  - Save and Discard appear only when something changed, and the list of changes;
  - the dialog checklist from `apps/web/CLAUDE.md`, including focus, Escape, and the submit and cancel callbacks;
  - read-only state;
  - fallback labels;
  - the label's text and link.

**Slice 2: provider accounts.**
- New: `AiProviderLogo.component.tsx`: each provider's mark beside its name in the key dialog's provider picker, through core `Select`'s option icons. The marks are bundled (no third-party request) from simple-icons (CC0), which has Anthropic and Google Cloud; OpenAI, AWS and Microsoft need their official brand files, and show a neutral icon until then.
- New: `AiProviderAccounts.component.tsx`, `AiCredentialKeyDialog.component.tsx` (add an account or replace its key; the save-time test's pending and failed states live here), `AiCredentialUseForDialog.component.tsx`, plus their stories and tests:
  - masked key;
  - pending, failed and rejected states;
  - disabled on the plan with an upgrade link;
  - the "Use this key for" step's ticks and submit.

**Both slices:**
- Add `release-notes/unreleased/1178-settings-ai-models-storybook.md` with `kind: none`.
- Run `cd apps/web && npm run test:unit -- --testPathPattern "AiModel|AiProvider|AiCredential|ModelAttribution"`, then `npm run lint && npm run type-check`.

## Smoke (manual, against your dev stack)

1. `npm run storybook --workspace=apps/web` (port 7007). Every story under *Components/AiModels…*, *AiProviderAccounts*, *AiCredentialUseForDialog* and *ModelAttributionLabel* renders in Brand and Brand Dark with no console errors.
2. In the default story, each role's picker lists the plan's models once with the default marked "(default)", then the excluded models disabled with an upgrade link. A following role says so; a role with a saved choice offers Use default.
3. Change two roles: Save and Discard appear. Save opens the dialog listing both changes. The lost-context line appears only in the story where the agent's provider changes. Escape closes the dialog and keeps the changes; Discard restores the saved values.
4. The fallback stories show the notice and each reason's label. The read-only story disables every control and names the permission.
5. Keyboard only: tab through a row, open the picker, choose a model, save and confirm. Focus is always visible; Cancel returns it to Save, and after a save it lands on the first changed picker. — manual
6. *AiProviderAccounts* shows the masked keys, the rejected key reading "paused" (not "fallback"), and the not-on-plan state with only an upgrade link. *AiCredentialKeyDialog* shows Testing and a failed test with the provider's reason; Replace hides the provider and name. — manual (visual)
7. You approve the design on the PR. Then the settled points are written into `docs/AI_MODEL_CONTROL.discovery.md` Decision 7. — manual

## Out of scope

- The SDK, mounting in Settings, the toast and the label wiring across features: #1180.
- The credential API and storage: #1181.
- The API returning excluded models and each role's "Sends" text. The UI takes them as props; #1180 adds them to the GET.
