import { pgTable, text, jsonb, pgEnum } from "drizzle-orm/pg-core";

import type { AiModelAttribution } from "@portalai/core/registries";

import { baseColumns } from "./base.columns.js";
import { portals } from "./portals.table.js";
import { organizations } from "./organizations.table.js";

/**
 * Portal message role enum.
 */
export const portalMessageRoleEnum = pgEnum("portal_message_role", [
  "user",
  "assistant",
]);

/**
 * Portal messages table.
 * Stores individual messages in a portal chat session.
 */
export const portalMessages = pgTable("portal_messages", {
  ...baseColumns,
  portalId: text("portal_id")
    .notNull()
    .references(() => portals.id),
  organizationId: text("organization_id")
    .notNull()
    .references(() => organizations.id),
  role: portalMessageRoleEnum("role").notNull(),
  blocks: jsonb("blocks").$type<Record<string, unknown>[]>().notNull(),
  /** #1179: the model that wrote an assistant turn; null on user turns and
   *  on turns stored before attribution. */
  model: jsonb("model").$type<AiModelAttribution | null>(),
  /** #1407: the sender's browser zone on a user message sent with one;
   *  the turn answering it states the viewer's times in it. */
  timeZone: text("time_zone"),
});
