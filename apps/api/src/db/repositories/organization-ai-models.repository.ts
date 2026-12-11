/**
 * Repository for `organization_ai_models` (#1179): an org's saved AI model
 * per role. Only live rows mean anything; a role with no live row serves its
 * default.
 *
 * Writes key on the partial unique index `(organization_id, role) WHERE
 * deleted IS NULL`, so two concurrent saves for one role converge on one live
 * row: the insert's `ON CONFLICT` restates the index predicate and updates
 * the row the other save inserted, with no read-then-write gap.
 */

import { and, asc, eq, isNull } from "drizzle-orm";
import type { IndexColumn } from "drizzle-orm/pg-core";

import type { AiAccount, AiModelRole } from "@portalai/core/registries";

import { organizationAiModels } from "../schema/index.js";
import type {
  OrganizationAiModelSelect,
  OrganizationAiModelInsert,
} from "../schema/zod.js";
import { db } from "../client.js";
import { Repository, type DbClient } from "./base.repository.js";
import { SystemUtilities } from "../../utils/system.util.js";

/** A row as stored, with `role` and `account` narrowed to core's enums
 *  (drizzle-zod's select schema reads both as plain text). */
export type OrganizationAiModelRow = typeof organizationAiModels.$inferSelect;

/** A stored choice: which model, on whose account. */
export interface AiModelChoiceWrite {
  modelId: string;
  account: AiAccount;
  /** Set exactly when `account` is "org" (#1181). */
  credentialId?: string;
}

export class OrganizationAiModelsRepository extends Repository<
  typeof organizationAiModels,
  OrganizationAiModelSelect,
  OrganizationAiModelInsert
> {
  constructor() {
    super(organizationAiModels);
  }

  /** The org's live choices, one per role at most, in role order. */
  async findByOrganizationId(
    organizationId: string,
    client: DbClient = db
  ): Promise<OrganizationAiModelRow[]> {
    return await (client as typeof db)
      .select()
      .from(organizationAiModels)
      .where(
        and(
          eq(organizationAiModels.organizationId, organizationId),
          isNull(organizationAiModels.deleted)
        )
      )
      .orderBy(asc(organizationAiModels.role), asc(organizationAiModels.id));
  }

  /**
   * Store `choice` for the role: updates the live row in place, or inserts
   * one. A concurrent save for the same role lands on the same row.
   */
  async upsertForRole(
    organizationId: string,
    role: AiModelRole,
    choice: AiModelChoiceWrite,
    actorId: string,
    client: DbClient = db
  ): Promise<OrganizationAiModelRow> {
    const now = Date.now();
    const [row] = await (client as typeof db)
      .insert(organizationAiModels)
      .values({
        id: SystemUtilities.id.v4.generate(),
        created: now,
        createdBy: actorId,
        updated: null,
        updatedBy: null,
        deleted: null,
        deletedBy: null,
        organizationId,
        role,
        modelId: choice.modelId,
        account: choice.account,
        // #1181: the org credential, exactly when the account is the org's.
        credentialId: choice.credentialId ?? null,
      })
      .onConflictDoUpdate({
        target: [
          organizationAiModels.organizationId,
          organizationAiModels.role,
        ] as IndexColumn[],
        targetWhere: isNull(organizationAiModels.deleted),
        set: {
          modelId: choice.modelId,
          account: choice.account,
          credentialId: choice.credentialId ?? null,
          updated: now,
          updatedBy: actorId,
        },
      })
      .returning();
    return row;
  }

  /**
   * Return the role to its default by soft-deleting its live row. A role
   * with no live row is left as it is. Returns whether a row was deleted.
   */
  async resetRole(
    organizationId: string,
    role: AiModelRole,
    actorId: string,
    client: DbClient = db
  ): Promise<boolean> {
    const rows = await (client as typeof db)
      .update(organizationAiModels)
      .set({ deleted: Date.now(), deletedBy: actorId })
      .where(
        and(
          eq(organizationAiModels.organizationId, organizationId),
          eq(organizationAiModels.role, role),
          isNull(organizationAiModels.deleted)
        )
      )
      .returning({ id: organizationAiModels.id });
    return rows.length > 0;
  }
}

export const organizationAiModelsRepo = new OrganizationAiModelsRepository();
