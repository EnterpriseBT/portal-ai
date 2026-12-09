# `--allowed-models` unknown-id warning — Condensed design (#1253)

**Issue:** [EnterpriseBT/portal-ai#1253](https://github.com/EnterpriseBT/portal-ai/issues/1253) · Feature · **small / condensed** (discovery + spec + plan + smoke in one doc). Child of epic #1175; branch off `epic/ai-model-control`.

**Why.** `portalops tier update --allowed-models '{"agent":["claude-opsu-4-8"]}'` (a typo) exits 0 and stores the id. The API then ignores it with one warning in its own log (#1177), so the deal silently gets the default model, and the operator finds out only if someone reads API logs (#1177 adversarial §7). The CLI can't see a deployed env's catalog (`AI_MODEL_CATALOG` is API config), but the built-in SaaS ids are fixed in code. A warning against those catches the common typo without blocking ids an env's own catalog adds. Touches `packages/core` (where the ids live), `apps/api` (reads them) and `packages/devops-cli` (warns).

## Current shape

| Piece | Location | Note |
|---|---|---|
| Built-in catalog | `apps/api/src/config/ai-catalog.config.ts:208` `DEFAULT_CATALOG` | three `claude(id, displayName, reasoning?)` entries; the CLI can't import `apps/api` |
| Same ids, private | `packages/core/src/registries/tier-catalog.ts:85–88` `CLAUDE_SONNET` / `CLAUDE_OPUS` / `CLAUDE_HAIKU` / `ALL_SAAS_MODELS` | not exported |
| Role registry | `packages/core/src/registries/ai-model-roles.ts` | the shared home for AI-model vocabulary; the CLI already imports `AI_MODEL_ROLES` from `@portalai/core/registries` |
| Flag parser | `packages/devops-cli/src/commands/tier.ts` `parseAllowedModelsFlag` | validates shape and role keys; ids pass through |
| Output | `packages/devops-cli/src/bin.ts:99` `execute` | the payload goes to stdout (JSON with `--json`, pretty JSON without); errors go to stdout or stderr |
| Catalog-typo guard (issue's 2nd item) | `apps/api/src/__tests__/config/tier-catalog-models.test.ts` | **already done by #1177**: every `TIER_CATALOG` id is a `DEFAULT_CATALOG` entry serving its role, and none is retired |

## Decision — where the CLI gets the built-in ids

- **A. Move the ids into core.** Export `BUILTIN_AI_MODELS` (`{ id, displayName, reasoning }[]`) from `ai-model-roles.ts`. `DEFAULT_CATALOG` maps it through `claude(...)`, and the CLI imports it. `tier-catalog.ts` keeps its ids written out (code review): a plan's grant should change only by an edit there, never because the core list was reordered or extended. The API's `tier-catalog-models` test already holds each one to the catalog.
- **B. A copy in the CLI plus a parity test** against `DEFAULT_CATALOG`. But the CLI's tests can't import `apps/api` either, so the parity test would have to live in the API. That's two lists and a test to tie them.
- **C. Derive from `TIER_CATALOG`'s `enterprise` lists.** That couples the warning to one tier's contents.

**Decision: A.** Model ids are shared AI-model vocabulary, which is what `ai-model-roles.ts` holds. Connections, capabilities and role defaults stay in the API as install config: core gets only `id`, `displayName` and `reasoning`, the values `DEFAULT_CATALOG` already passes to `claude()`.

**The warning:** `tierCreate` / `tierUpdate` compute `unknownModelWarnings(input.allowedModels)`. That's one string per id not in `BUILTIN_AI_MODELS`, naming every role it was given for and saying it checked only the built-in list (an env's `AI_MODEL_CATALOG` replaces that list, so the check can over- or under-warn there). Each is written to stderr as `warning: …` before the env guard or any write, and the result gains `warnings: string[]` when any exist. The exit stays 0 and the id is stored. No warning is printed for built-in ids or when `--allowed-models` isn't given.

## Plan — one slice

**Files**
- Edit: `packages/core/src/registries/ai-model-roles.ts`. Add `BUILTIN_AI_MODELS` and `BUILTIN_AI_MODEL_IDS`.
- Edit: `apps/api/src/config/ai-catalog.config.ts`. `DEFAULT_CATALOG = BUILTIN_AI_MODELS.map(m => claude(m.id, m.displayName, m.reasoning))`.
- Edit: `packages/devops-cli/src/commands/tier.ts`. Add `unknownModelWarnings` and wire it into create/update (stderr plus `warnings`; the writer is injectable for tests).
- Edit: `packages/devops-cli/COMMANDS.md`. The custom-tier paragraph says the warning replaces "ignored by the API" as the operator's only signal.
- Release note: none. `packages/core/src` changes, but only registry data with no user-visible effect, so add `release-notes/unreleased/1253-allowed-models-warning.md` with `kind: none`.

**Tests**
- `packages/core/src/__tests__/registries/ai-model-roles.test.ts`: `BUILTIN_AI_MODELS` ids are unique, and `BUILTIN_AI_MODEL_IDS` matches them.
- `apps/api/src/__tests__/config/ai-catalog.config.test.ts`: `DEFAULT_CATALOG` ids equal `BUILTIN_AI_MODEL_IDS`, in order, every role, `byoOnly: false`, and Haiku has `reasoning: false`. The behaviour is unchanged.
- `packages/devops-cli/src/__tests__/tier.test.ts`:
  - create/update with a typo'd id → warning naming the id and role, `warnings` in the result, row written;
  - built-in ids only → no warnings key;
  - `{}` and no flag → no warnings.
- `npm run test:unit`, `lint`, `type-check` in core, api and devops-cli. Run the root `npm run build`, since core changed (relative imports in core need `.js`).

## Smoke (manual, against your dev stack)

1. `npm run build --workspace=packages/core && npm run build --workspace=packages/devops-cli`. Restart `npm run dev` so the API loads the rebuilt core.
2. `npx portalops tier create --env local --slug smoke_1253 --display-name S --yes --json` → exit 0, and no `warnings`.
3. `npx portalops tier update --env local --slug smoke_1253 --allowed-models '{"agent":["claude-opsu-4-8"]}' --yes --json` → exit 0. Stderr has `warning:` naming `claude-opsu-4-8` and `agent`, and stdout JSON has `"warnings":[…]`. `psql`: the row stores `{"agent":["claude-opsu-4-8"]}`.
4. The same with `'{"agent":["claude-opus-4-8"],"chart_codegen":["claude-haiku-4-5-20251001"]}'` → exit 0, with no warning and no `warnings`.
5. The same typo without `--json` → the pretty payload includes `warnings`, and the stderr line is there.
6. The API still boots with `AI model roles resolved … catalog: 3`, and a portal turn's `ai.usage` names `claude-sonnet-4-6` (DEFAULT_CATALOG unchanged).
7. `npx portalops tier apply --env local --dry-run --json` → all `noop` (tier lists unchanged).
8. Reset: `delete from tiers where slug = 'smoke_1253'`.

## Out of scope

- Reading a deployed env's catalog from the CLI. That needs the API's config or an endpoint; the warning text says the env may hold more.
- Failing on an unknown id. An env catalog (residency, #1176) can legitimately add ids.
- The issue's `TIER_CATALOG` typo check, already covered (above).
