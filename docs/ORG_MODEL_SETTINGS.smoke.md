# org-model-settings — Smoke Suite

Manual smoke test for [#1179](https://github.com/EnterpriseBT/portal-ai/issues/1179): each organization saves its own AI model per role, AI calls serve that choice (or fall back to the default with a stated reason), every change is audited, and every AI result names the model that produced it. **Branch under test:** `feat/1179-org-model-settings` (PR [#1266](https://github.com/EnterpriseBT/portal-ai/pull/1266), base `epic/ai-model-control`).

The Settings picker ships in #1180, so this walk drives the API from the signed-in app. **API probe** = in the browser console on `http://localhost:3000`, signed in, run:

```js
const tok = JSON.parse(localStorage.getItem(Object.keys(localStorage).find(k => k.startsWith("@@auth0spajs@@") && !k.includes("@@user@@")))).body.access_token;
const api = (path, init = {}) => fetch(`http://localhost:3001/api${path}`, { ...init, headers: { Authorization: `Bearer ${tok}`, "Content-Type": "application/json", ...init.headers } }).then(async r => ({ status: r.status, body: await r.json() }));
```

`GET` = `await api("/organization/ai-models")`; `PATCH <json>` = `await api("/organization/ai-models", { method: "PATCH", body: JSON.stringify(<json>) })`.

Sections are independent after preflight. Filing bugs: open an issue against `EnterpriseBT/portal-ai`, type `Bug`, linking the section (template at the bottom).

---

## Preflight

### Environment

- [ ] `git checkout feat/1179-org-model-settings && git pull --ff-only`
- [ ] `npm install && npm run build --workspace=packages/core`: core gained the AI model settings contracts and the attribution fields.
- [ ] `cd apps/api && npm run db:migrate && cd ../..`: migration `0151_organization-ai-models.sql` creates `organization_ai_models` and adds `portal_messages.model`. `npm run dev` seeds but doesn't migrate.
- [ ] `npm run dev` boots cleanly (API :3001, web :3000), with no `AI_MODEL_*` override in `apps/api/.env` (so each role serves its built-in default).
- [ ] `ANTHROPIC_API_KEY` is set in `apps/api/.env`: §6 makes real model calls.

### Fixtures

- [ ] The `e2e-fixture` org with owner, admin and member users (`npm run --workspace @portalai/e2e e2e:seed`, sessions from `e2e:auth:all`).
- [ ] A second org the owner also belongs to (any org listed by `portalai org list --env local --json` with that owner as a member, or `portalai org create … --env local --yes`). Note both org ids.
- [ ] The fixture org has no live Stripe subscription, so `portalai org set-tier` can move it.
- [ ] Start the fixture org on **plus**: `portalai org set-tier <fixtureOrgId> plus --env local --yes`. Plus adds Claude Haiku 4.5 for the portal agent; Pro also adds Claude Opus 4.8.

### Reset between runs

- [ ] `PATCH {"selections":{"agent":null,"chart_codegen":null,"spreadsheet_interpret":null,"api_field_classifier":null,"api_transform_suggester":null,"view_filter_suggester":null}}` as the owner, in each org.
- [ ] `portalai org set-tier <fixtureOrgId> plus --env local --yes`.

---

## §1 — Read the settings

- [ ] As the owner, `GET` → `200`, with `body.payload.roles` listing six roles in this order: `agent`, `chart_codegen`, `spreadsheet_interpret`, `api_field_classifier`, `api_transform_suggester`, `view_filter_suggester`.
- [ ] With nothing saved, every role has `selected: null`, `fallback: null`, and `effective.modelId` equal to `default.modelId`, with `effective.account: "platform"`. The defaults are `claude-sonnet-4-6` for the agent, `claude-opus-4-8` for chart building, and `claude-haiku-4-5-20251001` for the other four.
- [ ] On plus, the agent's `choices` are `claude-sonnet-4-6` (default, first) then `claude-haiku-4-5-20251001`. The other roles list only their default.
- [ ] As the member, `GET` → `200` with the same payload. Reading the settings needs no special permission.

## §2 — Save and reset a choice

- [ ] As the owner, `PATCH {"selections":{"agent":{"modelId":"claude-haiku-4-5-20251001","account":"platform"}}}` → `200`. In the response, the agent has `selected: {modelId:"claude-haiku-4-5-20251001", account:"platform"}`, `effective.modelId: "claude-haiku-4-5-20251001"` and `fallback: null`.
- [ ] `GET` again shows the same agent entry; the other five roles are unchanged.
- [ ] `db:studio` → `organization_ai_models`: one live row for the fixture org, with `role = agent`, `model_id = claude-haiku-4-5-20251001` and `account = platform` (stored explicitly).
- [ ] Repeat the same PATCH → `200`; still one live row (an upsert, not a second insert).
- [ ] `PATCH {"selections":{"agent":null}}` → `200`; the agent shows `selected: null`, and `effective` is the default again. In `db:studio` the row has `deleted` set and no live row remains.

## §3 — Refusals

- [ ] As the **member**, `PATCH {"selections":{"agent":{"modelId":"claude-haiku-4-5-20251001","account":"platform"}}}` → `403`, `code: "PERMISSION_DENIED"`; the message names the permission, not a role. `db:studio` shows no new row.
- [ ] As the **admin**, the same PATCH → `200`. Reset it afterwards.
- [ ] As the owner on plus, `PATCH {"selections":{"agent":{"modelId":"claude-opus-4-8","account":"platform"}}}` → `403`, `code: "AI_MODEL_NOT_IN_PLAN"`; nothing is written.
- [ ] `PATCH {"selections":{"agent":{"modelId":"gpt-made-up","account":"platform"}}}` → `400`, `code: "AI_MODEL_NOT_AVAILABLE"`.
- [ ] `PATCH {"selections":{"agent":{"modelId":"claude-haiku-4-5-20251001","account":"own"}}}` → `400 ORGANIZATION_AI_MODELS_INVALID_PAYLOAD`: `platform` is the only account value until the bring-your-own-account ticket ships. Nothing is written.
- [ ] `PATCH {"selections":{}}` → `400 ORGANIZATION_AI_MODELS_INVALID_PAYLOAD`, the message naming `selections`.
- [ ] `PATCH {"selections":{"agent":null},"extra":1}` → `400 ORGANIZATION_AI_MODELS_INVALID_PAYLOAD` naming the unknown key.
- [ ] A PATCH that saves one valid role and names one refused role in the same body (`{"selections":{"agent":{"modelId":"claude-haiku-4-5-20251001","account":"platform"},"chart_codegen":{"modelId":"gpt-made-up","account":"platform"}}}`) → `400`, and the agent's selection is **not** saved (`GET` shows `selected: null`).

## §4 — A plan change falls back, and coming back restores the choice

- [ ] As the owner on plus, save the agent as Haiku (§2's first PATCH).
- [ ] `portalai org set-tier <fixtureOrgId> standard --env local --yes`.
- [ ] `GET` → the agent shows `selected` still Haiku, `effective.modelId: "claude-sonnet-4-6"`, and `fallback: {reason: "not_in_plan"}`.
- [ ] Send a portal message in a fixture-org station ("What time is it?"). The reply arrives normally. In the API log, `Agent turn started` names `modelId: "claude-sonnet-4-6"`, and an `ai.selection_not_entitled` warning names the org, role, model and reason.
- [ ] `portalai org set-tier <fixtureOrgId> plus --env local --yes`, then `GET` → the agent shows `effective.modelId: "claude-haiku-4-5-20251001"` and `fallback: null`, with no new save. The next portal reply's `Agent turn started` log names Haiku.

## §5 — The saved choice serves; no choice follows the default

- [ ] With the agent saved as Haiku, send "What time is it?" in a fixture-org portal. `db:studio` → `portal_messages`: the newest `role = assistant` row has `model = {"modelId":"claude-haiku-4-5-20251001","displayName":"Claude Haiku 4.5","account":"platform"}`.
- [ ] Reset the agent (`null`), then send another message → the newest assistant row's `model.modelId` is `claude-sonnet-4-6`.
- [ ] Operator default change — **manual** (restarts the API): set `AI_MODEL_AGENT=claude-haiku-4-5-20251001` in `apps/api/.env`, restart `npm run dev`. With nothing saved, `GET` shows the agent's `default` and `effective` as Haiku, and the next assistant row's `model.modelId` is Haiku. Remove the line and restart afterwards.

## §6 — Every AI result names its model

- [ ] **Portal reply**: the newest assistant `portal_messages` row has a `model` object with `modelId`, `displayName` and `account`.
- [ ] **Stopped turn**: press **Cancel** (the in-turn button) during a long reply (e.g. "Write a 2,000-word essay about rivers"). The saved assistant row ends with a `turn-cancelled` block and still has `model` set.
- [ ] **Chart**: move the org to **pro** first (`portalai org set-tier <fixtureOrgId> pro --env local --yes`; plus doesn't include Visualize). In a station with the Visualize pack and attached views, prompt "Pick one of the views and make a bar chart of its record count grouped by any categorical column". The `d3` block in the newest assistant row's `blocks` has `content.model.modelId: "claude-opus-4-8"`.
- [ ] **View filter suggestion**: in a curated view's filter editor, ask for a suggestion (e.g. "status is active"). In the browser Network tab, the `filter-sql/suggest` response payload has `model: {modelId: "claude-haiku-4-5-20251001", displayName: "Claude Haiku 4.5", account: "platform"}`.
- [ ] **Transform suggestion**: in the REST API connector workflow's transform step, ask for a suggestion. The `suggest-transform` response payload has `model` with the same shape.
- [ ] **Spreadsheet reading**: upload a CSV/XLSX in the file upload connector, draw a region over it, bind it to an entity, and add a **row axis** (a header row) before Interpret. A headerless region makes no model call, so its `models` is correctly `[]`. The `layout-plans/interpret` response payload has `models: [{modelId: "claude-haiku-4-5-20251001", …}]` (one entry per distinct model).
- [ ] The UI behaves exactly as before for each: none of these screens shows the new field yet (#1180).

## §7 — Activity log

- [ ] After §2's save, open the Activity log as the owner. The newest entry is `ai_model.update`, reading "Portal agent changed from the default to Claude Haiku 4.5", by the owner.
- [ ] A reset logs "Portal agent changed from Claude Haiku 4.5 to the default".
- [ ] Repeating a save that changes nothing adds **no** new entry.
- [ ] A refused PATCH (§3) adds no entry.

## §8 — Org isolation and delete

- [ ] As the owner, switch to the **second org**, `GET` → every role `selected: null`, even though the fixture org has a saved agent choice.
- [ ] Save the agent as Haiku in the second org (if its plan allows it; otherwise expect `403 AI_MODEL_NOT_IN_PLAN`). Switch back: the fixture org's selection is unchanged.
- [ ] Org delete — **manual** (destructive): delete the second org (`portalai org delete <secondOrgId> --env local --yes`). `db:studio` → `organization_ai_models`: no rows remain for that org id.

## Sign-off

- [ ] Every section above verified
- [ ] <date + name> — confirmed against my own running stack

## Bug-filing template

Section: · Expected: · Got: · Repro: · Identifiers (org/user/portal/message ids):
