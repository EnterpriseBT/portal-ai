import {
  boolean,
  index,
  jsonb,
  pgTable,
  text,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";

import type { PeriodSetDefinition } from "@portalai/core/models";

import { baseColumns } from "./base.columns.js";
import { organizations } from "./organizations.table.js";

const PERIOD_SET_KINDS = ["pattern", "listed"] as const;

/**
 * An organization's period sets (#1350): its fiscal year, quarters, a 4-4-5
 * retail calendar, sprints, a goal window. `definition` is validated by
 * core's `PeriodSetDefinitionSchema`; its dated periods live in
 * `period_set_periods`, regenerated on every write.
 *
 * Rows are hard-deleted (their periods cascade), and a deleted set's key can
 * be reused. At most one live set per org is the fiscal year.
 */
export const periodSets = pgTable(
  "period_sets",
  {
    ...baseColumns,
    organizationId: text("organization_id")
      .notNull()
      .references(() => organizations.id),
    key: text("key").notNull(),
    name: text("name").notNull(),
    // Text with a Drizzle enum (no CHECK), so widening it needs no migration.
    kind: text("kind", { enum: PERIOD_SET_KINDS }).notNull(),
    definition: jsonb("definition").$type<PeriodSetDefinition>().notNull(),
    isFiscalYear: boolean("is_fiscal_year").notNull().default(false),
  },
  (table) => [
    uniqueIndex("period_sets_org_key_unique")
      .on(table.organizationId, table.key)
      .where(sql`deleted IS NULL`),
    uniqueIndex("period_sets_org_fiscal_year_unique")
      .on(table.organizationId)
      .where(sql`is_fiscal_year AND deleted IS NULL`),
    index("period_sets_org_idx")
      .on(table.organizationId)
      .where(sql`deleted IS NULL`),
  ]
);
