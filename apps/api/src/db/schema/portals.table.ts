import { sql } from "drizzle-orm";
import { bigint, index, pgTable, text } from "drizzle-orm/pg-core";
import { baseColumns } from "./base.columns.js";
import { organizations } from "./organizations.table.js";
import { stations } from "./stations.table.js";

/**
 * Portals table.
 * A chat session within a station for natural-language analytics.
 */
export const portals = pgTable(
  "portals",
  {
    ...baseColumns,
    organizationId: text("organization_id")
      .notNull()
      .references(() => organizations.id),
    stationId: text("station_id")
      .notNull()
      .references(() => stations.id),
    name: text("name").notNull(),
    lastOpened: bigint("last_opened", { mode: "number" }),
  },
  (table) => [
    // #1080: the dashboard's per-station "last portal" read (one user's live
    // portals in an org, grouped by station).
    index("portals_org_creator_station_idx")
      .on(table.organizationId, table.createdBy, table.stationId)
      .where(sql`deleted IS NULL`),
  ]
);
