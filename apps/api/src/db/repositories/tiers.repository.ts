/**
 * Repository for the `tiers` table.
 *
 * Extends the generic {@link Repository} with a slug lookup — the single
 * finder `TierService.resolveTier` needs.
 */

import { eq, and, or, isNull, isNotNull, sql } from "drizzle-orm";
import { tiers } from "../schema/index.js";
import { db } from "../client.js";
import { Repository, type DbClient } from "./base.repository.js";
import type { TierSelect, TierInsert } from "../schema/zod.js";

export class TiersRepository extends Repository<
  typeof tiers,
  TierSelect,
  TierInsert
> {
  constructor() {
    super(tiers);
  }

  /**
   * A digest that changes whenever any `tiers` row is inserted, updated or
   * soft-deleted, by any writer (#1252). Built from each row's `xmin`, so it
   * doesn't depend on a writer's clock or on `updated` being set. Includes
   * deleted rows. `null` when the table is empty. Runs in its own read-only
   * transaction with the query capped at `statementTimeoutMs` (the wait for a
   * pool connection isn't; the caller bounds that).
   *
   * Pass the root client only, never a transaction: inside one, `.transaction`
   * opens a savepoint, and the `SET LOCAL`s would last until the *caller's*
   * transaction ends (read-only, statement-capped).
   */
  async changeFingerprint(
    opts: { statementTimeoutMs: number },
    client: typeof db = db
  ): Promise<string | null> {
    const timeout = Math.max(1, Math.trunc(opts.statementTimeoutMs));
    return client.transaction(async (tx) => {
      await tx.execute(sql.raw(`SET LOCAL statement_timeout = '${timeout}ms'`));
      await tx.execute(sql.raw("SET LOCAL transaction_read_only = on"));
      const rows = (await tx.execute(
        sql`SELECT md5(string_agg(${tiers.id} || ':' || xmin::text, ',' ORDER BY ${tiers.id})) AS fingerprint FROM ${tiers}`
      )) as unknown as Array<{ fingerprint: string | null }>;
      return rows[0]?.fingerprint ?? null;
    });
  }

  /** Find a tier by its unique slug (soft-delete aware). */
  async findBySlug(
    slug: string,
    client: DbClient = db
  ): Promise<TierSelect | undefined> {
    const [row] = await (client as typeof db)
      .select()
      .from(this.table)
      .where(and(eq(tiers.slug, slug), this.notDeleted()))
      .limit(1);
    return row;
  }

  /** Live tiers listed in the self-serve plan list (#176 D6). */
  async findSelectable(client: DbClient = db): Promise<TierSelect[]> {
    return (client as typeof db)
      .select()
      .from(this.table)
      .where(and(eq(tiers.selectable, true), this.notDeleted()))
      .orderBy(tiers.created);
  }

  /** Live selectable tiers visible to `organizationId` (#241): **public** global
   *  rows (`visible_to_organization_id IS NULL AND public = true`) plus rows
   *  scoped to this org (regardless of `public`). The org filter lives HERE, in
   *  the query — never in app code after a global fetch — so no path can leak
   *  another org's private (custom) tier.
   *
   *  #536: the `public = true` guard on the *global* branch is load-bearing. A
   *  global tier that is `selectable` but `public:false` — e.g. the local `demo`
   *  tier, meant to be `set-tier`-able but never *offered* — must not surface as
   *  a billing card. Without it, `demo` rendered a second, duplicate "Enterprise"
   *  (contact) card in the in-app grid. An org-scoped custom tier is a real offer
   *  for that org and stays visible whatever its `public` flag. (An org currently
   *  *on* a non-public global tier is handled by the caller's managed-plan path,
   *  not by listing that tier as selectable.) */
  async findSelectableForOrg(
    organizationId: string,
    client: DbClient = db
  ): Promise<TierSelect[]> {
    return (client as typeof db)
      .select()
      .from(this.table)
      .where(
        and(
          eq(tiers.selectable, true),
          this.notDeleted(),
          or(
            and(isNull(tiers.visibleToOrganizationId), eq(tiers.public, true)),
            eq(tiers.visibleToOrganizationId, organizationId)
          )
        )
      )
      .orderBy(tiers.created);
  }

  /** #311: tiers served to ANONYMOUS visitors (the public marketing site).
   *  Predicates on BOTH `public = true` AND `visibleToOrganizationId IS
   *  NULL` — belt to the `tiers_public_org_check` CHECK's braces; a
   *  per-client private tier must be provably absent from the public
   *  snapshot. Ordered by displayOrder (pricing-card order), then created. */
  async findPublic(client: DbClient = db): Promise<TierSelect[]> {
    return (client as typeof db)
      .select()
      .from(this.table)
      .where(
        and(
          eq(tiers.public, true),
          isNull(tiers.visibleToOrganizationId),
          this.notDeleted()
        )
      )
      .orderBy(tiers.displayOrder, tiers.created);
  }

  /** `stripe_price_id → slug` for every live priced tier — the webhook's
   *  price→tier map (#176 D1). */
  async priceIndex(client: DbClient = db): Promise<Map<string, string>> {
    const rows = await (client as typeof db)
      .select({ slug: tiers.slug, stripePriceId: tiers.stripePriceId })
      .from(this.table)
      .where(and(isNotNull(tiers.stripePriceId), this.notDeleted()));
    return new Map(rows.map((r) => [r.stripePriceId as string, r.slug]));
  }
}

/** Singleton instance — import this in services. */
export const tiersRepo = new TiersRepository();
