import { z } from "zod";

import { AiConnectionTypeSchema } from "../registries/ai-model-roles.js";
import {
  AiCredentialRejectionSchema,
  AiCredentialStatusSchema,
} from "../contracts/ai-credentials.contract.js";
import { CoreModel, CoreSchema, ModelFactory } from "./base.model.js";

/**
 * An org's saved AI provider credential (#1181). The secret fields live
 * encrypted in the API's `secrets` column and never reach this model: the
 * repository is the only code that reads them, and only for a call.
 *
 * Rows are hard-deleted (a removed key must not linger, even encrypted), so
 * `deleted` stays null.
 *
 * Sync with the Drizzle `organization_ai_credentials` table is enforced at
 * compile time via `apps/api/src/db/schema/type-checks.ts`.
 */
export const OrganizationAiCredentialSchema = CoreSchema.extend({
  organizationId: z.string(),
  name: z.string(),
  provider: AiConnectionTypeSchema,
  region: z.string().nullable(),
  resourceName: z.string().nullable(),
  location: z.string().nullable(),
  project: z.string().nullable(),
  keyHint: z.string(),
  /** Bumped on every Replace, so a stale rejection or cached client misses. */
  version: z.number().int(),
  status: AiCredentialStatusSchema,
  rejectedReason: AiCredentialRejectionSchema.nullable(),
  rejectedAt: z.number().nullable(),
});
export type OrganizationAiCredential = z.infer<
  typeof OrganizationAiCredentialSchema
>;

export class OrganizationAiCredentialModel extends CoreModel<OrganizationAiCredential> {
  get schema() {
    return OrganizationAiCredentialSchema;
  }

  parse(): OrganizationAiCredential {
    return this.schema.parse(this._model);
  }

  validate(): z.ZodSafeParseResult<OrganizationAiCredential> {
    return this.schema.safeParse(this._model);
  }
}

/** @keep part of the documented schema, class, factory pattern */
export class OrganizationAiCredentialModelFactory extends ModelFactory<
  OrganizationAiCredential,
  OrganizationAiCredentialModel
> {
  create(createdBy: string): OrganizationAiCredentialModel {
    const baseModel = this._coreModelFactory.create(createdBy);
    return new OrganizationAiCredentialModel(baseModel.toJSON());
  }
}
