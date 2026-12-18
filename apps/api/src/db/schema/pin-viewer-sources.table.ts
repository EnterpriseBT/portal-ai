import { pgTable, text, uniqueIndex } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";

import { baseColumns } from "./base.columns.js";
import { organizations } from "./organizations.table.js";
import { portalResults } from "./portal-results.table.js";
import { curatedViews } from "./curated-views.table.js";

/**
 * #1248: a viewer's chosen source for a pin that runs as each viewer. The
 * pin's SQL names a view by `view_key`; for `user_id`, `curated_view_id` is
 * served under that key. One live row per (pin, viewer, key); soft-deleted
 * with the pin.
 */
export const pinViewerSources = pgTable(
  "pin_viewer_sources",
  {
    ...baseColumns,
    organizationId: text("organization_id")
      .notNull()
      .references(() => organizations.id),
    portalResultId: text("portal_result_id")
      .notNull()
      .references(() => portalResults.id),
    userId: text("user_id").notNull(),
    viewKey: text("view_key").notNull(),
    curatedViewId: text("curated_view_id")
      .notNull()
      .references(() => curatedViews.id),
  },
  (table) => [
    uniqueIndex("pin_viewer_sources_choice_unique")
      .on(table.portalResultId, table.userId, table.viewKey)
      .where(sql`deleted IS NULL`),
  ]
);
