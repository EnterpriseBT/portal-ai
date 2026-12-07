import { pgTable, text, bigint, uniqueIndex, index } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import {
  INVITATION_EMAIL_STATUSES,
  EMAIL_DELIVERY_PROVIDERS,
  EMAIL_ERROR_CODES,
} from "@portalai/core/models";
import { baseColumns } from "./base.columns.js";
import { organizations } from "./organizations.table.js";
import { invitations } from "./invitations.table.js";

/**
 * One row per invitation email send (#1184). `created` is the send time.
 *
 * Indexes: `(org, created, id)` serves the rolling 24 h rate count and the
 * org's history; `(invitation, created)` the latest send per invitation (the
 * status Members shows); a unique live `provider_message_id` the SES bounce
 * lookup.
 *
 * Kept in sync with `InvitationEmailSchema` in `@portalai/core` via
 * `type-checks.ts`.
 */
export const invitationEmails = pgTable(
  "invitation_emails",
  {
    ...baseColumns,
    organizationId: text("organization_id")
      .notNull()
      .references(() => organizations.id),
    invitationId: text("invitation_id")
      .notNull()
      .references(() => invitations.id),
    provider: text("provider", { enum: EMAIL_DELIVERY_PROVIDERS }).notNull(),
    status: text("status", { enum: INVITATION_EMAIL_STATUSES }).notNull(),
    providerMessageId: text("provider_message_id"),
    errorCode: text("error_code", { enum: EMAIL_ERROR_CODES }),
    statusAt: bigint("status_at", { mode: "number" }).notNull(),
  },
  (t) => [
    index("invitation_emails_org_created_idx")
      .on(t.organizationId, t.created, t.id)
      .where(sql`${t.deleted} IS NULL`),
    index("invitation_emails_invitation_created_idx")
      .on(t.invitationId, t.created)
      .where(sql`${t.deleted} IS NULL`),
    uniqueIndex("invitation_emails_provider_message_id_unique")
      .on(t.providerMessageId)
      .where(sql`${t.providerMessageId} IS NOT NULL AND ${t.deleted} IS NULL`),
  ]
);
