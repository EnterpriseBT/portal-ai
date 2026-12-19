import { bigint, index, pgTable, primaryKey, text } from "drizzle-orm/pg-core";

import type { PeriodSetReferrerType } from "@portalai/core/contracts";

import { organizations } from "./organizations.table.js";
import { periodSets } from "./period-sets.table.js";

/**
 * What uses each period set (#1350): a pin or view whose SQL calls a period
 * function with the set's key (#1370), and later an as-of read (#1351).
 * Deleting a set while a row names it is refused with
 * `409 PERIOD_SET_IN_USE`; the `RESTRICT` foreign key is the database's own
 * backstop. `referrer_type` is text, so a new kind needs no migration.
 */
export const periodSetReferences = pgTable(
  "period_set_references",
  {
    periodSetId: text("period_set_id")
      .notNull()
      .references(() => periodSets.id, { onDelete: "restrict" }),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organizations.id),
    referrerType: text("referrer_type")
      .$type<PeriodSetReferrerType>()
      .notNull(),
    referrerId: text("referrer_id").notNull(),
    created: bigint("created", { mode: "number" }).notNull(),
  },
  (table) => [
    // Named: the derived name is 64 characters, past Postgres's 63.
    primaryKey({
      name: "period_set_references_pk",
      columns: [table.periodSetId, table.referrerType, table.referrerId],
    }),
    index("period_set_references_referrer_idx").on(
      table.referrerType,
      table.referrerId
    ),
  ]
);
