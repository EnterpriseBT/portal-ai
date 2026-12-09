# Tier model entitlements — Spec

**Issue:** [EnterpriseBT/portal-ai#1177](https://github.com/EnterpriseBT/portal-ai/issues/1177) · **Epic:** #1175 · **Discovery:** `docs/TIER_MODEL_ENTITLEMENTS.discovery.md` · epic decisions in `docs/AI_MODEL_CONTROL.discovery.md`

This spec makes the models an org may use on the platform's account a tier entitlement. It adds `allowedModels` (an explicit per-role list of catalog ids) and `byoModelCredentials` to the tier model, table, catalog and `tier apply`. It adds one predicate that the resolver enforces, re-runs the pricing model at each tier's allowed models, and updates Help.

## Key decisions (flag for review)

1. **Explicit per-role lists, no wildcard** (discovery D1, confirmed). A role a tier doesn't list gets its default only. The default is always allowed. An id the install lacks is ignored with a warn.
2. **Custom tiers name their models** (D6). `tier create` / `tier update` gain `--allowed-models` and `--byo-model-credentials`. *Corrected during implementation:* a residency install can't run `portalops`, so its organizations use each role's default (`AI_MODEL_<ROLE>`); choice there is #1249.
3. **The resolver stays synchronous.** The tier's list arrives with the selection, so `resolveModel` checks it purely. #1179 loads the selection and the policy asynchronously, as it must anyway to read the selection, and passes both in. This replaces discovery's "resolver gains an async lookup": the `streamText` wrapper returns synchronously (`ai.service.ts:612`), so an async resolver would ripple into every portal caller.
4. **`AI_MODEL_NOT_ENTITLED` moves to #1179**, the ticket that throws it. Discovery put it here. An error code with no thrower is dead surface, and this ticket ships `EntitlementService.modelEntitled` for #1179's route to call.
5. **Catalog values:**
   - `standard` `{}`;
   - `plus` `{ agent: [Haiku] }`;
   - `pro` `{ agent: [Haiku, Opus] }`;
   - `enterprise` all three SaaS ids on every role;
   - `byoModelCredentials` true on `plus`, `pro` and `enterprise`.

   Discovery's "Plus: Haiku for the setup roles" is dropped, because Haiku is already their SaaS default.
6. **Turn caps are unchanged** at 9 / 13 / 26 / unlimited. Pro's Opus-agent ceiling is stated in the pricing doc and priced by #1227. The epic's prod release waits on #1227, or trims Pro's `agent` list with `tier apply` (discovery Q1).
7. **Custom tiers default to `{}` and `false`**, so a negotiated deal opts in explicitly.
8. **A malformed stored `allowedModels` fails closed to defaults.** The tier keeps working, and the warning is logged.

## Scope

### In scope
1. `AllowedModelsSchema` plus the two fields on `TierEntitlementsSchema`, `TierSchema` and `TierCatalogEntrySchema`, with catalog values.
2. A migration adding `allowed_models` and `byo_model_credentials` to `tiers`; the Drizzle table and the type checks.
3. `TierService.tierPolicyFromRow` maps both fields.
4. `tierEntriesForRole` (the predicate) in the AI catalog config; `EntitlementService.modelChoices` / `modelEntitled`; the `selection` seam on `AiService.resolveModel`.
5. `portalops`:
   - `CONVERGED_POLICY_FIELDS`, the `tables.ts` mirror and a canonical `eqJson`;
   - `buildTierCreateValues` defaults;
   - `--allowed-models` / `--byo-model-credentials` on `tier create` and `tier update`.
6. `docs/TIER_PRICING_MODEL.md` §1, §3, §5 and §7 re-run.
7. Help (glossary, FAQ), the Helm README note and the release note.

### Out of scope
- The org's saved selection, its table, the picker, the save route and its refusal, and the downgrade notice (#1179).
- Org-account enforcement: `byoModelCredentials`, `byoOnly` and reach (#1181). This ticket only stores the flag.
- Price amounts (#1227, Stripe), and model lists on the site's tier cards (#1183). `PublicSiteTierSchema` is untouched.

## Surface

### `packages/core/src/models/tier.model.ts`

```ts
import { AI_MODEL_ROLES } from "../registries/ai-model-roles.js";

/** #1177: extra catalog ids each role may use on the platform's account.
 *  A role left out gets its default only; the default is always allowed.
 *  Ids are data (like builtinToolpacks): one the install lacks is ignored. */
export const AllowedModelsSchema = z.partialRecord(
  z.enum(AI_MODEL_ROLES),
  z.array(z.string().min(1))
);
export type AllowedModels = z.infer<typeof AllowedModelsSchema>;
```

- `TierEntitlementsSchema` gains `allowedModels: AllowedModelsSchema` and `byoModelCredentials: z.boolean()`.
- `TierSchema` gains the same two fields.
- The JSDoc says the lists govern platform-account selections only, and that `byoModelCredentials` gates org-account selections (#1181).

### `packages/core/src/registries/tier-catalog.ts`

`TierCatalogEntrySchema` gains `allowedModels: AllowedModelsSchema` and `byoModelCredentials: z.boolean()`. The values are below. Ids are strings, because the model catalog is install config. The API test below holds them against the SaaS catalog.

| Slug | `allowedModels` | `byoModelCredentials` |
|---|---|---|
| standard | `{}` | false |
| plus | `{ agent: ["claude-haiku-4-5-20251001"] }` | true |
| pro | `{ agent: ["claude-haiku-4-5-20251001", "claude-opus-4-8"] }` | true |
| enterprise | every role → `["claude-sonnet-4-6", "claude-opus-4-8", "claude-haiku-4-5-20251001"]` | true |

### `apps/api/src/db/schema/tiers.table.ts` and `type-checks.ts`

```ts
allowedModels: jsonb("allowed_models").$type<AllowedModels>().notNull().default({}),
byoModelCredentials: boolean("byo_model_credentials").notNull().default(false),
```

The existing bidirectional `IsAssignable` guard (`type-checks.ts:193-202`) covers both fields.

### `apps/api/src/services/tier.service.ts`

`tierPolicyFromRow` adds the following to `entitlements`:

```ts
allowedModels: parseAllowedModels(row),   // safeParse; on failure warn {slug} and return {}
byoModelCredentials: row.byoModelCredentials,
```

### `apps/api/src/config/ai-catalog.config.ts`

```ts
/** #1177: the entries a tier lets `role` use on the platform's account at
 *  `now`: (entriesForRole ∩ the tier's list for the role) ∪ the role default.
 *  Ids not in the catalog are skipped with a warn, once per id per process;
 *  retired and byoOnly ids are dropped silently (entriesForRole). */
export function tierEntriesForRole(
  role: AiModelRole,
  allowed: AllowedModels,
  now: number = Date.now(),
  config: AiConfig = getAiConfig()
): AiCatalogEntry[];
```

The default comes first, followed by the listed entries in catalog order, with no duplicates.

### `apps/api/src/services/entitlement.service.ts`

```ts
/** #1177: the models the org's tier lets `role` use on the platform's account. */
static async modelChoices(organizationId: string, role: AiModelRole): Promise<AiCatalogEntry[]>;
/** #1177: whether `modelId` is among them. #1179's save route refuses on false. */
static async modelEntitled(organizationId: string, role: AiModelRole, modelId: string): Promise<boolean>;
```

Both go through `resolvePolicy` and fail closed the same way: an unresolvable policy throws.

### `apps/api/src/services/ai.service.ts`

```ts
/** A platform-account selection with the tier list that admits it (#1179 fills it). */
export interface AiPlatformSelection {
  modelId: string;
  allowedModels: AllowedModels;
}

export interface AiCallContext {
  role: AiModelRole;
  organizationId?: string;
  /** #1177: checked against `tierEntriesForRole`; absent → the default. */
  selection?: AiPlatformSelection;
}
```

`resolveModel` stays synchronous:
- It serves the selected entry when that entry is in `tierEntriesForRole(role, selection.allowedModels, now)`.
- Otherwise it serves the role default and logs `ai.selection_not_entitled` at warn, with `{ role, organizationId, modelId }`.
- `roleEntry` is unchanged and remains the default lookup.
- The three wrappers don't change. They pass `organizationId` today and gain `selection` in #1179.

### `packages/devops-cli`

- `CONVERGED_POLICY_FIELDS` (`commands/tier.ts:62`) gains `"allowedModels"` and `"byoModelCredentials"`, with a #1177 comment.
- `tables.ts` gains `allowedModels: jsonb("allowed_models").$type<Record<string, string[]>>().notNull()` and `byoModelCredentials: boolean("byo_model_credentials").notNull()`.
- `eqJson` becomes a canonical comparison that sorts object keys recursively before stringifying. Array order stays significant.
- `buildTierCreateValues` sets `allowedModels: input.allowedModels ?? {}` and `byoModelCredentials: input.byoModelCredentials ?? false`.
- `TierWriteInput` gains `allowedModels?: AllowedModels` and `byoModelCredentials?: boolean`.
- `tier create` and `tier update` (`bin.ts:427,447`) gain two flags:
  - `--allowed-models <json>`, parsed with `AllowedModelsSchema`; invalid JSON or an invalid shape exits `2` and names the problem;
  - `--byo-model-credentials <true|false>`, where anything else exits `2`.
- `tier update` writes only the flags provided, as it already does for its other fields.

## Migration

`npm run db:generate -- --name tier-model-entitlements` produces `0150_tier-model-entitlements.sql`, which adds two columns with defaults. It is expand-only, so `lint:migrations` passes. The `.sql`, `meta/_journal.json` and the snapshot are committed together.

## Seed

There's no seed change. `seedTiers` (`seed.service.ts`) inserts `standard` from the catalog, so it picks up the new fields automatically. Existing rows get the column defaults until `tier apply` converges them.

## TDD test plan

Run per package with `npm run test:unit` (and `npm run test:integration` in `apps/api`), narrowed with `-- --testPathPattern`. Never run jest directly.

### core
- **`packages/core/src/__tests__/models/tier.model.test.ts`**:
  - `AllowedModelsSchema` accepts a partial map and `{}`;
  - it rejects an unknown role key, an empty id and a non-array value;
  - the entitlements schema requires both fields.

  (5)
- **`packages/core/src/__tests__/registries/tier-catalog.test.ts`**:
  - the field mirror includes both fields;
  - per role, each public tier's list contains the one below it, ordered by `displayOrder`;
  - `byoModelCredentials` is false on `standard` and true on the paid and enterprise tiers.

  (3)

### api
- **`apps/api/src/__tests__/config/ai-catalog.config.test.ts`** for `tierEntriesForRole`:
  - `{}` gives the default only;
  - a listed id adds its entry;
  - the default isn't duplicated when listed;
  - an unknown id is skipped and warns once across two calls;
  - a retired id and a `byoOnly` id are dropped;
  - an id listed under a role its entry doesn't serve is dropped;
  - the order is the default, then catalog order.

  (7)
- **`apps/api/src/__tests__/config/tier-catalog-models.test.ts`** (new), against `DEFAULT_CATALOG`:
  - every id in `TIER_CATALOG.allowedModels` exists for the role it's listed under;
  - no listed id is retired.

  (2)
- **`apps/api/src/__tests__/services/tier.service.test.ts`**:
  - the policy carries both fields;
  - a malformed stored map maps to `{}` and warns.

  (2)
- **`apps/api/src/__tests__/services/entitlement.service.test.ts`**:
  - `modelChoices` follows the org's tier;
  - `modelEntitled` is true for the default on `standard`, and true for Opus on `pro` but false on `plus`;
  - an unresolvable policy throws.

  (4)
- **`apps/api/src/__tests__/services/ai.service.test.ts`**:
  - no selection gives the default;
  - an entitled selection serves that model, and the attribution names it;
  - a non-entitled selection serves the default and logs `ai.selection_not_entitled`;
  - a selection of a retired id gives the default.

  (4)
- **`apps/api/src/__tests__/__integration__/db/tier-entitlements-schema.integration.test.ts`**:
  - a raw INSERT gets `{}` and false;
  - a jsonb map round-trips.

  (2)

### devops-cli
- **`packages/devops-cli/src/__tests__/tier.test.ts`**:
  - both fields are converged (the #701 guard passes);
  - an `allowedModels` drift is converged;
  - a key-reordered map is no change;
  - a reordered array is a change;
  - `buildTierCreateValues` defaults;
  - `--allowed-models` valid, invalid JSON (exit 2) and unknown role (exit 2);
  - `--byo-model-credentials` with a bad value (exit 2);
  - `update` with only `--allowed-models` writes only that field.

  (10)
- **`tables-parity.test.ts`**: unchanged, and passes with the mirror.

### web
- TierPolicy fixtures in `apps/web/src/__tests__/TierCard.component.test.tsx` and `SubscriptionBilling.component.test.tsx` gain the two fields. There are no new cases.

### content
- The `help-findability` case "which AI models does my plan include" finds the new FAQ entry. (1)

**Totals ≈ 40 cases.**

## Acceptance criteria

- [ ] A platform-account selection outside the org's tier is never served: `resolveModel` serves the default, whatever selection it's given.
- [ ] Each role's default is allowed on every tier without being listed. `standard` (`{}`) resolves every role to its default.
- [ ] An id the install's catalog doesn't hold is ignored with one warning, not an error. A retired id is never served.
- [ ] `tier apply` converges `allowedModels` and `byoModelCredentials` on local, app-dev and prod, and a re-run reports no changes.
- [ ] `tier create` / `tier update` set both fields on a custom tier; bad input exits 2.
- [ ] Each tier's `agentTurnsPerDay` is unchanged and generous. `docs/TIER_PRICING_MODEL.md` §5 states T1–T3 for each tier at its costliest allowed agent model: Sonnet for `standard` and `plus`, Opus for `pro`.
- [ ] Help names AI models as a plan entitlement, and the FAQ says which models each plan includes.

## Risks & rollback

- **Pro's margin at Opus.** Pro's all-cold ceiling reaches $483.1 against T2's $198 (Opus's newer tokenizer makes a turn ≈ 2.17× Sonnet's, not discovery's 1.67×, so not discovery's $403). This is detected by the §5 re-run itself. Mitigation: #1227's price, or trimming Pro's `agent` list in a catalog PR plus `tier apply`. No code rollback is needed.
- **A typo'd id silently degrades a tier.** The SaaS id test catches it in CI. A residency custom tier warns once at resolve.
- **Fail modes.**
  - Platform selections fail closed to the default, never to a refusal of AI.
  - `EntitlementService` throws on an unresolvable policy, as it does for packs.
  - The turn ceiling stays fail-open on Redis loss.
- **Rollback.** The migration is expand-only. Reverting the code leaves two unread columns, and `tier apply` ignores fields the CLI no longer converges.

## Files touched

- **core:**
  - `src/models/tier.model.ts`
  - `src/registries/tier-catalog.ts`
  - `src/content/glossary.util.ts`
  - `src/content/faq.util.ts`
  - tests: `models/tier.model.test.ts`, `registries/tier-catalog.test.ts`, help findability
- **api:**
  - `src/db/schema/tiers.table.ts`
  - `src/db/schema/type-checks.ts` (unchanged unless the guard needs the import)
  - `drizzle/0150_tier-model-entitlements.sql` plus its meta
  - `src/services/tier.service.ts`
  - `src/services/entitlement.service.ts`
  - `src/config/ai-catalog.config.ts`
  - `src/services/ai.service.ts`
  - tests: `config/ai-catalog.config.test.ts`, `config/tier-catalog-models.test.ts` (new), `services/tier.service.test.ts`, `services/entitlement.service.test.ts`, `services/ai.service.test.ts`, the integration schema test
- **devops-cli:**
  - `src/commands/tier.ts`
  - `src/tables.ts`
  - `src/bin.ts`
  - `COMMANDS.md`
  - `src/__tests__/tier.test.ts`
- **web:** the two TierPolicy test fixtures.
- **Docs:**
  - `docs/TIER_PRICING_MODEL.md`
  - `deploy/helm/portalai/README.md`
  - `release-notes/unreleased/1177-tier-model-entitlements.md` (`kind: feature`)

## Next step

`docs/TIER_MODEL_ENTITLEMENTS.plan.md` sequences this into about six TDD slices on this branch:
1. core schema and catalog;
2. migration, table and `TierService`;
3. CLI convergence and flags;
4. the predicate, `EntitlementService` and the resolver seam;
5. the pricing re-run;
6. Help, the Helm README and the release note.
