import {
  date,
  index,
  integer,
  pgTable,
  primaryKey,
  text,
} from "drizzle-orm/pg-core";

import { organizations } from "./organizations.table.js";
import { periodSets } from "./period-sets.table.js";

/**
 * The dated periods of a stored period set (#1350), as core's
 * `generatePeriods` produced them. Derived rows: replaced whole on every
 * write to the set, deleted with it. SQL's period functions (#1370) and the
 * agent read these, so one generator decides every date.
 */
export const periodSetPeriods = pgTable(
  "period_set_periods",
  {
    periodSetId: text("period_set_id")
      .notNull()
      .references(() => periodSets.id, { onDelete: "cascade" }),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organizations.id),
    ordinal: integer("ordinal").notNull(),
    fiscalYear: integer("fiscal_year").notNull(),
    name: text("name").notNull(),
    startDate: date("start_date", { mode: "string" }).notNull(),
    endDate: date("end_date", { mode: "string" }).notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.periodSetId, table.startDate] }),
    index("period_set_periods_lookup_idx").on(
      table.organizationId,
      table.periodSetId,
      table.startDate,
      table.endDate
    ),
  ]
);
