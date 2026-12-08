/**
 * Repository for `invitation_emails` (#1184): one row per invitation email
 * send. It backs three things:
 *
 * - the per-org rate limit, counted from the rows themselves (`countSince`,
 *   `oldestSince`), so it is durable, shared by every API instance, and can't
 *   fail open the way a cache counter would;
 * - the delivery status Members shows (`latestByInvitationIds`);
 * - SES bounce intake (`markByMessageId`).
 */

import { and, eq, gte, inArray, isNull, min, sql, count } from "drizzle-orm";
import type { InvitationEmailStatus } from "@portalai/core/models";

import { invitationEmails } from "../schema/index.js";
import { db } from "../client.js";
import { Repository, type DbClient } from "./base.repository.js";
import type {
  InvitationEmailSelect,
  InvitationEmailInsert,
} from "../schema/zod.js";

export class InvitationEmailsRepository extends Repository<
  typeof invitationEmails,
  InvitationEmailSelect,
  InvitationEmailInsert
> {
  constructor() {
    super(invitationEmails);
  }

  /** Sends the org attempted at or after `sinceMs` (failed ones included). */
  async countSince(
    organizationId: string,
    sinceMs: number,
    client: DbClient = db
  ): Promise<number> {
    const [row] = await (client as typeof db)
      .select({ n: count() })
      .from(this.table)
      .where(
        and(
          eq(invitationEmails.organizationId, organizationId),
          gte(invitationEmails.created, sinceMs),
          this.notDeleted()
        )
      );
    return Number(row?.n ?? 0);
  }

  /** The send time of the org's oldest send at or after `sinceMs`, if any. */
  async oldestSince(
    organizationId: string,
    sinceMs: number,
    client: DbClient = db
  ): Promise<number | null> {
    const [row] = await (client as typeof db)
      .select({ oldest: min(invitationEmails.created) })
      .from(this.table)
      .where(
        and(
          eq(invitationEmails.organizationId, organizationId),
          gte(invitationEmails.created, sinceMs),
          this.notDeleted()
        )
      );
    return row?.oldest === null || row?.oldest === undefined
      ? null
      : Number(row.oldest);
  }

  /** The latest send per invitation, keyed by invitation id. */
  async latestByInvitationIds(
    invitationIds: string[],
    client: DbClient = db
  ): Promise<Map<string, InvitationEmailSelect>> {
    const latest = new Map<string, InvitationEmailSelect>();
    if (invitationIds.length === 0) return latest;
    const rows = await (client as typeof db)
      .selectDistinctOn([invitationEmails.invitationId])
      .from(this.table)
      .where(
        and(
          inArray(invitationEmails.invitationId, invitationIds),
          this.notDeleted()
        )
      )
      .orderBy(
        invitationEmails.invitationId,
        sql`${invitationEmails.created} DESC`,
        sql`${invitationEmails.id} DESC`
      );
    for (const row of rows) latest.set(row.invitationId, row);
    return latest;
  }

  /**
   * Apply a provider's later report (a permanent bounce or a complaint) to the
   * send it names. Only a `sent` row moves, so a report can't undo a failure
   * or be applied twice; an unknown message id changes nothing. Returns
   * whether a row changed.
   */
  async markByMessageId(
    providerMessageId: string,
    status: Extract<InvitationEmailStatus, "bounced" | "complained">,
    at: number,
    client: DbClient = db
  ): Promise<boolean> {
    const rows = await (client as typeof db)
      .update(this.table)
      .set({ status, statusAt: at, updated: at })
      .where(
        and(
          eq(invitationEmails.providerMessageId, providerMessageId),
          eq(invitationEmails.status, "sent"),
          isNull(invitationEmails.deleted)
        )
      )
      .returning({ id: invitationEmails.id });
    return rows.length > 0;
  }
}

/** Singleton instance — import this in services. */
export const invitationEmailsRepo = new InvitationEmailsRepository();
