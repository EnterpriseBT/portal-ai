# SETTINGS_MODEL_TAB — Adversarial Review

Adversarial probes for [#1180](https://github.com/EnterpriseBT/portal-ai/issues/1180): choosing AI models in Settings → Organization → AI models, the model labels on AI results, and each plan card's AI models. **Branch under test:** `feat/1180-settings-model-tab` (PR [#1270](https://github.com/EnterpriseBT/portal-ai/pull/1270)).

The save endpoint and its server checks shipped in #1179, whose own adversarial review covered them. These probes target what #1180 adds or exposes: the Settings section and its save dialog, the plan list's models, the labels, and the cancelled-turn label.

API probes run in the walk browser as the signed-in user: `await window.__api(path, { method, body: JSON.stringify(...) })` on any app page, reading `.status` and `await (...).json()`.

## Preflight

### Environment

- [ ] `git checkout feat/1180-settings-model-tab && git pull --ff-only && npm install`; no migration on this branch
- [ ] `npm run build` in `packages/core`, then `npm run dev` (web :3000, API :3001)
- [ ] Playwright MCP loaded; e2e owner and member sessions fresh (`npm run e2e:auth` and `npm run e2e:auth:member` in `packages/e2e`)

### Fixtures

- [ ] `e2e-fixture` org (`2bb6a4ed-af3a-4744-9315-92ba89373879`) on **plus**: `npx portalai org set-tier 2bb6a4ed-af3a-4744-9315-92ba89373879 plus --env local --yes`
- [ ] Every feature following its default: `PATCH /organization/ai-models` with `{ "selections": { "agent": null, "chart_codegen": null, "spreadsheet_interpret": null, "api_field_classifier": null, "api_transform_suggester": null, "view_filter_suggester": null } }`
- [ ] A Playground portal in the fixture org

### Reset between runs

- [ ] Re-run the two fixture steps above, then put the org back on enterprise when done (`… set-tier … enterprise …`)

## §1 — Boundary & limit inputs

- [ ] Save with nothing changed: open AI models, change nothing — expected SAFE: **Save** is unavailable (gated, with a reason), and no `PATCH` is sent.
- [ ] Change the agent to Haiku, then back to "(default)" before saving — expected SAFE: the draft is empty again, **Save** is unavailable, and nothing is sent.
- [ ] `PATCH /organization/ai-models` with `{ "selections": {} }` — expected SAFE: 200 or 400 with a clean envelope; a following `GET` shows every role unchanged.

## §2 — Malformed & injection input

- [ ] `PATCH` with `{ "selections": { "agent": "claude-haiku-4-5-20251001" } }` (a bare string) — expected SAFE: 400 `ORGANIZATION_AI_MODELS_INVALID_PAYLOAD`, nothing saved.
- [ ] `PATCH` with `{ "selections": { "agent": { "modelId": "claude-haiku-4-5-20251001", "account": "byo" } } }` — expected SAFE: 400 (account isn't `platform`), nothing saved.
- [ ] `PATCH` with `{ "selections": { "not_a_feature": null } }` — expected SAFE: 400 naming the unknown key, nothing saved.
- [ ] `PATCH` with `{ "selections": { "agent": { "modelId": "<script>alert(1)</script>", "account": "platform" } } }` — expected SAFE: 4xx `AI_MODEL_NOT_AVAILABLE`; nothing saved; reload Settings and no script runs, no such text renders.
- [ ] `PATCH` with `{ "organizationId": "00000000-0000-0000-0000-000000000000", "selections": { "agent": null } }` — expected SAFE: 400 naming `organizationId` (the body is strict); the org is never taken from the body.

## §3 — Concurrency & races

- [ ] Double-submit: change the agent to Haiku, **Save**, then press **Confirm** twice quickly (or click then Enter) — expected SAFE: one `PATCH` in the network log, one "AI models saved" toast.
- [ ] Stale page: open AI models in two tabs. In tab A save the agent on Haiku. In tab B (not reloaded) change only the chart builder and save — expected SAFE: tab B's request carries only `chart_codegen`; afterwards `GET` shows agent = Haiku **and** the chart change. Tab B shows the agent's new value once its save refetches.

## §4 — Auth & permission boundaries

- [ ] As **member** (no `ai_model.write`): Settings → Organization → AI models shows no picker that can be opened and no **Save**, and names the permission needed — expected SAFE: read-only view.
- [ ] As **member**, from the page: `PATCH /organization/ai-models` with `{ "selections": { "agent": null } }` — expected SAFE: 403, the refusal names the permission (not a role), nothing saved.
- [ ] As **member**: `GET /api/billing/tiers` — expected SAFE: 200 with each plan's `models` (the plan list is readable to every member), and no Subscribe/Switch on the cards.

## §5 — Multi-tenant isolation

- [ ] Plan list: `GET /api/billing/tiers` as the fixture owner — expected SAFE: no slug of another org's private custom tier appears, so no other org's plan models are shown. — backend (held by `billing.router.integration.test.ts`; confirm the run is green)
- [ ] Labels: in the fixture org, open a portal and read its turns' labels — expected SAFE: each label names this org's model, never another org's saved choice; switch to another org you belong to and its labels follow its own settings. — manual (needs a second org membership)

## §6 — State & lifecycle abuse

- [ ] Stale entitlement: owner opens AI models on **pro**, picks Opus for the agent but doesn't confirm yet; downgrade the org to **plus** from a terminal; now confirm — expected SAFE: the save is refused with `AI_MODEL_NOT_IN_PLAN` in the dialog's alert (the plan is checked per request); nothing saved; the section refetches and shows Opus disabled as "(not on your plan)".
- [ ] Downgrade with a saved choice: save the agent on Haiku on plus, then downgrade to **standard** — expected SAFE: the agent runs on its default, the card reads "(your plan changed)", the picker names "Claude Haiku 4.5 (your plan changed)" disabled, and a portal turn's label names Sonnet (what ran), not Haiku.
- [ ] Re-upgrade: from that state move back to **plus** without saving — expected SAFE: the saved Haiku serves again; the fallback notice disappears; the next portal turn's label reads Haiku.
- [ ] Cancelled turn: start a long portal answer and **Cancel** it mid-stream — expected SAFE: the cancelled turn shows the model that ran (no label if none ran yet); after reload the same label (or none) shows.

## §7 — Misuse sequences

- [ ] Pin the current default: save the agent on Sonnet (its default) explicitly with `PATCH { "selections": { "agent": { "modelId": "claude-sonnet-4-6", "account": "platform" } } }`, then reload Settings — expected SAFE: the picker shows the saved option apart from "(default)"; picking "(default)" then saves `null` and the extra option disappears.
- [ ] Leave mid-save: confirm a save and navigate away (browser Back) before it returns — expected SAFE: the "AI models saved" toast still appears; on return the section shows the saved value.
- [ ] Plan card toggle: open **Show toolpacks and AI models** on two cards, switch theme, resize to 375px — expected SAFE: each card toggles on its own, keyboard focus stays on the toggle, the text wraps inside the card with no horizontal scroll.

## Findings

| Probe | Observed | Severity | Disposition |
|---|---|---|---|
| §6 stale entitlement: confirm a save after a downgrade | Refused safely (`AI_MODEL_NOT_IN_PLAN`, nothing saved), but the section kept offering the refused model until a reload | low | fixed-in-PR (a616adf3): a refused save re-reads the settings; re-walked |
| §4 member read-only view | Pickers didn't open and saves 403'd, but they looked and announced as editable (no `aria-readonly`, arrow shown, reason not on the combobox) | low | fixed-in-PR: read-only pickers carry `aria-readonly` and the reason, and hide the arrow |

## Sign-off

- [ ] Every probe walked; findings resolved or waived-with-reason
- [ ] <date + name> — confirmed against my own running stack

## Bug-filing template

Section: · Probe: · Expected (safe): · Got: · Repro: · Identifiers (org/job/entity ids):
