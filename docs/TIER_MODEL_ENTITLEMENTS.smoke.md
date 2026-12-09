# tier-model-entitlements — Smoke Suite

Manual smoke test for [#1177](https://github.com/EnterpriseBT/portal-ai/issues/1177). Each plan now carries which AI models it includes (`allowedModels`) and whether it may use its own provider account (`byoModelCredentials`). The resolver serves a platform-account selection only when the plan admits it, and otherwise serves each role's default. **Branch under test:** `feat/1177-tier-model-entitlements` (PR [#1250](https://github.com/EnterpriseBT/portal-ai/pull/1250), into `epic/ai-model-control`).

Run **§Preflight** once; after it, each section stands alone.

Tags:
- **`— backend`**: a command, a `psql` read or a log read.
- **`— deploy`**: needs app-dev or prod, so the step is deferred to the epic's final smoke checklist (agreed on this ticket).
- **Untagged**: a browser can drive it (`/smoke-walk`).

No route or screen passes a model selection yet; #1179 adds that. §3 therefore exercises the resolver through a short script against your own `.env` catalog.

---

## Preflight

### Environment

- [ ] `git checkout feat/1177-tier-model-entitlements && git pull --ff-only`
- [ ] `npm install && npm run build --workspace=packages/core && npm run build --workspace=packages/devops-cli`. `npx portalops` runs `dist/`, so the CLI must be rebuilt.
- [ ] Apply the migration with `cd apps/api && npm run db:migrate`. **Migration `0150_tier-model-entitlements`** adds `tiers.allowed_models` (jsonb, default `{}`) and `tiers.byo_model_credentials` (boolean, default `false`).
- [ ] `apps/api/.env` sets none of `AI_MODEL_CATALOG`, `AI_CONNECTIONS` or `AI_MODEL_*`, so the built-in catalog of Sonnet 4.6, Opus 4.8 and Haiku 4.5 applies.
- [ ] `npm run dev` boots cleanly (API :3001, web :3000).

### Fixtures

- [ ] `packages/devops-cli/.env` has `DATABASE_URL` and `STRIPE_SECRET_KEY` for local. See `packages/devops-cli/.env.example`.
- [ ] Save the §3 probe script as `apps/api/smoke-probe.mts`:

  ```ts
  import { initAiConfig, tierEntriesForRole } from "./src/config/ai-catalog.config.js";
  initAiConfig();
  const { AiService } = await import("./src/services/ai.service.js");
  const show = (label: string, ctx: object) => {
    const m = AiService.resolveModel(ctx as never) as unknown as Record<string, unknown>;
    console.log(label, "→", (m.attribution as { modelId: string }).modelId);
  };
  show("standard + opus", { role: "agent", organizationId: "smoke", selection: { modelId: "claude-opus-4-8", allowedModels: {} } });
  show("pro + opus", { role: "agent", organizationId: "smoke", selection: { modelId: "claude-opus-4-8", allowedModels: { agent: ["claude-haiku-4-5-20251001", "claude-opus-4-8"] } } });
  console.log("unknown id:", tierEntriesForRole("agent", { agent: ["gpt-oss-120b"] }).map((e) => e.id));
  ```

### Reset between runs

- [ ] Delete the probe script (`rm apps/api/smoke-probe.mts`).
- [ ] Remove the §2 custom tier: `psql "$DATABASE_URL" -c "delete from tiers where slug = 'smoke_1177'"`.
- [ ] Re-run `tier apply` (§1) to restore the catalog tiers.

---

## §1 — `tier apply` converges the new fields

- [ ] `cd packages/devops-cli && npx portalops tier apply --env local --dry-run --json`: the plan lists `allowedModels` and `byoModelCredentials` changes for each tier whose row differs from the catalog. On a stack already applied earlier on this branch, every tier is `noop`. — backend
- [ ] `npx portalops tier apply --env local --json` exits 0. — backend
- [ ] `psql "$DATABASE_URL" -c "select slug, allowed_models, byo_model_credentials, agent_turns_per_day from tiers where slug in ('standard','plus','pro','enterprise') order by slug"` shows exactly these values — backend:
  - `standard`: `{}`, `f`, `9`
  - `plus`: `{"agent": ["claude-haiku-4-5-20251001"]}`, `t`, `13`
  - `pro`: `{"agent": ["claude-haiku-4-5-20251001", "claude-opus-4-8"]}`, `t`, `26`
  - `enterprise`: all six roles, each listing all three model ids; `t`; empty turns (unlimited)
- [ ] Run `npx portalops tier apply --env local --json` a second time. Every tier is `noop`, including `enterprise`, whose jsonb keys Postgres reorders. — backend
- [ ] `tier apply` on app-dev, then a re-run showing every tier as `noop`. — deploy
- [ ] `tier apply` on prod (`--yes --confirm-prod`), then a re-run showing every tier as `noop`. — deploy

## §2 — `tier create` / `tier update` set both fields on a custom tier

- [ ] `npx portalops tier create --env local --slug smoke_1177 --display-name "Smoke 1177" --yes --json` exits 0. — backend
- [ ] `psql "$DATABASE_URL" -c "select allowed_models, byo_model_credentials from tiers where slug = 'smoke_1177'"` shows `{}` and `f`. A custom tier starts with each role's default only. — backend
- [ ] `npx portalops tier update --env local --slug smoke_1177 --allowed-models '{"agent":["claude-opus-4-8"]}' --byo-model-credentials true --yes --json` exits 0, and the same `psql` read shows `{"agent": ["claude-opus-4-8"]}` and `t`. — backend
- [ ] Each bad input below exits **2** with commander's usage message on stderr (like every flag-parse error in this CLI; stdout stays empty), and leaves the row unchanged. — backend
  - `--allowed-models '{"bogus_role":["x"]}'` (unknown role)
  - `--allowed-models '{"agent":"claude-opus-4-8"}'` (not a list)
  - `--allowed-models 'not json'`
  - `--byo-model-credentials yes`

## §3 — The resolver never serves a model outside the plan

- [ ] `cd apps/api && npx dotenv -e .env -- tsx smoke-probe.mts` prints these three lines. — backend
  - `standard + opus → claude-sonnet-4-6`: a selection the plan doesn't list is replaced by the role default.
  - `pro + opus → claude-opus-4-8`: a listed selection is served.
  - `unknown id: [ 'claude-sonnet-4-6' ]`: an id missing from the install's catalog is ignored, and only the default remains.
- [ ] The same run logs exactly one `warn` with `event: "ai.selection_not_entitled"` (role `agent`, organizationId `smoke`, modelId `claude-opus-4-8`). — backend
- [ ] The same run logs exactly one `warn` reading `A tier lists a model this install's catalog doesn't hold; ignoring it` with `modelId: "gpt-oss-120b"`. It is a warning, not an error, and the script still exits 0. — backend
- [ ] In a portal on any station of the e2e fixture org (locally on `enterprise`; no selection is passed, so its plan doesn't matter), ask **"What time is it?"**. The agent answers, and the turn's `ai.usage` log line has `role: "agent"` and `modelId: "claude-sonnet-4-6"`. Nothing changed for the default path. The question is browser-walkable; the log read is backend.

## §4 — Help names AI models as a plan entitlement

- [ ] Open **Help** (`http://localhost:3000/help`) and search **"which AI models does my plan include"**. The top FAQ result is **"Which AI models does my plan include?"**.
- [ ] Its answer says "On our hosted service" and names these models:
  - Claude Sonnet 4.6 for the assistant
  - Claude Opus 4.8 for the chart builder
  - Claude Haiku 4.5 for connector and view setup
  - Plus adds Claude Haiku 4.5; Pro also adds Claude Opus 4.8
  - Enterprise includes every model for every feature
  - a self-hosted installation uses the models its administrator configures
- [ ] The answer does **not** mention a settings page for choosing a model or using your own provider account. Those arrive with #1179 and #1181.
- [ ] Search **"Plan Entitlement"**. The glossary entry covers tool packs **and** AI models: "higher plans include more models on our hosted service".
- [ ] Search **"can I use Opus"**. The same FAQ entry is among the top results (paraphrase coverage).
- [ ] The marketing site carries the same entry in its `FAQPage` JSON-LD. Run `npm run build --workspace=apps/site`, then `grep -l "Which AI models does my plan include?" apps/site/dist/pricing/index.html apps/site/dist/features/index.html`, which lists both files. — backend

## §5 — Pricing, turn caps and residency (docs)

- [ ] `docs/TIER_PRICING_MODEL.md` §5 has the "#1177 re-run" block. It gives T1–T3 for standard and plus at Sonnet and for pro at Opus (expected $46.25 / $61.51, ceiling $483.1), states the caps unchanged at 9 / 13 / 26 / unlimited, and names #1227. — backend
- [ ] `packages/core/src/registries/tier-catalog.ts` still has `agentTurnsPerDay` 9 / 13 / 26 / `null`. — backend
- [ ] `deploy/helm/portalai/README.md` says a residency install's organizations use each role's default, chosen with `AI_MODEL_<ROLE>`, and the `packages/devops-cli/COMMANDS.md` custom-tier paragraph says the same. — backend

## §6 — Error and edge cases

- [ ] A malformed stored value keeps the roles it can read. Run `psql "$DATABASE_URL" -c "update tiers set allowed_models = '{\"agent\":[\"claude-opus-4-8\"],\"retired_role\":[\"x\"]}' where slug = 'smoke_1177'"`, then restart the API. — backend
- [ ] Trigger a resolution of that tier: assign the e2e org to `smoke_1177` with `portalai` or `psql`, then send one portal turn. The API log has one `warn` reading `Tier allowedModels has entries this release can't read; ignoring them` with `roles: ["retired_role"]`, and the turn still answers. Then restore the org's tier and re-run §1's `tier apply`. — backend
- [ ] A downgraded org's saved choice doesn't flood the log. In the §3 run, the `standard + opus` call warns once. Add a second identical `show(...)` line, re-run, and there is still exactly one `ai.selection_not_entitled` warning. — backend

---

## Sign-off

- [ ] Every section above verified, with the `— deploy` steps carried to the epic's final smoke checklist
- [ ] Date and name: confirmed against my own running stack

## Bug-filing template

Section: · Expected: · Got: · Repro: · Identifiers (tier slug / org id / model id):
