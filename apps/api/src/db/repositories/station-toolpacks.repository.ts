/**
 * Repository for the `station_toolpacks` join table.
 *
 * Each row links a station to a toolpack — either a built-in pack
 * (identified by `builtin_slug`) or a custom pack (identified by
 * `organization_toolpack_id`). XOR is enforced by the table CHECK
 * and by the `StationToolpackSchema` Zod refinement.
 *
 * Phase 1 only writes built-in rows. The custom column is created
 * but unused until phase 2.
 */

import { and, eq, inArray, isNotNull, isNull, or, sql } from "drizzle-orm";

import { StationToolpackModelFactory } from "@portalai/core/models";

import { organizationToolpacks, stationToolpacks } from "../schema/index.js";

/**
 * One total order for a station's packs (#1045, #1211): oldest first, then
 * built-ins before custom packs, then by ref, then id. Packs attached in one
 * save share `created` (one loop inserts them), so without the ref the order
 * fell to a random UUID and the packs came back shuffled between reads.
 */
const PACK_ORDER = [
  stationToolpacks.created,
  sql`${stationToolpacks.builtinSlug} is null`,
  sql`coalesce(${stationToolpacks.builtinSlug}, ${stationToolpacks.organizationToolpackId})`,
  stationToolpacks.id,
] as const;
import type {
  StationToolpackSelect,
  StationToolpackInsert,
} from "../schema/zod.js";
import { db } from "../client.js";
import { Repository, type DbClient } from "./base.repository.js";

export interface ReplacePacksPayload {
  /** Built-in pack slugs to enable on the station. */
  builtinSlugs: string[];
  /** Custom toolpack IDs to enable. Phase 1 always passes []. */
  organizationToolpackIds?: string[];
}

/** #1052: what `applyChanges` did. Refs are wire values: a built-in slug or
 *  `org:<id>`. */
export interface PackChangeResult {
  added: string[];
  removed: string[];
  /** Live packs on the station afterwards. */
  remaining: number;
}

export class StationToolpacksRepository extends Repository<
  typeof stationToolpacks,
  StationToolpackSelect,
  StationToolpackInsert
> {
  constructor() {
    super(stationToolpacks);
  }

  /**
   * All live (non-soft-deleted) join rows for a station.
   */
  async findByStationId(
    stationId: string,
    client: DbClient = db
  ): Promise<StationToolpackSelect[]> {
    return (
      (await (client as typeof db)
        .select()
        .from(stationToolpacks)
        .where(
          and(
            eq(stationToolpacks.stationId, stationId),
            isNull(stationToolpacks.deleted)
          )
        )
        // #1045: a defined order. The system prompt lists a station's packs
        // from this read every turn, and without one the lists could reorder
        // between turns for no reason.
        .orderBy(...PACK_ORDER)) as StationToolpackSelect[]
    );
  }

  /**
   * Reconcile the set of pack rows for a station with the supplied
   * target. Soft-deletes rows whose ref is no longer in the target;
   * inserts rows for any new ref. No-op when the target already
   * matches the live set.
   *
   * Runs in a single transaction; if `client` is already a
   * transaction, re-uses it.
   */
  async replaceForStation(
    stationId: string,
    next: ReplacePacksPayload,
    actor: { userId: string },
    client: DbClient = db
  ): Promise<void> {
    const exec = async (tx: DbClient): Promise<void> => {
      const live = await this.findByStationId(stationId, tx);

      const liveSlugs = new Set(
        live.map((r) => r.builtinSlug).filter((s): s is string => s !== null)
      );
      const liveOrgIds = new Set(
        live
          .map((r) => r.organizationToolpackId)
          .filter((s): s is string => s !== null)
      );

      const nextSlugs = new Set(next.builtinSlugs);
      const nextOrgIds = new Set(next.organizationToolpackIds ?? []);

      // Rows to soft-delete: live rows whose ref is not in `next`.
      const toRemoveIds: string[] = [];
      for (const row of live) {
        if (row.builtinSlug !== null && !nextSlugs.has(row.builtinSlug)) {
          toRemoveIds.push(row.id);
        } else if (
          row.organizationToolpackId !== null &&
          !nextOrgIds.has(row.organizationToolpackId)
        ) {
          toRemoveIds.push(row.id);
        }
      }

      // Refs to insert: target refs that aren't already live.
      const toAddSlugs = [...nextSlugs].filter((s) => !liveSlugs.has(s));
      const toAddOrgIds = [...nextOrgIds].filter((id) => !liveOrgIds.has(id));

      if (
        toRemoveIds.length === 0 &&
        toAddSlugs.length === 0 &&
        toAddOrgIds.length === 0
      ) {
        return;
      }

      if (toRemoveIds.length > 0) {
        await this.softDeleteMany(toRemoveIds, actor.userId, tx);
      }

      const factory = new StationToolpackModelFactory();
      for (const slug of toAddSlugs) {
        const m = factory.create(actor.userId);
        m.update({
          stationId,
          builtinSlug: slug,
          organizationToolpackId: null,
        });
        await this.create(m.parse() as unknown as StationToolpackInsert, tx);
      }
      for (const orgId of toAddOrgIds) {
        const m = factory.create(actor.userId);
        m.update({
          stationId,
          builtinSlug: null,
          organizationToolpackId: orgId,
        });
        await this.create(m.parse() as unknown as StationToolpackInsert, tx);
      }
    };

    if (client !== db) {
      await exec(client);
      return;
    }
    await db.transaction(async (tx) => {
      await exec(tx);
    });
  }

  /**
   * #1052: attach and detach packs against the station's live rows, leaving
   * every pack the caller didn't name as it is. `replaceForStation` takes a
   * whole target list, which is right for a create and wrong for an edit: a
   * list read when a dialog opened puts back what another editor removed.
   *
   * Adding an attached pack and removing an unattached one are no-ops.
   * `client` must be the caller's transaction. `live` is the station's live
   * rows when the caller has just read them on that transaction.
   * `remaining` is counted after the writes, not worked out from `live`, so
   * it is what the transaction will commit.
   */
  async applyChanges(
    stationId: string,
    changes: { add: ReplacePacksPayload; remove: ReplacePacksPayload },
    actor: { userId: string },
    client: DbClient,
    live?: StationToolpackSelect[]
  ): Promise<PackChangeResult> {
    live ??= await this.findByStationId(stationId, client);
    const liveSlugs = new Set(live.map((r) => r.builtinSlug));
    const liveOrgIds = new Set(live.map((r) => r.organizationToolpackId));

    const removeSlugs = new Set(changes.remove.builtinSlugs);
    const removeOrgIds = new Set(changes.remove.organizationToolpackIds ?? []);
    const toRemove = live.filter((r) =>
      r.builtinSlug !== null
        ? removeSlugs.has(r.builtinSlug)
        : removeOrgIds.has(r.organizationToolpackId!)
    );
    if (toRemove.length > 0) {
      await this.softDeleteMany(
        toRemove.map((r) => r.id),
        actor.userId,
        client
      );
    }

    const factory = new StationToolpackModelFactory();
    const row = (ref: {
      builtinSlug: string | null;
      organizationToolpackId: string | null;
    }) => {
      const m = factory.create(actor.userId);
      m.update({ stationId, ...ref });
      return m.parse() as unknown as StationToolpackInsert;
    };
    // Each insert names its partial unique index, predicate included, or
    // Postgres doesn't match it and a duplicate is an error, not a no-op.
    const added: string[] = [];
    for (const slug of new Set(changes.add.builtinSlugs)) {
      if (liveSlugs.has(slug)) continue;
      const inserted = await (client as typeof db)
        .insert(stationToolpacks)
        .values(row({ builtinSlug: slug, organizationToolpackId: null }))
        .onConflictDoNothing({
          target: [stationToolpacks.stationId, stationToolpacks.builtinSlug],
          where: sql`deleted IS NULL AND ${stationToolpacks.builtinSlug} IS NOT NULL`,
        })
        .returning({ id: stationToolpacks.id });
      if (inserted.length > 0) added.push(slug);
    }
    for (const orgId of new Set(changes.add.organizationToolpackIds ?? [])) {
      if (liveOrgIds.has(orgId)) continue;
      const inserted = await (client as typeof db)
        .insert(stationToolpacks)
        .values(row({ builtinSlug: null, organizationToolpackId: orgId }))
        .onConflictDoNothing({
          target: [
            stationToolpacks.stationId,
            stationToolpacks.organizationToolpackId,
          ],
          where: sql`deleted IS NULL AND ${stationToolpacks.organizationToolpackId} IS NOT NULL`,
        })
        .returning({ id: stationToolpacks.id });
      if (inserted.length > 0) added.push(`org:${orgId}`);
    }

    // A row for a deleted custom pack gives the station no tools, so it
    // doesn't count: one can be left by an add that raced the pack's delete.
    const [{ remaining }] = await (client as typeof db)
      .select({ remaining: sql<number>`count(*)::int` })
      .from(stationToolpacks)
      .leftJoin(
        organizationToolpacks,
        eq(organizationToolpacks.id, stationToolpacks.organizationToolpackId)
      )
      .where(
        and(
          eq(stationToolpacks.stationId, stationId),
          isNull(stationToolpacks.deleted),
          or(
            isNotNull(stationToolpacks.builtinSlug),
            isNull(organizationToolpacks.deleted)
          )
        )
      );
    return {
      added,
      removed: toRemove.map((r) =>
        r.builtinSlug !== null
          ? r.builtinSlug
          : `org:${r.organizationToolpackId}`
      ),
      remaining,
    };
  }

  /** #1064: soft-delete every live pack row of a station (the station delete
   *  cascade, beside its view and connector attachments). */
  async softDeleteByStation(
    stationId: string,
    deletedBy: string,
    client: DbClient = db,
    at: number = Date.now()
  ): Promise<number> {
    const rows = await this.updateWhere(
      eq(stationToolpacks.stationId, stationId),
      { deleted: at, deletedBy },
      client
    );
    return rows.length;
  }

  /**
   * Find live rows for any of the given station IDs (used by include payloads).
   */
  async findByStationIds(
    stationIds: string[],
    client: DbClient = db
  ): Promise<StationToolpackSelect[]> {
    if (stationIds.length === 0) return [];
    return (
      (await (client as typeof db)
        .select()
        .from(stationToolpacks)
        .where(
          and(
            inArray(stationToolpacks.stationId, stationIds),
            isNull(stationToolpacks.deleted)
          )
        )
        // #1211: each station's packs in the same order as findByStationId.
        .orderBy(
          stationToolpacks.stationId,
          ...PACK_ORDER
        )) as StationToolpackSelect[]
    );
  }
}

export const stationToolpacksRepo = new StationToolpacksRepository();
