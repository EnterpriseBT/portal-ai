# Tier writes: typed errors for database rule violations — Condensed design (#1255)

**Issue:** [EnterpriseBT/portal-ai#1255](https://github.com/EnterpriseBT/portal-ai/issues/1255) · Bug · **small / condensed** (discovery + spec + plan + smoke in one doc).

**Why.** Two `tiers` rules still reach the database from `portalops tier create` / `tier update`: a Stripe price another tier already holds (`tiers_stripe_price_id_unique`) and `--visible-to-org` on a public tier (`tiers_public_org_check`). Either one exits **1** with `{"error":{"code":"UNKNOWN","message":"Failed query: update \"tiers\" … params: …"}}`, which hides the reason and echoes the generated SQL and its parameters. #1251 fixed the same class for `--cta`, `--overage` and subscribe-without-price. Touches `packages/devops-cli` only.

## Current shape

| Piece | Location | Note |
|---|---|---|
| Price unique | `apps/api/src/db/schema/tiers.table.ts:107` | full UNIQUE: soft-deleted rows still hold their price |
| Public/org check | `apps/api/src/db/schema/tiers.table.ts:124–127` | `is_public = false OR visible_to_organization_id IS NULL` |
| Org FK | `apps/api/src/db/schema/tiers.table.ts:89` | `--visible-to-org` naming no org fails the FK the same way |
| Store reads | `packages/devops-cli/src/commands/tier.ts` `createTierStore().readAll` | live rows only (`isNull(tiers.deleted)`), full columns incl. `public` |
| Write checks | `tierCreate` / `tierUpdate` in the same file | slug exists / not found / subscribe-needs-price run against `rows` before the write |
| Error output | `packages/devops-cli/src/bin.ts:96` `execute`; `src/output.ts` `jsonError`, `exitCodeFor` | an error with no mapped `code` → `UNKNOWN`, exit 1, raw `message` |
| Driver errors | drizzle 0.45 `DrizzleQueryError` (`Failed query: …\nparams: …`) wrapping the postgres.js error in `.cause` (`code` = SQLSTATE, `constraint_name`, `detail`) | |

## Decision — check before writing, and map what still gets through

- **A. Pre-write checks only.** Clear messages, but every future rule (and the soft-deleted-price case, which `rows` can't see) still falls through to raw SQL.
- **B. One mapping in `execute` only.** Covers the whole class, but the messages are Postgres's.
- **C. Both.**

**Decision: C.**
1. **Pre-write checks** in `tierCreate` / `tierUpdate`, against `rows`, using the row as it would be after the write (#1251's pattern):
   - another live tier already holds the resulting `stripePriceId` → `TierPriceInUseError` (`TIER_PRICE_IN_USE`, exit **9**, conflict), naming that tier;
   - the tier is public and the resulting `visibleToOrganizationId` is set → `TierPublicNotScopableError` (`TIER_PUBLIC_NOT_SCOPABLE`, exit **2**). Create can't hit this, since custom tiers are never public.
2. **A fallback mapping** in `src/output.ts`, `fromDbError(err)`, applied in `execute`'s catch before printing. A `DrizzleQueryError` whose `cause` has a SQLSTATE becomes a typed error with no SQL or parameters. The message is the constraint name plus Postgres's own message and `detail`, which is the operator's own input:

   | SQLSTATE | code | exit |
   |---|---|---|
   | 23505 unique | `DB_UNIQUE_VIOLATION` | 9 |
   | 23503 foreign key | `DB_FOREIGN_KEY_VIOLATION` | 8 |
   | 23503 with `is still referenced` (code review) | `DB_REFERENCED_ROW` | 9 |
   | 23514 check, 23502 not-null | `DB_CHECK_VIOLATION` | 2 |
   | any other | `DB_ERROR` | 1 |

   It's in `execute`, so every `portalops` command gets it, not just `tier`; root `CLAUDE.md`'s exit-code line says so. Code review added three things. Postgres's `detail` is kept only for unique and foreign-key violations, which name the key; a check or not-null violation's detail is `Failing row contains (…every column…)`, so it's dropped. A raw postgres.js error (one drizzle didn't wrap) is mapped the same way. And `fromDbError` / `DbError` are exported from the package entry.

## Plan — one slice

**Files**
- Edit: `packages/devops-cli/src/commands/tier.ts`. Add the two errors and the checks in create/update.
- Edit: `packages/devops-cli/src/output.ts`. Add `fromDbError` and the `EXIT_CODES` entries.
- Edit: `packages/devops-cli/src/bin.ts`. `execute` maps through `fromDbError`.
- Edit: `packages/devops-cli/COMMANDS.md`. Add the new codes to the exit table and notes on `tier create` / `update`.
- No release note: no file under the four `src` roots the lint watches changes.

**Tests**
- `src/__tests__/tier.test.ts`:
  - update/create with a price another live tier holds → `TIER_PRICE_IN_USE`, nothing written;
  - the tier's own price kept → ok;
  - `--visible-to-org` on a public row → `TIER_PUBLIC_NOT_SCOPABLE`, nothing written;
  - on a non-public row → ok.
- `src/__tests__/bin.test.ts` (or a new `output.test.ts`): `fromDbError` maps each SQLSTATE to its code and exit, and the result's message contains neither `Failed query` nor `params:`. A non-DB error passes through unchanged.
- `npm run test:unit`, `lint`, `type-check`, `build` in `packages/devops-cli`.

## Smoke (manual, against your dev stack)

1. `npm run build --workspace=packages/devops-cli`. In `psql`, note `plus`'s `stripe_price_id` (`select slug, stripe_price_id, is_public from tiers`).
2. `npx portalops tier create --env local --slug smoke_1255 --display-name S --yes --json` → exit 0.
3. `tier update --env local --slug smoke_1255 --stripe-price-id <plus's price> --yes --json` → exit **9**, `TIER_PRICE_IN_USE` naming `plus`; the row's price is unchanged.
4. `tier update --env local --slug standard --visible-to-org <any org id> --yes --json` → exit **2**, `TIER_PUBLIC_NOT_SCOPABLE`; `standard` is unchanged.
5. `tier update --env local --slug smoke_1255 --visible-to-org org_does_not_exist --yes --json` → exit **8**, `DB_FOREIGN_KEY_VIOLATION`, and the message has no `Failed query` / `params:`.
6. Soft-delete a scratch tier holding `price_smoke_1255` in `psql`, then `tier update --slug smoke_1255 --stripe-price-id price_smoke_1255 --yes --json` → exit **9**, `DB_UNIQUE_VIOLATION` (the fallback; the pre-check can't see deleted rows).
7. Reset: `delete from tiers where slug like 'smoke_1255%'`.

## Out of scope

- Checking the org exists before writing: the FK fallback (exit 8) already names it, and an extra lookup adds a query for a rare case.
- `tier apply` conflicts: it converges the catalog in one transaction, and the fallback mapping covers it.
- `portalai` (admin-cli): a separate CLI with its own error path.
