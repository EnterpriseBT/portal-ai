/**
 * Repository for the `organization_users` join table.
 *
 * Extends the generic {@link Repository} with queries for the
 * many-to-many relationship between organizations and users.
 */

import { eq, and, asc, isNull, or } from "drizzle-orm";
import { organizationUsers, users } from "../schema/index.js";
import { ilikeContains } from "../../utils/filter-sql.util.js";
import { db } from "../client.js";
import { Repository, type DbClient } from "./base.repository.js";
import type {
  OrganizationUserSelect,
  OrganizationUserInsert,
} from "../schema/zod.js";

export class OrganizationUsersRepository extends Repository<
  typeof organizationUsers,
  OrganizationUserSelect,
  OrganizationUserInsert
> {
  constructor() {
    super(organizationUsers);
  }

  /** List all membership rows for a given organization. */
  async findByOrganizationId(
    organizationId: string,
    client: DbClient = db
  ): Promise<OrganizationUserSelect[]> {
    return this.findMany(
      eq(organizationUsers.organizationId, organizationId),
      {},
      client
    );
  }

  /** List all membership rows for a given user. */
  async findByUserId(
    userId: string,
    client: DbClient = db
  ): Promise<OrganizationUserSelect[]> {
    return this.findMany(eq(organizationUsers.userId, userId), {}, client);
  }

  /**
   * #845: live members whose email or name contains `q`, as id + label, for
   * the share picker. Ordered by email then id; at most `limit`.
   */
  async searchMembers(
    organizationId: string,
    q: string,
    limit: number,
    client: DbClient = db
  ): Promise<{ userId: string; label: string }[]> {
    const term = q.trim();
    const rows = await (client as typeof db)
      .select({ userId: users.id, email: users.email, name: users.name })
      .from(this.table)
      .innerJoin(users, eq(users.id, organizationUsers.userId))
      .where(
        and(
          eq(organizationUsers.organizationId, organizationId),
          this.notDeleted(),
          isNull(users.deleted),
          term
            ? or(
                ilikeContains(users.email, term),
                ilikeContains(users.name, term)
              )
            : undefined
        )
      )
      .orderBy(asc(users.email), asc(users.id))
      .limit(limit);
    return rows.map((r) => ({
      userId: r.userId,
      label: r.email || r.name || r.userId,
    }));
  }

  /** The membership row for a specific user in a specific org, or undefined. */
  async findByOrganizationAndUser(
    organizationId: string,
    userId: string,
    client: DbClient = db
  ): Promise<OrganizationUserSelect | undefined> {
    const [row] = await (client as typeof db)
      .select()
      .from(this.table)
      .where(
        and(
          eq(organizationUsers.organizationId, organizationId),
          eq(organizationUsers.userId, userId),
          this.notDeleted()
        )
      )
      .limit(1);
    return row as OrganizationUserSelect | undefined;
  }

  /**
   * #1072: share-lock the user's live membership for the length of the
   * caller's transaction, so a removal (which soft-deletes this row) waits
   * for it, or ran first and the membership is gone. Returns false when
   * there's no live membership.
   */
  async lockLiveMembership(
    organizationId: string,
    userId: string,
    client: DbClient
  ): Promise<boolean> {
    const [row] = await (client as typeof db)
      .select({ id: organizationUsers.id })
      .from(this.table)
      .where(
        and(
          eq(organizationUsers.organizationId, organizationId),
          eq(organizationUsers.userId, userId),
          this.notDeleted()
        )
      )
      .for("share");
    return !!row;
  }

  /** Check whether a specific user belongs to a specific organization. */
  async exists(
    organizationId: string,
    userId: string,
    client: DbClient = db
  ): Promise<boolean> {
    const [row] = await (client as typeof db)
      .select()
      .from(this.table)
      .where(
        and(
          eq(organizationUsers.organizationId, organizationId),
          eq(organizationUsers.userId, userId),
          this.notDeleted()
        )
      )
      .limit(1);
    return !!row;
  }
}

/** Singleton instance. */
export const organizationUsersRepo = new OrganizationUsersRepository();
