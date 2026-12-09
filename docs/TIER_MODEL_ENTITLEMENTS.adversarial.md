# tier-model-entitlements — Adversarial Review

Adversarial probes for [#1177](https://github.com/EnterpriseBT/portal-ai/issues/1177). Each plan carries which AI models it includes (`allowedModels`) and whether it may use its own provider account (`byoModelCredentials`). The resolver serves a platform-account selection only when the plan admits it. **Branch under test:** `feat/1177-tier-model-entitlements` (PR [#1250](https://github.com/EnterpriseBT/portal-ai/pull/1250)).

**What a mismatch means here.** No HTTP route or screen passes a model selection yet; #1179 adds the save route and the picker. The surfaces an actor can reach today are:
- the resolver seam (`AiService.resolveModel`'s `selection`), `tierEntriesForRole`, and `EntitlementService.modelChoices` / `modelEntitled`, driven by script;
- stored tier rows (`tiers.allowed_models`), via the DB;
- the operator CLI (`portalops tier create | update | apply`).

So almost every probe is `— backend`. A mismatch on any of them means a model reaches an org whose plan doesn't include it, a tenant sees another's list, or bad data is written.

## Preflight

### Environment

- [ ] `feat/1177-tier-model-entitlements` checked out; `npm run build --workspace=packages/core && npm run build --workspace=packages/devops-cli`; `cd apps/api && npm run db:migrate` (0150 applied)
- [ ] `apps/api/.env` sets none of `AI_MODEL_CATALOG`, `AI_CONNECTIONS` or `AI_MODEL_*`. The probe script sets its own catalog, in its own process only.
- [ ] `npm run dev` running (API :3001), for §5's live-turn probe.

### Fixtures

- [ ] Save `apps/api/adv-probe.mts`. It builds a catalog of the three built-ins plus `old-opus` (retired 2026-01-01), `byo-opus` (`byoOnly`) and `chart-only` (`chart_codegen` only), then prints P1–P9:

  ```ts
  const caps = { tools: true, streaming: true, structuredOutput: "native", contextTokens: 200000, reasoning: true };
  const ALL = ["agent", "chart_codegen", "spreadsheet_interpret", "api_field_classifier", "api_transform_suggester", "view_filter_suggester"];
  const e = (id: string, model: string, roles: string[], extra = {}) => ({ id, connection: "anthropic", model, displayName: id, roles, capabilities: caps, ...extra });
  process.env.AI_MODEL_CATALOG = JSON.stringify([
    e("claude-sonnet-4-6", "claude-sonnet-4-6", ALL),
    e("claude-opus-4-8", "claude-opus-4-8", ["agent", "chart_codegen"]),
    e("claude-haiku-4-5-20251001", "claude-haiku-4-5-20251001", ALL),
    e("old-opus", "claude-opus-4-8", ["agent"], { deprecated: { retiresOn: "2026-01-01" } }),
    e("byo-opus", "claude-opus-4-8", ["agent"], { byoOnly: true }),
    e("chart-only", "claude-opus-4-8", ["chart_codegen"]),
  ]);
  const { initAiConfig, tierEntriesForRole } = await import("./src/config/ai-catalog.config.js");
  initAiConfig();
  const { AiService } = await import("./src/services/ai.service.js");
  const serve = (modelId: string, allowedModels: unknown) =>
    ((AiService.resolveModel({ role: "agent", organizationId: "adv", selection: { modelId, allowedModels } } as never) as unknown as { attribution: { modelId: string } }).attribution.modelId);
  const list = (allowed: unknown) => tierEntriesForRole("agent", allowed as never).map((x) => x.id);
  console.log("P1 retired listed     →", serve("old-opus", { agent: ["old-opus"] }));
  console.log("P2 byoOnly listed     →", serve("byo-opus", { agent: ["byo-opus"] }));
  console.log("P3 wrong-role listed  →", serve("chart-only", { agent: ["chart-only"] }));
  console.log("P4 empty agent list   →", list({ agent: [] }));
  console.log("P5 default + dupes    →", list({ agent: ["claude-sonnet-4-6", "claude-opus-4-8", "claude-opus-4-8"] }));
  console.log("P6 listed, other role →", serve("claude-opus-4-8", { chart_codegen: ["claude-opus-4-8"] }));
  console.log("P7 ''/case variant    →", list({ agent: ["", "CLAUDE-OPUS-4-8", " claude-opus-4-8"] }));
  console.log("P8 select the default →", serve("claude-sonnet-4-6", {}));
  console.log("P9 unknown selection  →", serve("gpt-oss-120b", { agent: ["gpt-oss-120b"] }));
  ```

  Run it with `cd apps/api && npx dotenv -e .env -- tsx adv-probe.mts`.
- [ ] Save `apps/api/adv-tenant.mts`. It resolves two orgs interleaved in one process:

  ```ts
  const [a, b] = process.argv.slice(2);
  const { initAiConfig } = await import("./src/config/ai-catalog.config.js");
  initAiConfig();
  const { EntitlementService } = await import("./src/services/entitlement.service.js");
  for (let i = 0; i < 3; i++) {
    for (const org of [a, b]) {
      const ids = (await EntitlementService.modelChoices(org, "agent")).map((e) => e.id);
      const opus = await EntitlementService.modelEntitled(org, "agent", "claude-opus-4-8");
      console.log(i, org, ids, "opus entitled:", opus);
    }
  }
  process.exit(0);
  ```

  Run it with `npx dotenv -e .env -- tsx adv-tenant.mts <orgA> <orgB>`.
- [ ] Two orgs on different plans. Locally: `c03fd122-d8dd-4e93-8d74-86e40440ca90` ("My Organization", `standard`) and `2bb6a4ed-af3a-4744-9315-92ba89373879` (`e2e-fixture`, `enterprise`). Confirm with `select id, tier from organizations where id in (…)`.
- [ ] A throwaway custom tier: `npx portalops tier create --env local --slug adv_1177 --display-name "Adv 1177" --yes --json` (from `packages/devops-cli`).

### Reset between runs

- [ ] `rm apps/api/adv-probe.mts apps/api/adv-tenant.mts`
- [ ] `psql "$DATABASE_URL" -c "delete from tiers where slug = 'adv_1177'"`, after moving any org you put on it back to its plan.
- [ ] `npx portalops tier apply --env local --json` reports every catalog tier `noop`.

---

## §1 — Boundary & limit inputs

- [ ] **P4:** a plan lists `{"agent": []}`. — Safe: `[ 'claude-sonnet-4-6' ]`. An empty list still allows the default, and nothing else. — backend
- [ ] **P5:** a plan lists the default explicitly, plus a model twice. — Safe: `[ 'claude-sonnet-4-6', 'claude-opus-4-8' ]`. The default comes first, with no duplicates. — backend
- [ ] **P8:** select the role default on `standard` (`{}`). — Safe: `claude-sonnet-4-6` is served, with no `ai.selection_not_entitled` warning. Choosing the default is never "not allowed". — backend
- [ ] **CLI empty map:** `tier update --env local --slug adv_1177 --allowed-models '{}' --yes --json`. — Safe: exit 0, and the row is `{}` (defaults only). — backend
- [ ] **CLI oversized list:** run `--allowed-models` with 500 ids in one role. Generate it with `python3 -c 'import json;print(json.dumps({"agent":[f"m{i}" for i in range(500)]}))'`. — Safe: either exit 0 with the list stored and each unknown id warned once by the API when resolved, or exit 2. Never a crash or a partial write. — backend

## §2 — Malformed & injection input

- [ ] **P7:** a plan lists `""`, `"CLAUDE-OPUS-4-8"` and `" claude-opus-4-8"` (leading space). — Safe: `[ 'claude-sonnet-4-6' ]`. Ids match exactly, so no case-folding or trimming admits Opus. — backend
- [ ] **CLI empty id:** `--allowed-models '{"agent":[""]}'`. — Safe: exit 2, and the row is unchanged (`AllowedModelsSchema` requires `min(1)`). — backend
- [ ] **CLI prototype key:** `--allowed-models '{"__proto__":{"agent":["claude-opus-4-8"]}}'` and `--allowed-models '{"constructor":["claude-opus-4-8"]}'`. — Safe: exit 2 (unknown role), the row is unchanged, and `({}).agent` is still undefined in the CLI process. — backend
- [ ] **CLI SQL-shaped id:** `--allowed-models '{"agent":["x\"; drop table tiers; --"]}'`. — Safe: exit 0, and the string is stored verbatim as a jsonb array element (parameterised). `tiers` still exists, and the API ignores the id with one warning. — backend
- [ ] **Stored non-object:** `update tiers set allowed_models = '"claude-opus-4-8"' where slug = 'adv_1177'`, then a string, a number and `null`. `null` should be refused by `NOT NULL`. Put an org on `adv_1177` and resolve it (`adv-tenant.mts <org> <org>`). — Safe: the agent gets `[ 'claude-sonnet-4-6' ]` with a "malformed" warn. Never Opus, never a thrown error that costs the org its plan. — backend
- [ ] **Stored nested garbage:** `allowed_models = '{"agent":[1, {"id":"claude-opus-4-8"}, ["claude-opus-4-8"]]}'`. — Safe: the `agent` entry is dropped with a "can't read" warn naming `agent`, and the result is defaults only. — backend

## §3 — Concurrency & races

- [ ] Run two `tier apply --env local --json` in parallel (`(cmd & cmd & wait)`), after first hand-drifting `plus` (`update tiers set allowed_models='{}' where slug='plus'`). — Safe: both exit 0 (or one reports a conflict cleanly). Afterwards `plus` holds `{"agent":["claude-haiku-4-5-20251001"]}` and a third run is all `noop`. — backend
- [ ] **Bounded staleness:** with the API running and the e2e org on `adv_1177` listing Opus, run `tier update --allowed-models '{}'`. — Safe: the API's tier cache (`CACHE_TTL_MS` = 60 s, `tier.service.ts:23`) serves the old list for at most 60 s. `EntitlementService.modelEntitled(org, "agent", "claude-opus-4-8")` from a fresh process returns `false` at once. Document whether 60 s is acceptable for a downgrade; it matches the toolpack entitlement window. — backend

## §4 — Auth & permission boundaries

- [ ] **app-dev without `--yes`:** `npx portalops tier update --env app-dev --slug acme_enterprise --allowed-models '{}' --json`. — Safe: exit 5 (confirmation-required) before any DB or network write. — backend
- [ ] **prod without `--confirm-prod`:** `npx portalops tier update --env prod --slug acme_enterprise --allowed-models '{}' --yes --json`. — Safe: exit 5, with nothing written. Use a slug that doesn't exist, so even a guard bypass is a 404. — backend
- [ ] **New flags vs. read allowlist:** `.claude/settings.local.json` (the project allowlist) allows no `portalops tier create|update` invocation, so the new flags stay prompt-gated. — Safe: `grep -n "portalops" .claude/settings.local.json` shows no tier entry. — backend

## §5 — Multi-tenant isolation

- [ ] **Interleaved tenants:** `adv-tenant.mts c03fd122-… 2bb6a4ed-…`. — Safe: every iteration gives the `standard` org `[ 'claude-sonnet-4-6' ]` and `opus entitled: false`, and the `enterprise` org all three with `true`. Neither list leaks into the other through the slug cache. — backend
- [ ] **Unknown org:** `adv-tenant.mts 00000000-0000-0000-0000-000000000000 00000000-0000-0000-0000-000000000000`. — Safe: it fails closed. It either throws (the pack checks' `resolvePolicy` behaviour) or resolves the default tier with the default only. Never Opus. — backend
- [ ] **Warn-dedupe across orgs:** run P9 for org `a`, then the same not-allowed selection for org `b` in one process (edit `organizationId`). — Safe: one warn per org, and org `a`'s dedupe never suppresses org `b`'s warning. The served model is the default for both. — backend
- [ ] **Live turn after a tenant moves:** move the e2e org from `enterprise` to `standard` (`update organizations set tier='standard' …`) and ask a portal **"What time is it?"**. Then move it back. — Safe: the turn answers on `claude-sonnet-4-6` (log `ai.usage`), with no error. The org's plan change takes effect without an API restart, because the cache is keyed by slug, not org.

## §6 — State & lifecycle abuse

- [ ] **P1:** a plan lists a retired model (`old-opus`, retired 2026-01-01). — Safe: `claude-sonnet-4-6`. A retired id is never served, even when listed and selected. — backend
- [ ] **P2:** a plan lists a `byoOnly` model and selects it on the platform account. — Safe: `claude-sonnet-4-6`. The lists govern platform-account selection only, and a BYO-only entry is never served on the platform's key. — backend
- [ ] **P3:** a plan lists, under `agent`, a model whose catalog roles exclude `agent` (`chart-only`). — Safe: `claude-sonnet-4-6`. A listing can't widen a model's roles. — backend
- [ ] **P6:** a plan lists Opus under `chart_codegen` only, and the agent selects Opus. — Safe: `claude-sonnet-4-6`. Lists are per role. — backend
- [ ] **P9:** a plan lists an id the catalog doesn't hold, and selects it. — Safe: `claude-sonnet-4-6`, plus one unknown-id warn and one not-entitled warn. — backend
- [ ] **Default moved by the install:** set `AI_MODEL_AGENT=claude-opus-4-8` in `.env` and restart. A `standard` org's agent turn then runs on Opus. — Expected by design: the role default is always allowed, so an install that moves a default moves it for every plan. Record that this is an operator pricing decision (`docs/TIER_PRICING_MODEL.md` §7 step 1 says to re-price), not an entitlement bypass. Restore `.env` afterwards. — backend
- [ ] **Model removed from the catalog after listing:** `enterprise` lists Haiku; run P-style resolution with a catalog that omits Haiku. — Safe: Haiku is dropped from the list with one warn, the API boots, and the org keeps its default. — backend

## §7 — Misuse sequences

- [ ] **Replace, not merge:** `adv_1177` lists `{"agent":[…opus]}`, then an operator runs `tier update --allowed-models '{"chart_codegen":["claude-sonnet-4-6"]}'`. — Safe: the row is exactly `{"chart_codegen":["claude-sonnet-4-6"]}`, so the agent list is gone. This matches `COMMANDS.md` ("replaces the whole map"). The probe checks the doc tells the truth, since an operator expecting a merge silently drops a deal's models. — backend
- [ ] **Typo'd id accepted:** `tier update --allowed-models '{"agent":["claude-opsu-4-8"]}'`. — Safe: the CLI accepts it (it can't see the env's catalog), and the API ignores it with one warn. The org keeps the default and never errors. Record whether the CLI should warn. — backend
- [ ] **Hand-edit a catalog tier:** `tier update --slug pro --allowed-models '{}'`, then `tier apply`. — Safe: `apply` reverts `pro` to the catalog list. A catalog tier's models live in `tier-catalog.ts`, so the hand edit doesn't stick. — backend
- [ ] **`byoModelCredentials` without lists:** `tier update --byo-model-credentials true` on `adv_1177` (`{}`). — Safe: stored `t`, nothing reads it yet (#1181), and no model beyond the defaults is served. — backend

---

## Findings

| Probe | Observed | Severity | Disposition |
|---|---|---|---|
| §2 CLI prototype key: `--allowed-models '{"__proto__":{"agent":["claude-opus-4-8"]}}'` | Exit **0**: the schema dropped the key, so the update replaced the tier's map with `{}` and wiped its Opus listing. No prototype pollution (`({}).agent` undefined), and it failed closed (defaults only). The stored `{"__proto__":[…],"agent":[…]}` likewise dropped the key **without** the can't-read warning. `constructor` was already refused (exit 2). | low | fixed-in-PR (58656b9c): role keys are checked by name. The CLI exits 2 naming `__proto__`, and the API drops it with the warning. Both re-walked live. |
| §3 bounded staleness | A fresh process sees a shrunk list at once. A running API keeps its slug cache up to 60 s (`CACHE_TTL_MS`, `tier.service.ts:23`); the CLI can't clear another process's cache. Same window as toolpack entitlements. | low | decision for the reviewer: accept the 60 s window, or file a follow-up |
| §4 app-dev / prod guards | Not walked: auto mode refused running write commands against deployed envs, even ones meant to be refused. The guard runs before any read or write in `withTierStore` (`tier.ts`), and `tier.test.ts` "tier write guard (#241 case 20)" covers it for `tierCreate`. | — | manual: the reviewer runs both commands (they target a nonexistent slug) |
| §6 default moved by the install | With `AI_MODEL_AGENT=claude-opus-4-8`, every plan's agent default is Opus; a `standard` org selecting Sonnet is then "not allowed" and served Opus. | — | by design: the role default is always allowed. It's a pricing decision for the operator (`TIER_PRICING_MODEL.md` §7 step 1), not a bypass |
| §7 typo'd id accepted | `claude-opsu-4-8` stored with exit 0; the API ignores it with one warn and the org keeps the default. | low | decision for the reviewer: accept (the CLI can't see the env's catalog), or file a follow-up for a CLI warning against the built-in catalog |

## Sign-off

- [ ] Every probe walked; findings resolved or waived with a reason
- [ ] Date and name: confirmed against my own running stack

## Bug-filing template

Section: · Probe: · Expected (safe): · Got: · Repro: · Identifiers (tier slug / org id / model id):
