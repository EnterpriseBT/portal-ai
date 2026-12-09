# Tier `--cta` / `--overage` validation — Condensed design (#1251)

**Issue:** [EnterpriseBT/portal-ai#1251](https://github.com/EnterpriseBT/portal-ai/issues/1251) · Bug · **small / condensed** (discovery + spec + plan + smoke in one doc).

**Why.** `portalops tier create` / `tier update` pass `--cta` and `--overage` straight to the database. A bad value is stopped only by the `tiers_cta_check` / `tiers_overage_check` CHECK constraints. It then surfaces as exit **1** (`UNKNOWN`), with the generated SQL and its parameters in the `--json` error, after the env guard and a DB round trip. The CLI contract says a bad flag value is a usage error: exit **2**, nothing run (`packages/cli-env/src/errors.ts`). Only `packages/devops-cli` changes.

## Current shape

| Piece | Location | Note |
|---|---|---|
| `--cta <kind>` / `--overage <mode>` on `tier create` | `packages/devops-cli/src/bin.ts:436`, `:439` | no argParser; help text lists the values |
| Same on `tier update` | `bin.ts:451`, `:454` | same |
| `writeInput` | `bin.ts:415` | passes `o.cta` / `o.overage` through as `string` |
| `TierWriteInput.cta` / `.overage` | `src/commands/tier.ts:387–388` | typed `string` |
| Create defaults | `tier.ts:412` (`overage ?? "hard-deny"`), `:424` (`cta ?? "contact"`) | |
| The allowed values | `packages/core/src/models/tier.model.ts:48` `TierCtaSchema` (`subscribe`/`contact`/`none`), `:38` `OverageSchema` (`hard-deny`/`soft-alert`) | the same sets the CHECK constraints hold |
| Usage-error precedent | `bin.ts:342–348` (`service scale` count → `InvalidArgumentError`) | commander maps it to exit 2 before the action runs |
| Exit-2 test precedent | `src/__tests__/bin.test.ts:271` | `runCli([...])` → `toBe(2)` |

## Decision — where the check lives

- **A. Commander argParser per flag**, built from core's `TierCtaSchema` / `OverageSchema`. Exit 2 before the env guard or any I/O. One source for the values (core), and commander's message names the flag.
- **B. Validate in `tierCreate` / `tierUpdate`.** Exit 2 via a typed usage error, but only after the store opens and the guard runs.

**Decision: A.** The flag is the usage boundary, and every other parse failure in this CLI already happens there. A single helper `parseEnumFlag(schema)` in `src/commands/tier.ts` returns the parser, and its `InvalidArgumentError` lists the allowed values (`must be one of: subscribe, contact, none`). `TierWriteInput.cta` / `.overage` narrow to `TierCta` / `Overage`, so a later caller can't skip it. The helper goes at the end of `tier.ts`, because the epic branch adds parsers near `buildTierCreateValues` and keeping them apart avoids a merge conflict.

## Decision — subscribe with no price (added during smoke)

Smoke found the same failure one level up. `--cta subscribe` is a valid value, but without a price it breaks `tiers_cta_price_check` (`apps/api/src/db/schema/tiers.table.ts:116–121`) and exits 1 with the raw SQL. Commander can't see this rule, because it spans two flags and, on update, the stored row.

**Decision:** `tierCreate` / `tierUpdate` check the row as it would be after the write. Update takes the given fields over the stored ones, so a price already on the row counts and clearing it is refused. If the result is `subscribe` with no price, they throw `TierSubscribeNeedsPriceError` (`TIER_SUBSCRIBE_NEEDS_PRICE`), mapped to exit **2** in `src/output.ts` and listed in `COMMANDS.md`'s exit table, before any write. It runs after the env guard, since it needs the stored row.

## Plan — one slice

**Files**
- Edit: `packages/devops-cli/src/commands/tier.ts`. Add `parseEnumFlag` (exported, end of file) and narrow the `TierWriteInput` types.
- Edit: `packages/devops-cli/src/bin.ts`. Pass `parseEnumFlag(TierCtaSchema)` / `parseEnumFlag(OverageSchema)` as the argParser on all four options. Narrow `TierWriteFlags.cta` / `.overage`.
- Edit: `packages/devops-cli/COMMANDS.md`. The create/update entries say that an unlisted `--cta` / `--overage` value is a usage error (exit 2).
- Release note: none. `packages/devops-cli` isn't release-note-gated, and nothing changes for app users.

**Tests** (`cd packages/devops-cli && npm run test:unit`)
- `src/__tests__/tier.test.ts`: `parseEnumFlag` accepts each allowed value of both schemas and refuses `bogus`, `""` and `Contact` (case), with a message listing the values.
- `src/__tests__/tier.test.ts`: a subscribe card needs a price. Create and update with none are refused and nothing is written; a price on the row or in the flags goes through; clearing the price on a subscribe row is refused; `exitCodeFor` → 2.
- `src/__tests__/bin.test.ts`: `tier create` / `tier update` with `--cta bogus`, and each with `--overage bogus`, → exit **2** on `--env local`, before any store opens (the existing harness has no DB).
- Then `npm run lint`, `npm run type-check`, `npm run format:check` in `packages/devops-cli`.

## Smoke (manual, against your dev stack)

1. `npm run build --workspace=packages/devops-cli` (npx runs `dist/`).
2. `npx portalops tier create --env local --slug smoke_1251 --display-name "Smoke 1251" --yes --json` → exit 0.
3. `npx portalops tier update --env local --slug smoke_1251 --cta bogus --yes --json; echo $?` → **2**. Stderr reads `error: option '--cta <kind>' argument 'bogus' is invalid. must be one of: subscribe, contact, none`, and no SQL appears anywhere.
4. Same with `--overage bogus` → **2**, naming `hard-deny, soft-alert`.
5. `tier create --slug smoke_1251b … --cta bogus` → **2**, and `select count(*) from tiers where slug='smoke_1251b'` is 0.
6. `tier update --slug smoke_1251 --cta none --overage soft-alert --yes --json` → exit 0, and the row shows `none` / `soft-alert`. (`subscribe` also needs a `--stripe-price-id`; without one, `tiers_cta_price_check` refuses it.)
7. `tier create --slug smoke_1251c --display-name S --cta subscribe --yes --json` → exit **2**, `{"error":{"code":"TIER_SUBSCRIBE_NEEDS_PRICE",…}}`, and no `smoke_1251c` row.
8. `tier update --slug smoke_1251 --cta subscribe --yes --json` → exit **2**, same code. Then the same command with `--stripe-price-id price_smoke` → exit 0, and the row shows `subscribe` / `price_smoke`.
9. Reset: `delete from tiers where slug like 'smoke_1251%'`.

## Out of scope

- The `UNKNOWN` envelope carrying raw SQL for *other* DB failures (a general error-mapping concern across `execute`). Here the fix removes the path that reached it; file separately if it shows up elsewhere.
- Validating other free-text tier flags (`--display-name`, `--description`, `--stripe-price-id`), which have no enum.
