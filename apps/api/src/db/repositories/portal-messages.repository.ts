/**
 * Repository for the `portal_messages` table.
 *
 * Messages are immutable — only create and read operations are supported.
 */

import { eq, and, desc, isNull } from "drizzle-orm";

import { portalMessages } from "../schema/index.js";
import { db } from "../client.js";
import { Repository, type DbClient } from "./base.repository.js";
import type {
  PortalMessageSelect,
  PortalMessageInsert,
} from "../schema/zod.js";

export class PortalMessagesRepository extends Repository<
  typeof portalMessages,
  PortalMessageSelect,
  PortalMessageInsert
> {
  constructor() {
    super(portalMessages);
  }

  /** Return all messages for a portal, ordered by created ascending. */
  async findByPortal(
    portalId: string,
    client: DbClient = db
  ): Promise<PortalMessageSelect[]> {
    return this.findMany(
      eq(portalMessages.portalId, portalId),
      { orderBy: { column: this.cols.created, direction: "asc" } },
      client
    );
  }

  /**
   * Return the `created` timestamp of the most recent USER message in
   * the portal (`role === "user"`), or `null` if no user message
   * exists yet. Used by the cost-acknowledgement gate to verify the
   * user has spoken since a prior rejection.
   */
  async latestUserMessageTimestamp(
    portalId: string,
    client: DbClient = db
  ): Promise<number | null> {
    const [row] = await (client as typeof db)
      .select({ created: portalMessages.created })
      .from(portalMessages)
      .where(
        and(
          eq(portalMessages.portalId, portalId),
          eq(portalMessages.role, "user")
        )
      )
      .orderBy(desc(portalMessages.created))
      .limit(1);
    return row?.created ?? null;
  }

  /**
   * #1139: the portal's newest message, or null when it has none. Ordered
   * like `findByPortal`'s last row (created, then id), so it names the same
   * row the stream route treats as the turn's state.
   */
  async findNewest(
    portalId: string,
    client: DbClient = db
  ): Promise<PortalMessageSelect | null> {
    const [row] = await (client as typeof db)
      .select()
      .from(portalMessages)
      .where(
        and(
          eq(portalMessages.portalId, portalId),
          isNull(portalMessages.deleted)
        )
      )
      .orderBy(desc(portalMessages.created), desc(portalMessages.id))
      .limit(1);
    return (row as PortalMessageSelect | undefined) ?? null;
  }

  /** Hard-delete all messages for a portal. Returns the count deleted. */
  async deleteByPortal(
    portalId: string,
    client: DbClient = db
  ): Promise<number> {
    const result = await (client as typeof db)
      .delete(portalMessages)
      .where(eq(portalMessages.portalId, portalId))
      .returning();
    return result.length;
  }
}

/** Singleton instance. */
export const portalMessagesRepo = new PortalMessagesRepository();
