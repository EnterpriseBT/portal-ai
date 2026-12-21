import { index, pgTable, text, uniqueIndex } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";

import { baseColumns } from "./base.columns.js";
import { organizations } from "./organizations.table.js";

/**
 * An organization's own named units (#1349): desks, beds, seats of its own
 * kind. Built-in units and ISO 4217 currencies live in core's registry, not
 * here. A unit is a label: nothing converts between units.
 */
export const units = pgTable(
  "units",
  {
    ...baseColumns,
    organizationId: text("organization_id")
      .notNull()
      .references(() => organizations.id),
    key: text("key").notNull(),
    label: text("label").notNull(),
    suffix: text("suffix").notNull(),
  },
  (table) => [
    uniqueIndex("units_org_key_unique")
      .on(table.organizationId, table.key)
      .where(sql`deleted IS NULL`),
    index("units_org_created_idx")
      .on(table.organizationId, table.created, table.id)
      .where(sql`deleted IS NULL`),
  ]
);
