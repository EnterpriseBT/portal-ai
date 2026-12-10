import { pgTable, text, uniqueIndex } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";

import type { AiAccount, AiModelRole } from "@portalai/core/registries";

import { baseColumns } from "./base.columns.js";
import { organizations } from "./organizations.table.js";

/**
 * Organization AI model choices (#1179): one live row per role an org has
 * moved off the install's default. No row means the role's default serves,
 * so an operator's change of default reaches every org that never chose.
 * Saving the default soft-deletes the row rather than storing it.
 *
 * `role` and `account` are validated by core (`AiModelRoleSchema`,
 * `AiAccountSchema`); the table keeps them as text so widening either
 * vocabulary needs no migration.
 */
export const organizationAiModels = pgTable(
  "organization_ai_models",
  {
    ...baseColumns,
    organizationId: text("organization_id")
      .notNull()
      .references(() => organizations.id),
    role: text("role").$type<AiModelRole>().notNull(),
    modelId: text("model_id").notNull(),
    account: text("account").$type<AiAccount>().notNull(),
  },
  (table) => [
    uniqueIndex("organization_ai_models_org_role_unique")
      .on(table.organizationId, table.role)
      .where(sql`deleted IS NULL`),
  ]
);
