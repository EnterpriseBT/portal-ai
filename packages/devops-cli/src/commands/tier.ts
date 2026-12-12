/**
 * `portalops tier apply` (#218) — converge declared tier rows to the
 * in-repo catalog (`@portalai/core/registries` → `TIER_CATALOG`).
 *
 * Policy lives in git; pricing lives in Stripe; apply is the join:
 * the Stripe phase is READ-ONLY lookup-key resolution (fail-closed on a
 * missing price), the DB phase is one transaction of upserts-by-slug for
 * declared slugs only. Rows the catalog doesn't name are never read
 * further, never written, never deleted — they surface once as
 * `unmanaged`. Validate-all-then-write, per the `vars apply` shape.
 */

import { randomUUID } from "node:crypto";

import { InvalidArgumentError } from "commander";
import { eq, isNull } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";

import {
  assertOperationAllowed,
  recordAudit,
  resolveEnvConnection,
  type EnvironmentDefinition,
} from "@portalai/cli-env";
import { AllowedModelsSchema, type AllowedModels } from "@portalai/core/models";
import {
  AI_MODEL_ROLES,
  BUILTIN_AI_MODEL_IDS,
  TIER_CATALOG,
  TIER_CATALOG_BY_SLUG,
  BuiltinToolpackSlugSchema,
  type TierCatalogEntry,
} from "@portalai/core/registries";
import type { Overage, TierCta } from "@portalai/core/models";

import {
  resolveStripeKey,
  stripePriceResolver,
  TierApplyMissingPricesError,
  type PriceResolver,
  type SecretReader,
} from "../stripe.js";
import { tiers } from "../tables.js";
import { fireSiteRebuild } from "../github-dispatch.js";
import type { MutateOptions } from "./vars.js";

/** `tier create` targeted a slug that already exists (#241). Maps to exit 9. */
export class TierAlreadyExistsError extends Error {
  readonly code = "TIER_ALREADY_EXISTS";
  constructor(readonly slug: string) {
    super(`A tier with slug "${slug}" already exists`);
    this.name = "TierAlreadyExistsError";
  }
}

/** The Stripe price is already another live tier's (#1255);
 *  `tiers_stripe_price_id_unique` would refuse it. Exit 9 (conflict). */
export class TierPriceInUseError extends Error {
  readonly code = "TIER_PRICE_IN_USE";
  constructor(
    readonly slug: string,
    readonly holder: string
  ) {
    super(
      `Stripe price is already tier "${holder}"'s; a price can back only one tier`
    );
    this.name = "TierPriceInUseError";
  }
}

/** `--visible-to-org` on a public (marketing-site) tier (#1255);
 *  `tiers_public_org_check` would refuse it. Exit 2. */
export class TierPublicNotScopableError extends Error {
  readonly code = "TIER_PUBLIC_NOT_SCOPABLE";
  constructor(readonly slug: string) {
    super(
      `Tier "${slug}" is public (on the marketing site), so it can't be scoped to one org; make a custom tier with tier create --visible-to-org instead`
    );
    this.name = "TierPublicNotScopableError";
  }
}

/** `tier update` setting a field `tier apply` converges, on a catalog tier
 *  (#1279): the next apply would revert it with no warning. Exit 2. */
export class TierCatalogManagedError extends Error {
  readonly code = "TIER_CATALOG_MANAGED";
  constructor(
    readonly slug: string,
    readonly fields: string[]
  ) {
    super(
      `Tier "${slug}" comes from the tier catalog, and tier apply would set ${fields.join(", ")} back on its next run: change the catalog (packages/core/src/registries/tier-catalog.ts), or make a custom tier with tier create`
    );
    this.name = "TierCatalogManagedError";
  }
}

/** A `subscribe` card with no Stripe price (#1251): the DB's
 *  `tiers_cta_price_check` would refuse it, so refuse it first. Exit 2. */
export class TierSubscribeNeedsPriceError extends Error {
  readonly code = "TIER_SUBSCRIBE_NEEDS_PRICE";
  constructor(readonly slug: string) {
    super(
      `Tier "${slug}" would be a subscribe card with no price: pass --stripe-price-id, or use --cta contact or none`
    );
    this.name = "TierSubscribeNeedsPriceError";
  }
}

/** `tier update`/`tier description` targeted a missing slug (#241). Exit 8. */
export class TierNotFoundError extends Error {
  readonly code = "TIER_NOT_FOUND";
  constructor(readonly slug: string) {
    super(`No tier with slug "${slug}"`);
    this.name = "TierNotFoundError";
  }
}

/** Catalog-owned policy fields, converged verbatim (order = render order).
 *  `stripePriceId` joins them after lookup-key resolution. */
export const CONVERGED_POLICY_FIELDS = [
  "displayName",
  "periodKind",
  "periodAnchorDay",
  "overage",
  "freeUnitsPerPeriod",
  "freeRatePerMin",
  "meteredUnitsPerPeriod",
  "meteredRatePerMin",
  "expensiveUnitsPerPeriod",
  "expensiveRatePerMin",
  // #498: the un-charged agent-turn ceiling is catalog-owned policy.
  "agentTurnsPerMin",
  "agentTurnsPerDay",
  "perToolCaps",
  "selectable",
  "builtinToolpacks",
  "customToolpacks",
  // #701: added to the catalog by #622 / #584 but never converged, so every
  // env kept whatever its migration (or nothing) wrote.
  "customRbac",
  // #644: advanced (SQL) curated-view filters entitlement.
  "advancedViewFilters",
  // #1177: AI model entitlements, catalog-owned like the pack list.
  "allowedModels",
  "byoModelCredentials",
  "maxSeats",
  // #241: the card CTA is catalog-owned policy. `description` and
  // `visibleToOrganizationId` are NOT here — they are operator/per-client
  // state a `tier apply` must never clobber.
  "cta",
  // #311: the marketing-site fields are catalog-owned policy too — flipping
  // a tier public is a catalog edit + apply, never a code change.
  "public",
  "displayOrder",
] as const;
type ConvergedPolicyField = (typeof CONVERGED_POLICY_FIELDS)[number];

export interface TierFieldChange {
  from: unknown;
  to: unknown;
}

export interface TierChange {
  slug: string;
  action: "insert" | "update" | "noop";
  /** Changed fields only (every field for an insert, `from: null`). */
  fields: Record<string, TierFieldChange>;
  /** The resolved env-local price id (null = not purchasable). */
  stripePriceId: string | null;
}

export interface TierApplyResult {
  dryRun: boolean;
  changes: TierChange[];
  /** Live tier slugs the catalog doesn't name — untouched by design. */
  unmanaged: string[];
}

/** The live-row shape apply reads (subset of the `tiers` row). */
export type TierRow = { slug: string; stripePriceId: string | null } & {
  [K in ConvergedPolicyField]: unknown;
};

/** DB seam — injectable for tests; the real store is drizzle-backed. */
export interface TierStore {
  readAll(): Promise<TierRow[]>;
  applyChanges(changes: TierChange[]): Promise<void>;
  /** Insert one custom tier row (#241 `tier create`). */
  createTier(values: Record<string, unknown>): Promise<void>;
  /** Update one tier by slug (#241 `tier update`). */
  updateTier(slug: string, sets: Record<string, unknown>): Promise<void>;
  /** Set/clear a tier's blurb by slug (#241 `tier description`). */
  setDescription(slug: string, value: string | null): Promise<void>;
  close(): Promise<void>;
}

/** `value` with every object's keys sorted, recursively. Array order is kept:
 *  it's part of the value. */
const canonical = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(canonical);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((k) => [k, canonical((value as Record<string, unknown>)[k])])
    );
  }
  return value;
};

/** jsonb-safe comparison (arrays/objects compared structurally). Object key
 *  order is ignored, since Postgres jsonb returns keys in its own order
 *  (#1177); array order is not. */
const eqJson = (a: unknown, b: unknown): boolean =>
  JSON.stringify(canonical(a ?? null)) === JSON.stringify(canonical(b ?? null));

/** Pure diff: catalog + live rows + resolved prices → changes. */
export function computeTierChanges(
  catalog: readonly TierCatalogEntry[],
  rows: TierRow[],
  prices: Map<string, string>
): { changes: TierChange[]; unmanaged: string[] } {
  const bySlug = new Map(rows.map((r) => [r.slug, r]));
  const declared = new Set(catalog.map((e) => e.slug));

  const changes: TierChange[] = catalog.map((entry) => {
    const target: Record<string, unknown> = {};
    for (const field of CONVERGED_POLICY_FIELDS) target[field] = entry[field];
    const stripePriceId = entry.stripeLookupKey
      ? (prices.get(entry.stripeLookupKey) ?? null)
      : null;
    target.stripePriceId = stripePriceId;

    const live = bySlug.get(entry.slug);
    if (!live) {
      return {
        slug: entry.slug,
        action: "insert" as const,
        fields: Object.fromEntries(
          Object.entries(target).map(([k, to]) => [k, { from: null, to }])
        ),
        stripePriceId,
      };
    }

    const fields: Record<string, TierFieldChange> = {};
    for (const [key, to] of Object.entries(target)) {
      const from = (live as Record<string, unknown>)[key];
      if (!eqJson(from, to)) fields[key] = { from, to };
    }
    return {
      slug: entry.slug,
      action:
        Object.keys(fields).length > 0
          ? ("update" as const)
          : ("noop" as const),
      fields,
      stripePriceId,
    };
  });

  const unmanaged = rows
    .filter((r) => !declared.has(r.slug))
    .map((r) => r.slug);

  return { changes, unmanaged };
}

/** Row values for an insert change — stamped `portalops`. */
export function insertValuesFor(change: TierChange): Record<string, unknown> {
  const values: Record<string, unknown> = {
    id: randomUUID(),
    created: Date.now(),
    createdBy: "portalops",
    slug: change.slug,
  };
  for (const [key, { to }] of Object.entries(change.fields)) values[key] = to;
  return values;
}

/** SET map for an update change — changed fields + audit stamps only. */
export function updateSetsFor(change: TierChange): Record<string, unknown> {
  const sets: Record<string, unknown> = {
    updated: Date.now(),
    updatedBy: "portalops",
  };
  for (const [key, { to }] of Object.entries(change.fields)) sets[key] = to;
  return sets;
}

/** The drizzle-backed store — one transaction for the whole apply. */
export function createTierStore(connectionString: string): TierStore {
  const client = postgres(connectionString, { max: 1 });
  const db = drizzle(client);
  return {
    async readAll() {
      const rows = await db.select().from(tiers).where(isNull(tiers.deleted));
      return rows as unknown as TierRow[];
    },
    async applyChanges(changes) {
      await db.transaction(async (tx) => {
        for (const change of changes) {
          if (change.action === "insert") {
            await tx.insert(tiers).values(insertValuesFor(change) as never);
          } else if (change.action === "update") {
            await tx
              .update(tiers)
              .set(updateSetsFor(change) as never)
              .where(eq(tiers.slug, change.slug));
          }
        }
      });
    },
    async createTier(values) {
      await db.insert(tiers).values(values as never);
    },
    async updateTier(slug, sets) {
      await db
        .update(tiers)
        .set(sets as never)
        .where(eq(tiers.slug, slug));
    },
    async setDescription(slug, value) {
      await db
        .update(tiers)
        .set({
          description: value,
          updated: Date.now(),
          updatedBy: "portalops",
        } as never)
        .where(eq(tiers.slug, slug));
    },
    async close() {
      await client.end();
    },
  };
}

/**
 * Default store: open the env connection, its DB path (local: `.env`; AWS:
 * SSM tunnel), and a drizzle-backed store over the resulting connection
 * string. The returned `close()` tears down BOTH the postgres client AND the
 * connection/tunnel — client first, connection in a `finally` so a client
 * error still frees the tunnel. Without the `dispose()`, the AWS tunnel's
 * child process keeps the event loop alive and the CLI never exits (#242);
 * mirrors `db psql`'s dispose-in-finally. Idempotent and a no-op on local.
 * `resolve` is injectable so the teardown is unit-testable without a tunnel.
 */
export async function openEnvTierStore(
  envName: string,
  resolve: typeof resolveEnvConnection = resolveEnvConnection
): Promise<TierStore> {
  const connection = await resolve(envName);
  const handle = await connection.db();
  const store = createTierStore(handle.connectionString);
  return {
    readAll: () => store.readAll(),
    applyChanges: (changes) => store.applyChanges(changes),
    createTier: (values) => store.createTier(values),
    updateTier: (slug, sets) => store.updateTier(slug, sets),
    setDescription: (slug, value) => store.setDescription(slug, value),
    async close() {
      try {
        await store.close();
      } finally {
        await connection.dispose();
      }
    },
  };
}

const guard = (def: EnvironmentDefinition, opts: MutateOptions): void =>
  assertOperationAllowed(def, {
    destructive: false,
    confirmed: !!opts.yes,
    prodConfirmed: !!opts.confirmProd,
  });

export interface TierApplyDeps {
  /** Override the catalog (tests / future --catalog flag). */
  catalog?: readonly TierCatalogEntry[];
  resolvePrices?: PriceResolver;
  readSecret?: SecretReader;
  store?: () => Promise<TierStore>;
}

/**
 * The apply. Ordering: resolve Stripe (read-only, fail-closed) → read
 * rows → diff → dry-run returns here → guard once → one tx → audit per
 * changed slug.
 */
export async function tierApply(
  def: EnvironmentDefinition,
  opts: MutateOptions & { dryRun?: boolean } = {},
  deps: TierApplyDeps = {}
): Promise<TierApplyResult> {
  const catalog = deps.catalog ?? TIER_CATALOG;

  // Stripe phase — skipped entirely when nothing is purchasable, so a
  // catalog with no lookup keys needs no Stripe key at all.
  const lookupKeys = catalog
    .map((e) => e.stripeLookupKey)
    .filter((k): k is string => k !== null);
  let prices = new Map<string, string>();
  if (lookupKeys.length > 0) {
    const stripeKey = await resolveStripeKey(def, deps.readSecret);
    prices = await (deps.resolvePrices ?? stripePriceResolver)(
      stripeKey,
      lookupKeys
    );
    const missing = lookupKeys.filter((k) => !prices.has(k));
    if (missing.length > 0) throw new TierApplyMissingPricesError(missing);
  }

  // DB phase.
  const openStore = deps.store ?? (() => openEnvTierStore(def.name));
  const store = await openStore();
  try {
    const rows = await store.readAll();
    const { changes, unmanaged } = computeTierChanges(catalog, rows, prices);

    if (opts.dryRun) return { dryRun: true, changes, unmanaged };

    const dirty = changes.filter((c) => c.action !== "noop");
    if (dirty.length > 0) {
      guard(def, opts);
      await store.applyChanges(dirty);
      for (const change of dirty) {
        await recordAudit({
          env: def.name,
          operator: "portalops",
          command: "tier apply",
          args: {
            slug: change.slug,
            action: change.action,
            fields: Object.keys(change.fields),
            stripePriceId: change.stripePriceId,
          },
        });
      }
      // #311: tier rows are the pricing page. Converging them changes what
      // the site should be publishing, so ask for a rebuild — after the
      // writes and audit, and unable to fail either.
      await fireSiteRebuild(
        `tier apply ${dirty.map((c) => c.slug).join(",")} (${def.name})`
      );
    }
    return { dryRun: false, changes, unmanaged };
  } finally {
    await store.close();
  }
}

// ── tier create / update / description (#241) ─────────────────────────

/** The operator-supplied fields for a custom tier. `slug` identifies the row;
 *  everything else is optional (create fills defaults; update changes only the
 *  keys present). Allocations default to unlimited (null) — the enterprise
 *  "let's talk" posture — and are adjusted out-of-band if a bespoke cap is
 *  ever needed. */
export interface TierWriteInput {
  slug: string;
  displayName?: string;
  cta?: TierCta;
  overage?: Overage;
  stripePriceId?: string | null;
  visibleToOrganizationId?: string | null;
  description?: string | null;
  /** #1177: the deal's models per role (a residency install's own ids). */
  allowedModels?: AllowedModels;
  /** #1177: own provider accounts entitlement. */
  byoModelCredentials?: boolean;
  /** #1279: SQL view filters and their suggester (#644). */
  advancedViewFilters?: boolean;
  /** #1279: custom roles and groups (#622). */
  customRbac?: boolean;
}

/** `--allowed-models <json>` (#1177): a per-role map of catalog ids.
 *  Throws commander's InvalidArgumentError, so a bad value is exit 2. */
export function parseAllowedModelsFlag(value: string): AllowedModels {
  let json: unknown;
  try {
    json = JSON.parse(value);
  } catch {
    throw new InvalidArgumentError('must be JSON, e.g. {"agent":["model-id"]}');
  }
  // The schema silently drops a "__proto__" key (an own key after
  // JSON.parse), which turned a typo into a wiped map: check keys first.
  if (json !== null && typeof json === "object" && !Array.isArray(json)) {
    const roles: readonly string[] = AI_MODEL_ROLES;
    const unknown = Object.keys(json).find((key) => !roles.includes(key));
    if (unknown !== undefined) {
      throw new InvalidArgumentError(
        `must map model roles to lists of model ids: "${unknown}" isn't a model role (${AI_MODEL_ROLES.join(", ")})`
      );
    }
  }
  const parsed = AllowedModelsSchema.safeParse(json);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const where = issue.path.length ? ` at ${issue.path.join(".")}` : "";
    throw new InvalidArgumentError(
      `must map model roles to lists of model ids${where}: ${issue.message}`
    );
  }
  return parsed.data;
}

/** A `true|false` flag value (#1177, #1279). */
export function parseBooleanFlag(value: string): boolean {
  if (value === "true") return true;
  if (value === "false") return false;
  throw new InvalidArgumentError("must be true or false");
}

export interface TierWriteDeps {
  store?: () => Promise<TierStore>;
  /** Where warnings go (#1253); stderr by default. */
  warn?: (line: string) => void;
}

/**
 * One line per `--allowed-models` id outside the built-in catalog (#1253),
 * naming every role it was given for. The API ignores an id its catalog
 * lacks, so a typo would silently serve the default. The CLI can't see an
 * env's own catalog (`AI_MODEL_CATALOG`, which replaces the built-in one),
 * so this only checks the built-in list, says so, and never blocks.
 */
export function unknownModelWarnings(
  allowedModels: AllowedModels | undefined
): string[] {
  if (!allowedModels) return [];
  const rolesById = new Map<string, string[]>();
  for (const [role, ids] of Object.entries(allowedModels)) {
    for (const id of new Set(ids ?? [])) {
      if (BUILTIN_AI_MODEL_IDS.includes(id)) continue;
      rolesById.set(id, [...(rolesById.get(id) ?? []), role]);
    }
  }
  return [...rolesById].map(
    ([id, roles]) =>
      `"${id}" (${roles.join(", ")}) isn't a built-in model id; the API ignores it unless the env's catalog lists it (checked against the built-in list only: ${BUILTIN_AI_MODEL_IDS.join(", ")})`
  );
}

/** Print the warnings now, before the env guard or any write, and return
 *  what the result carries. */
function emitWarnings(
  input: TierWriteInput,
  deps: TierWriteDeps
): { warnings?: string[] } {
  const warnings = unknownModelWarnings(input.allowedModels);
  const warn = deps.warn ?? ((line) => process.stderr.write(`${line}\n`));
  for (const w of warnings) warn(`warning: ${w}`);
  return warnings.length > 0 ? { warnings } : {};
}

/** Full row values for `tier create`. Enterprise defaults: unlimited
 *  allocations, all built-in toolpacks + custom allowed, monthly period,
 *  `contact` CTA, listed (`selectable`). */
export function buildTierCreateValues(
  input: TierWriteInput
): Record<string, unknown> {
  return {
    id: randomUUID(),
    created: Date.now(),
    createdBy: "portalops",
    slug: input.slug,
    displayName: input.displayName,
    periodKind: "monthly",
    periodAnchorDay: 1,
    overage: input.overage ?? "hard-deny",
    freeUnitsPerPeriod: null,
    freeRatePerMin: null,
    meteredUnitsPerPeriod: null,
    meteredRatePerMin: null,
    expensiveUnitsPerPeriod: null,
    expensiveRatePerMin: null,
    perToolCaps: null,
    stripePriceId: input.stripePriceId ?? null,
    selectable: true,
    builtinToolpacks: [...BuiltinToolpackSlugSchema.options],
    customToolpacks: true,
    // #1177: each role's default only, unless the deal lists its models.
    allowedModels: input.allowedModels ?? {},
    byoModelCredentials: input.byoModelCredentials ?? false,
    // #1279: feature switches stay fail-closed unless the operator asks.
    advancedViewFilters: input.advancedViewFilters ?? false,
    customRbac: input.customRbac ?? false,
    cta: input.cta ?? "contact",
    // #311: custom (per-client) tiers are never public — the DB CHECK
    // forbids public + org-scoped.
    public: false,
    displayOrder: 0,
    description: input.description ?? null,
    visibleToOrganizationId: input.visibleToOrganizationId ?? null,
  };
}

/** SET map for `tier update` — only the provided fields + audit stamps. */
export function buildTierUpdateSets(
  input: TierWriteInput
): Record<string, unknown> {
  const sets: Record<string, unknown> = {
    updated: Date.now(),
    updatedBy: "portalops",
  };
  const fields: Array<keyof TierWriteInput> = [
    "displayName",
    "cta",
    "overage",
    "stripePriceId",
    "visibleToOrganizationId",
    "description",
    "allowedModels",
    "byoModelCredentials",
    "advancedViewFilters",
    "customRbac",
  ];
  for (const f of fields) if (input[f] !== undefined) sets[f] = input[f];
  return sets;
}

/** Open the store, guard, then run `fn` with the read rows; always closes. */
async function withTierStore<T>(
  def: EnvironmentDefinition,
  opts: MutateOptions,
  deps: TierWriteDeps,
  fn: (store: TierStore, rows: TierRow[]) => Promise<T>
): Promise<T> {
  const store = await (deps.store ?? (() => openEnvTierStore(def.name)))();
  try {
    guard(def, opts);
    const rows = await store.readAll();
    return await fn(store, rows);
  } finally {
    await store.close();
  }
}

/** Create a custom tier row (#241). Conflict (exit 9) if the slug exists. */
export async function tierCreate(
  def: EnvironmentDefinition,
  input: TierWriteInput,
  opts: MutateOptions = {},
  deps: TierWriteDeps = {}
): Promise<{ slug: string; action: "insert"; warnings?: string[] }> {
  // Flags alone decide this for a new row, so refuse before the env guard
  // or any connection (an update needs the stored row; see tierUpdate).
  if (input.cta === "subscribe" && !input.stripePriceId) {
    throw new TierSubscribeNeedsPriceError(input.slug);
  }
  const warned = emitWarnings(input, deps);
  return withTierStore(def, opts, deps, async (store, rows) => {
    if (rows.some((r) => r.slug === input.slug)) {
      throw new TierAlreadyExistsError(input.slug);
    }
    const holder = priceHolder(rows, input.slug, input.stripePriceId);
    if (holder) throw new TierPriceInUseError(input.slug, holder);
    const values = buildTierCreateValues(input);
    await store.createTier(values);
    await recordAudit({
      env: def.name,
      operator: "portalops",
      command: "tier create",
      args: {
        slug: input.slug,
        cta: values.cta,
        visibleToOrganizationId: values.visibleToOrganizationId,
      },
    });
    return { slug: input.slug, action: "insert", ...warned };
  });
}

/** Update a tier's fields (#241). Not-found (exit 8) if the slug is absent. */
export async function tierUpdate(
  def: EnvironmentDefinition,
  input: TierWriteInput,
  opts: MutateOptions = {},
  deps: TierWriteDeps = {}
): Promise<{
  slug: string;
  action: "update";
  fields: string[];
  warnings?: string[];
}> {
  // A catalog tier's converged fields belong to tier apply (#1279). The
  // catalog is in-repo, so refuse before the env guard or any connection.
  if (TIER_CATALOG_BY_SLUG.has(input.slug)) {
    const managed: readonly string[] = [
      ...CONVERGED_POLICY_FIELDS,
      "stripePriceId",
    ];
    const fields = Object.keys(buildTierUpdateSets(input)).filter((f) =>
      managed.includes(f)
    );
    if (fields.length > 0)
      throw new TierCatalogManagedError(input.slug, fields);
  }
  const warned = emitWarnings(input, deps);
  return withTierStore(def, opts, deps, async (store, rows) => {
    const row = rows.find((r) => r.slug === input.slug);
    if (!row) {
      throw new TierNotFoundError(input.slug);
    }
    // The row as it would be after this update: the given fields over the
    // stored ones.
    const cta = input.cta ?? row.cta;
    const price =
      input.stripePriceId !== undefined
        ? input.stripePriceId
        : row.stripePriceId;
    if (cta === "subscribe" && !price) {
      throw new TierSubscribeNeedsPriceError(input.slug);
    }
    const holder = priceHolder(rows, input.slug, price);
    if (holder) throw new TierPriceInUseError(input.slug, holder);
    if (
      (row as { public?: unknown }).public === true &&
      input.visibleToOrganizationId
    ) {
      throw new TierPublicNotScopableError(input.slug);
    }
    const sets = buildTierUpdateSets(input);
    await store.updateTier(input.slug, sets);
    const fields = Object.keys(sets).filter(
      (k) => k !== "updated" && k !== "updatedBy"
    );
    await recordAudit({
      env: def.name,
      operator: "portalops",
      command: "tier update",
      args: { slug: input.slug, fields },
    });
    return {
      slug: input.slug,
      action: "update",
      fields,
      ...warned,
    };
  });
}

/** Set or clear a tier's blurb (#241). Not-found (exit 8) if slug is absent. */
export async function tierDescription(
  def: EnvironmentDefinition,
  slug: string,
  value: string | null,
  opts: MutateOptions = {},
  deps: TierWriteDeps = {}
): Promise<{ slug: string; description: string | null }> {
  return withTierStore(def, opts, deps, async (store, rows) => {
    if (!rows.some((r) => r.slug === slug)) {
      throw new TierNotFoundError(slug);
    }
    await store.setDescription(slug, value);
    await recordAudit({
      env: def.name,
      operator: "portalops",
      command: "tier description",
      args: { slug, cleared: value === null },
    });
    return { slug, description: value };
  });
}

/**
 * A commander argParser for a flag whose value is one of an enum's options
 * (#1251): `--cta` from `TierCtaSchema`, `--overage` from `OverageSchema`.
 * An unlisted value throws `InvalidArgumentError`, so commander exits 2
 * before the env guard or any store opens. Before this, the value reached
 * the database's CHECK constraint and exited 1 with the generated SQL.
 * Matching is exact: no trimming or case-folding.
 */
export function parseEnumFlag<V extends string>(schema: {
  readonly options: readonly V[];
}): (value: string) => V {
  return (value) => {
    const match = schema.options.find((option) => option === value);
    if (match === undefined) {
      throw new InvalidArgumentError(
        `must be one of: ${schema.options.join(", ")}`
      );
    }
    return match;
  };
}

/**
 * A commander argParser that refuses a blank value (#1251 review):
 * `--stripe-price-id ""` would store an empty string, which the CLI treats
 * as "no price" but the database counts as one (and as a duplicate across
 * tiers). Exit 2 instead.
 */
export function parseNonBlankFlag(value: string): string {
  if (value.trim() === "") {
    throw new InvalidArgumentError("must not be blank");
  }
  return value;
}

/** Another live tier holding `price` (#1255), or undefined. */
function priceHolder(
  rows: TierRow[],
  slug: string,
  price: string | null | undefined
): string | undefined {
  if (!price) return undefined;
  return rows.find((r) => r.slug !== slug && r.stripePriceId === price)?.slug;
}
