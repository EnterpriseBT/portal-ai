/**
 * Repository for the `user_group` table (#622) — group membership backing the
 * `group` principal. `findGroupIdsByUser` is the `loadSet` gather; the
 * set-the-set membership writers land in #622 slice 5.
 */

import { and, asc, eq, isNull, sql } from "drizzle-orm";
import { UserGroupModelFactory } from "@portalai/core/models";

import { userGroup, groups } from "../schema/index.js";
import { db } from "../client.js";
import { Repository, type DbClient } from "./base.repository.js";
import type { UserGroupSelect, UserGroupInsert } from "../schema/zod.js";
import { ilikeContains } from "../../utils/filter-sql.util.js";

/** A membership set-the-set diff result (for the group.member.* audit). */
export interface MembershipDiff {
  added: string[];
  removed: string[];
}

export class UserGroupsRepository extends Repository<
  typeof userGroup,
  UserGroupSelect,
  UserGroupInsert
> {
  constructor() {
    super(userGroup);
  }

  /** The live group ids a user belongs to in an org — the `loadSet` gather. */
  async findGroupIdsByUser(
    userId: string,
    organizationId: string,
    client: DbClient = db
  ): Promise<string[]> {
    const rows = await (client as typeof db)
      .select({ groupId: userGroup.groupId })
      .from(this.table)
      .where(
        and(
          eq(userGroup.userId, userId),
          eq(userGroup.organizationId, organizationId),
          isNull(userGroup.deleted)
        )
      );
    return rows.map((r) => r.groupId);
  }

  /** #1248: the live groups a user belongs to in an org, by name (`term`
   *  matched anywhere in it), ordered by name then id, at most `limit`. */
  async searchGroupsByUser(
    userId: string,
    organizationId: string,
    term: string,
    limit: number,
    client: DbClient = db
  ): Promise<Array<{ id: string; name: string; createdBy: string }>> {
    const conditions = [
      eq(userGroup.userId, userId),
      eq(userGroup.organizationId, organizationId),
      isNull(userGroup.deleted),
      isNull(groups.deleted),
    ];
    if (term) conditions.push(ilikeContains(groups.name, term));
    return (client as typeof db)
      .select({ id: groups.id, name: groups.name, createdBy: groups.createdBy })
      .from(this.table)
      .innerJoin(groups, eq(groups.id, userGroup.groupId))
      .where(and(...conditions))
      .orderBy(asc(groups.name), asc(groups.id))
      .limit(limit);
  }

  /** The live group **names** a user belongs to in an org (⋈ `groups`) — the
   *  caller's groups shown on their profile (#622). */
  async findGroupNamesByUser(
    userId: string,
    organizationId: string,
    client: DbClient = db
  ): Promise<string[]> {
    const rows = await (client as typeof db)
      .select({ name: groups.name })
      .from(this.table)
      .innerJoin(groups, eq(groups.id, userGroup.groupId))
      .where(
        and(
          eq(userGroup.userId, userId),
          eq(userGroup.organizationId, organizationId),
          isNull(userGroup.deleted),
          isNull(groups.deleted)
        )
      );
    return rows.map((r) => r.name);
  }

  /** The live member user ids of a group. */
  async findUserIdsByGroup(
    groupId: string,
    client: DbClient = db
  ): Promise<string[]> {
    const rows = await (client as typeof db)
      .select({ userId: userGroup.userId })
      .from(this.table)
      .where(and(eq(userGroup.groupId, groupId), isNull(userGroup.deleted)));
    return rows.map((r) => r.userId);
  }

  /** Live member count of a group. */
  async countMembers(groupId: string, client: DbClient = db): Promise<number> {
    return (await this.findUserIdsByGroup(groupId, client)).length;
  }

  /** Set a group's membership (group-centric). Soft-deletes removed rows and
   *  inserts added ones with ON CONFLICT DO NOTHING against the partial unique
   *  index, so a concurrent add of the same pair (the member-centric mirror
   *  in the same agent step) is a no-op, not a unique violation (#1161). */
  async setGroupMembers(
    organizationId: string,
    groupId: string,
    userIds: string[],
    actor: string,
    client: DbClient = db
  ): Promise<MembershipDiff> {
    const current = await this.findMany(
      and(eq(userGroup.groupId, groupId), isNull(userGroup.deleted)),
      {},
      client
    );
    const currentUserIds = new Set(current.map((r) => r.userId));
    const desired = new Set(userIds);

    const toRemove = current.filter((r) => !desired.has(r.userId));
    const toAdd = userIds.filter((uid) => !currentUserIds.has(uid));

    for (const row of toRemove) await this.softDelete(row.id, actor, client);
    let added: string[] = [];
    if (toAdd.length > 0) {
      const rows = toAdd.map((userId) =>
        new UserGroupModelFactory()
          .create(actor)
          .update({ organizationId, userId, groupId })
          .parse()
      );
      // #1161: only rows this call inserted; a pair a concurrent write
      // added first was skipped and isn't reported as added here.
      added = (await this.insertIgnoringLive(rows, client)).map(
        (r) => r.userId
      );
    }
    return { added, removed: toRemove.map((r) => r.userId) };
  }

  /** Set a user's groups (member-centric). Mirror of {@link setGroupMembers}. */
  async setUserGroups(
    organizationId: string,
    userId: string,
    groupIds: string[],
    actor: string,
    client: DbClient = db
  ): Promise<MembershipDiff> {
    const current = await this.findMany(
      and(
        eq(userGroup.userId, userId),
        eq(userGroup.organizationId, organizationId),
        isNull(userGroup.deleted)
      ),
      {},
      client
    );
    const currentGroupIds = new Set(current.map((r) => r.groupId));
    const desired = new Set(groupIds);

    const toRemove = current.filter((r) => !desired.has(r.groupId));
    const toAdd = groupIds.filter((gid) => !currentGroupIds.has(gid));

    for (const row of toRemove) await this.softDelete(row.id, actor, client);
    let added: string[] = [];
    if (toAdd.length > 0) {
      const rows = toAdd.map((groupId) =>
        new UserGroupModelFactory()
          .create(actor)
          .update({ organizationId, userId, groupId })
          .parse()
      );
      // #1161: only rows this call inserted (see setGroupMembers).
      added = (await this.insertIgnoringLive(rows, client)).map(
        (r) => r.groupId
      );
    }
    return { added, removed: toRemove.map((r) => r.groupId) };
  }

  /** Insert memberships, skipping a (user, group) pair that is already live.
   *  The partial unique index is only matched when the conflict clause
   *  restates its predicate (#1161). */
  private async insertIgnoringLive(
    rows: unknown[],
    client: DbClient
  ): Promise<{ userId: string; groupId: string }[]> {
    return (client as typeof db)
      .insert(userGroup)
      .values(rows as never)
      .onConflictDoNothing({
        target: [userGroup.userId, userGroup.groupId],
        where: sql`deleted IS NULL`,
      })
      .returning({ userId: userGroup.userId, groupId: userGroup.groupId });
  }

  /** Soft-delete every live membership of a group — the #622 delete cascade. */
  async softDeleteByGroup(
    groupId: string,
    actor: string,
    client: DbClient = db
  ): Promise<number> {
    const rows = await (client as typeof db)
      .update(userGroup)
      .set({ deleted: Date.now(), deletedBy: actor })
      .where(and(eq(userGroup.groupId, groupId), isNull(userGroup.deleted)))
      .returning();
    return rows.length;
  }

  /**
   * Soft-delete every live group membership of a user in one org — the member
   * removal cascade (#637). A user removed from the org must not linger in any
   * group's roster (else a group read/edit surfaces a non-member id).
   */
  async softDeleteByUser(
    userId: string,
    organizationId: string,
    actor: string,
    client: DbClient = db
  ): Promise<number> {
    const rows = await (client as typeof db)
      .update(userGroup)
      .set({ deleted: Date.now(), deletedBy: actor })
      .where(
        and(
          eq(userGroup.userId, userId),
          eq(userGroup.organizationId, organizationId),
          isNull(userGroup.deleted)
        )
      )
      .returning();
    return rows.length;
  }
}

export const userGroupsRepo = new UserGroupsRepository();
