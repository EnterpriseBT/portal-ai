# Tier feature switches on `tier create` / `tier update` — Condensed design (#1279)

**Issue:** [EnterpriseBT/portal-ai#1279](https://github.com/EnterpriseBT/portal-ai/issues/1279) · Feature · **small / condensed** (discovery + spec + plan + smoke in one doc). Child of epic #1175; branches from and merges into `epic/ai-model-control`.

**Why.** A residency install has no billing, so an operator gives its organizations a plan with `portalops tier create` (#241). That command can't set the plan's two feature switches: `advanced_view_filters` (SQL view filters and their suggester, #644) and `custom_rbac` (custom roles and groups, #622). Both stay at their fail-closed `false`, and the Helm README's step 8 tells operators to flip one with SQL. This adds a flag for each to `tier create` and `tier update`, the way #1177 added `--byo-model-credentials`. Only `packages/devops-cli` and two docs change.

## Current shape

| Piece | Location | Note |
|---|---|---|
| Write input | `packages/devops-cli/src/commands/tier.ts` `TierWriteInput` | has `byoModelCredentials?: boolean` (#1177); no switch fields |
| Create values | `tier.ts` `buildTierCreateValues` | sets `byoModelCredentials ?? false`; omits `customRbac` / `advancedViewFilters`, so the DB default `false` applies |
| Update sets | `tier.ts` `buildTierUpdateSets` | writes only the listed fields that are present |
| Boolean parsing | `tier.ts` `parseBooleanFlag` | `true`/`false`, else commander `InvalidArgumentError` → exit 2 |
| Flags | `packages/devops-cli/src/bin.ts` `tier create` / `tier update`, `TierWriteFlags`, `writeInput` | `--byo-model-credentials <true\|false>` is the precedent |
| Audit | `tier.ts` `tierCreate` / `tierUpdate` → `recordAudit` | update logs the written field names, so new fields are audited with no extra code |
| Entitlements read | `apps/api/src/services/entitlement.service.ts` `resolvePolicy` | plans cached 60 s per instance; `TierFreshnessService` clears the cache within ~5 s of a `tiers` change (#1252), so a CLI write reaches the app with no extra code |
| Docs | `packages/devops-cli/COMMANDS.md` (`tier create` / `tier update`); `deploy/helm/portalai/README.md` step 8 | step 8 runs `update tiers set advanced_view_filters = true` |

## Decision — flag shape

The options were one flag per switch (`--advanced-view-filters <true|false>`, `--custom-rbac <true|false>`), or a repeatable `--feature <name>=<bool>`. The choice is **one flag per switch, `<true|false>`**, parsed by the existing `parseBooleanFlag`. It matches `--byo-model-credentials`, reads plainly in a runbook, and can't name a switch that doesn't exist. `--no-x` negation is rejected because commander's negatable booleans can't tell "not given" from `false` on update. With a flag left out, create writes `false` and update leaves the plan unchanged. Custom toolpacks stay always on for a custom tier, as today.

## Decision — catalog tiers (code review)

`tier update` accepted any slug, so a switch set on a catalog tier (`standard`, …) succeeded, was audited, and was silently reverted by the next `tier apply`, which converges `customRbac` / `advancedViewFilters` (and `cta`, `overage`, the AI model fields, the price) from the catalog. `tier update` now refuses a converged field on a catalog slug with `TIER_CATALOG_MANAGED` (exit 2), before the env guard or any connection; the catalog is in-repo, so no row is needed. Fields `tier apply` leaves alone (`description`, `visibleToOrganizationId`) still update.

## Plan — 1 slice

**Files:**
- `packages/devops-cli/src/commands/tier.ts`:
  - `TierWriteInput` gains `advancedViewFilters?` and `customRbac?`;
  - create writes `?? false`;
  - both join update's field list.
- `packages/devops-cli/src/bin.ts`: the two options on both commands, wired through `TierWriteFlags` / `writeInput`.
- `packages/devops-cli/COMMANDS.md`: both signatures, and one paragraph saying what each switch turns on.
- `deploy/helm/portalai/README.md` step 8: `--advanced-view-filters true --custom-rbac true` on the `tier create` line, in place of the SQL, so an install's plan offers what its organizations would otherwise lack with no billing to upgrade through.
- `release-notes/unreleased/1279-tier-feature-switches.md`: `kind: none`, since this is operator CLI only.

**Tests** (`npm run --workspace @portalai/devops-cli test:unit -- --testPathPattern tier|bin`):
- `src/__tests__/tier.test.ts`:
  - create defaults both switches to `false` and carries a `true`;
  - update writes only the switch given, and its audit lists it.
- `src/__tests__/bin.test.ts`: `--advanced-view-filters maybe` and `--custom-rbac maybe` exit 2 on both commands, before env resolution.

## Smoke (manual, against your dev stack)

1. `npx portalops tier create --env local --slug smoke_1279 --display-name "Smoke 1279" --advanced-view-filters true --cta none --yes`. The `tiers` row `smoke_1279` has `advanced_view_filters = t` and `custom_rbac = f`.
2. `npx portalai org set-tier <org-id> smoke_1279 --env local --yes`, then open Views → a view's editor. Its filter's **SQL** mode is enabled, not an upgrade prompt.
3. `npx portalops tier update --env local --slug smoke_1279 --custom-rbac true --yes`. `custom_rbac = t`, and `advanced_view_filters` is still `t`. Settings → Access now offers custom roles. `~/.portalai/audit.log`'s last line lists `customRbac`.
4. `npx portalops tier update --env local --slug smoke_1279 --custom-rbac maybe --yes` exits 2 with "must be true or false", and the row is unchanged.
5. Reset: set the org back to its previous tier, then delete `smoke_1279` with SQL. There's no `tier delete` command.

## Out of scope

- The plan's other `tiers` columns (allocations, rate limits, packs). The unlimited default fits an install.
- `tier apply`: catalog tiers already converge both switches from the catalog.
