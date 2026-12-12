import {
  check,
  foreignKey,
  pgTable,
  text,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";

import type { AiAccount, AiModelRole } from "@portalai/core/registries";

import { baseColumns } from "./base.columns.js";
import { organizations } from "./organizations.table.js";
import { organizationAiCredentials } from "./organization-ai-credentials.table.js";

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
    /** The org credential the role runs on (#1181): set exactly when
     *  `account` is "org" on a live row, which the check below holds. */
    credentialId: text("credential_id"),
  },
  (table) => [
    uniqueIndex("organization_ai_models_org_role_unique")
      .on(table.organizationId, table.role)
      .where(sql`deleted IS NULL`),
    foreignKey({
      name: "organization_ai_models_credential_id_fk",
      columns: [table.credentialId],
      foreignColumns: [organizationAiCredentials.id],
    }),
    // Live rows only: a tombstone never runs, and rows soft-deleted before
    // #1181 may carry any account.
    check(
      "organization_ai_models_org_account_credential_check",
      sql`${table.deleted} IS NOT NULL OR (${table.account} = 'org') = (${table.credentialId} IS NOT NULL)`
    ),
  ]
);
