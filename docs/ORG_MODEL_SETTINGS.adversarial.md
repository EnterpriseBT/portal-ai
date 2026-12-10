# org-model-settings — Adversarial Review

Adversarial probes for [#1179](https://github.com/EnterpriseBT/portal-ai/issues/1179): each organization saves its own AI model per role, AI calls serve that choice only while the plan includes it, and every AI result names its model. **Branch under test:** `feat/1179-org-model-settings` (PR [#1266](https://github.com/EnterpriseBT/portal-ai/pull/1266), base `epic/ai-model-control`).

The Settings picker ships in #1180, so these probes drive the API from the signed-in app. Run them from the browser console on `http://localhost:3000` with the `api` helper from `docs/ORG_MODEL_SETTINGS.smoke.md` (`PATCH <json>` and `GET` mean the same as there). A raw-body probe uses `fetch` directly with the same token. A **safe** result is the one each probe names; anything else is a finding.

## Preflight

### Environment

- [ ] `git checkout feat/1179-org-model-settings && git pull --ff-only`, `npm install && npm run build --workspace=packages/core`, `cd apps/api && npm run db:migrate && cd ../..` (migration `0151_organization-ai-models.sql`).
- [ ] `npm run dev` is up (API :3001, web :3000), with no `AI_MODEL_*` override in `apps/api/.env`.

### Fixtures

- [ ] The `e2e-fixture` org with owner, admin and member sessions (`npm run --workspace @portalai/e2e e2e:auth:all`).
- [ ] A second org the owner belongs to (`portalai org create --name smoke-1179-second --owner-email <owner> --env local --yes`); note both org ids.
- [ ] The fixture org on **plus**: `portalai org set-tier <fixtureOrgId> plus --env local --yes`.

### Reset between runs

- [ ] As the owner, `PATCH` every role to `null` in each org; `portalai org set-tier <fixtureOrgId> <its original tier> --env local --yes`.
- [ ] Undo any `psql` edit a probe made (each probe names its own undo).

---

## §1 — Boundary & limit inputs

- [ ] `PATCH {"selections":{"agent":null,"chart_codegen":null,"spreadsheet_interpret":null,"api_field_classifier":null,"api_transform_suggester":null,"view_filter_suggester":null}}` on an org with nothing saved → `200`, no `organization_ai_models` row created and no `ai_model.update` audit entry.
- [ ] `PATCH {"selections":{"agent":{"modelId":"<10,000 × 'a'>","account":"platform"}}}` → `400` (`AI_MODEL_NOT_AVAILABLE`) with nothing written; the response is the normal error envelope, and the API stays up.
- [ ] `PATCH {"selections":{"agent":{"modelId":"","account":"platform"}}}` → `400 ORGANIZATION_AI_MODELS_INVALID_PAYLOAD`, nothing written.
- [ ] Six roles in one body, one of them out of plan (agent = `claude-opus-4-8` on plus, the other five valid) → `403 AI_MODEL_NOT_IN_PLAN`; **none** of the six is saved (`GET` shows every `selected: null`).

## §2 — Malformed & injection input

- [ ] `PATCH {"selections":[{"modelId":"claude-haiku-4-5-20251001","account":"platform"}]}` (array, not object) → `400 ORGANIZATION_AI_MODELS_INVALID_PAYLOAD`, nothing written.
- [ ] `PATCH {"selections":{"__proto__":{"modelId":"x","account":"platform"}}}` sent as a raw JSON string (so the key survives `JSON.stringify`) → `400 ORGANIZATION_AI_MODELS_INVALID_PAYLOAD` ("selections must name at least one role": the parser drops the key); nothing written, and later requests behave normally.
- [ ] `PATCH {"selections":{"owner":{"modelId":"claude-haiku-4-5-20251001","account":"platform"}}}` (a role that doesn't exist) → `400 ORGANIZATION_AI_MODELS_INVALID_PAYLOAD`.
- [ ] `PATCH {"selections":{"agent":{"modelId":"claude-haiku-4-5-20251001'; DROP TABLE organization_ai_models;--","account":"platform"}}}` → `400 AI_MODEL_NOT_AVAILABLE`; the table still exists (`GET` answers 200).
- [ ] `PATCH {"selections":{"agent":{"modelId":"claude-haiku-4-5-20251001\u0000","account":"platform"}}}` → `400 REQUEST_INVALID_CHARACTERS`, nothing written.
- [ ] The same PATCH with `Content-Type: application/x-www-form-urlencoded` → `415 REQUEST_UNSUPPORTED_MEDIA_TYPE`, nothing written.
- [ ] `PATCH {"selections":{"agent":{"modelId":"claude-haiku-4-5-20251001","account":"platform","allowedModels":{"agent":["claude-opus-4-8"]}}}}` (smuggling a plan list) → `400` naming the unknown key `allowedModels`; nothing written.

## §3 — Concurrency & races — backend

- [ ] Fire two PATCHes for the agent at once (`Promise.all`, one `claude-haiku-4-5-20251001`, one `null`) on a plan that allows Haiku → both `200`; exactly one live row or none, and the audit trail reads as one save after the other (the second entry's `from` is the first's `to`, never two entries both from the default).
- [ ] Fire PATCHes for **different** roles at once (agent and view_filter_suggester, each a non-default allowed model, on a plan that allows both) → both saved, two live rows, two audit entries. — backend (needs a tier that allows a non-default model for two roles; the integration suite's wider tier is the reference)
- [ ] Start a spreadsheet interpret on a large workbook, then save a new `spreadsheet_interpret` model while it runs → the interpret's response `models` lists **one** model (the one saved before it started). — manual (timing)

## §4 — Auth & permission boundaries

- [ ] As the **member**, `PATCH` any valid choice → `403 PERMISSION_DENIED`, message names the permission ("change the organization's AI models"), not a role; nothing written; no audit entry.
- [ ] As the member, `PATCH {"selections":{}}` (invalid) → `403 PERMISSION_DENIED`, not a `400`: the permission check runs before the body is read, so a member learns nothing about the body rules.
- [ ] With no `Authorization` header, `GET` and `PATCH` → `401`; nothing written.
- [ ] Lapsed term — backend: set the fixture org's entitlement term in the past (`entitlementThrough`, see `entitlement-term.util`), then `PATCH` as the owner → `403 ORG_ENTITLEMENT_EXPIRED`, nothing written; `GET` still answers `200`. Undo: restore the term.

## §5 — Multi-tenant isolation

- [ ] As the owner, `PATCH {"organizationId":"<secondOrgId>","selections":{"agent":null}}` → `400` naming the unknown key `organizationId`; nothing changes in either org.
- [ ] As the owner in the fixture org, save the agent as Haiku; switch to the second org (`portalai member switch <secondOrgId> <owner> --env local --yes`) and `GET` → every role `selected: null`. Send a portal message there: the stored reply's `model.modelId` is the second org's default, not Haiku. Switch back.
- [ ] As the **other org's owner** (a user who is not in the fixture org), `GET` → their own org's settings only; no fixture-org row or model appears. — manual (needs a second identity outside the fixture org)

## §6 — State & lifecycle abuse

- [ ] Stored row for a model the install no longer offers — backend: save the agent as Haiku, then in psql `UPDATE organization_ai_models SET model_id = 'claude-gone-1' WHERE organization_id = '<fixtureOrgId>' AND role = 'agent' AND deleted IS NULL;`. `GET` → agent `effective` = the default, `fallback: {reason: "not_in_install"}`; a portal message replies normally on the default. Undo: `PATCH {"selections":{"agent":null}}`.
- [ ] Stored row for a model the catalog offers for the role but the plan doesn't — backend: insert a live row `role = 'view_filter_suggester'`, `model_id = 'claude-opus-4-8'` (the default catalog offers every model for every role; plus doesn't include Opus there). `GET` → that role falls back with `not_in_plan`, effective Haiku; a filter suggestion's `model` names Haiku. Undo: PATCH it to `null`.
- [ ] Downgrade with a saved choice: save the agent as Haiku on plus, `set-tier standard`, then try `PATCH {"selections":{"agent":{"modelId":"claude-haiku-4-5-20251001","account":"platform"}}}` again → `403 AI_MODEL_NOT_IN_PLAN` (no resave out of plan); the stored row is untouched, `GET` shows `fallback: not_in_plan`, and portal replies use Sonnet.
- [ ] Hand-edited account — backend: `UPDATE organization_ai_models SET account = 'org' WHERE …role = 'agent'` → `GET` answers `200` with the agent's `fallback: {reason: "not_in_install"}` and the default as effective; a portal reply runs on the default (Sonnet), and the API log has `ai.selection_account_unsupported`. Undo: PATCH it to `null`.
- [ ] Deleted org — manual (destructive): after `portalai org delete <secondOrgId> --env local --yes`, its `organization_ai_models` rows are gone, and the owner's next request lands in another org with that org's own settings.

## §7 — Misuse sequences

- [ ] Save a role's **default** explicitly (`PATCH {"selections":{"view_filter_suggester":{"modelId":"claude-haiku-4-5-20251001","account":"platform"}}}`) → `200`, `selected: null`, no row, no audit entry. Expected by design: the org keeps following the default (#1180 decides how the picker presents this).
- [ ] Save Haiku, reset, save Haiku again → three audit entries (default → Haiku, Haiku → default, default → Haiku), one live row, and the soft-deleted row from the reset still present with `deleted` set.
- [ ] Save `chart_codegen` as `claude-haiku-4-5-20251001` (a model offered for other roles) → `400 AI_MODEL_NOT_AVAILABLE` if the catalog doesn't offer Haiku for chart building, or `403 AI_MODEL_NOT_IN_PLAN` if it does and the plan doesn't include it; never `200`.
- [ ] Send a portal message and, before it finishes, change the agent model → the reply in progress keeps the model it started on (its stored `model`), and the next reply uses the new one.

## Findings

| Probe | Observed | Severity | Disposition |
|---|---|---|---|
| _(filled during the walk; empty when every probe held)_ | | low / med / high | fixed-in-PR / waived: <reason> |

## Sign-off

- [ ] Every probe walked; findings resolved or waived-with-reason
- [ ] <date + name> — confirmed against my own running stack

## Bug-filing template

Section: · Probe: · Expected (safe): · Got: · Repro: · Identifiers (org/user/portal/message ids):
