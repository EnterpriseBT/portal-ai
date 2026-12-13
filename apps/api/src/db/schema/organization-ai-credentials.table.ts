import {
  bigint,
  index,
  integer,
  pgTable,
  text,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";

import type {
  AiCredentialRejection,
  AiCredentialStatus,
} from "@portalai/core/contracts";
import type { AiConnectionType } from "@portalai/core/registries";

import { baseColumns } from "./base.columns.js";
import { organizations } from "./organizations.table.js";

/**
 * An org's saved AI provider credentials (#1181).
 *
 * `secrets` is an AES-256-GCM blob (`utils/crypto.util.ts`) bound by AAD to
 * `org:<organizationId>|credential:<id>`, so a blob copied to another row or
 * org won't decrypt. Only `OrganizationAiCredentialsRepository` reads or
 * writes it. Rows are hard-deleted: `deleted` stays null.
 *
 * `provider`, `status` and `rejected_reason` are validated by core; the table
 * keeps them as text so widening a vocabulary needs no migration.
 */
export const organizationAiCredentials = pgTable(
  "organization_ai_credentials",
  {
    ...baseColumns,
    organizationId: text("organization_id")
      .notNull()
      .references(() => organizations.id),
    name: text("name").notNull(),
    provider: text("provider").$type<AiConnectionType>().notNull(),
    region: text("region"),
    resourceName: text("resource_name"),
    location: text("location"),
    project: text("project"),
    secrets: text("secrets").notNull(),
    keyHint: text("key_hint").notNull(),
    version: integer("version").notNull().default(1),
    status: text("status")
      .$type<AiCredentialStatus>()
      .notNull()
      .default("active"),
    rejectedReason: text("rejected_reason").$type<AiCredentialRejection>(),
    rejectedAt: bigint("rejected_at", { mode: "number" }),
  },
  (table) => [
    uniqueIndex("organization_ai_credentials_org_name_unique")
      .on(table.organizationId, table.name)
      .where(sql`deleted IS NULL`),
    index("organization_ai_credentials_org_idx")
      .on(table.organizationId)
      .where(sql`deleted IS NULL`),
  ]
);
