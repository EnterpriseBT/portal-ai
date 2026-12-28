import { z } from "zod";

import {
  AiAccountSchema,
  AiModelRoleSchema,
} from "../registries/ai-model-roles.js";
import { CoreModel, CoreSchema, ModelFactory } from "./base.model.js";

/**
 * An org's saved AI model for one role (#1179). Only choices that differ
 * from the role's default are stored: no live row means the default, so an
 * org that never chose follows an operator's change of default. Each row
 * names its account explicitly (`platform` or `org`, #1181).
 *
 * Sync with the Drizzle `organization_ai_models` table is enforced at compile
 * time via `apps/api/src/db/schema/type-checks.ts`.
 */
export const OrganizationAiModelSchema = CoreSchema.extend({
  organizationId: z.string(),
  role: AiModelRoleSchema,
  modelId: z.string().min(1),
  account: AiAccountSchema,
  /** The org credential the role runs on; set exactly when `account` is
   *  "org" (a database check holds it, #1181). */
  credentialId: z.string().nullable(),
});
export type OrganizationAiModel = z.infer<typeof OrganizationAiModelSchema>;

export class OrganizationAiModelModel extends CoreModel<OrganizationAiModel> {
  get schema() {
    return OrganizationAiModelSchema;
  }

  parse(): OrganizationAiModel {
    return this.schema.parse(this._model);
  }

  validate(): z.ZodSafeParseResult<OrganizationAiModel> {
    return this.schema.safeParse(this._model);
  }
}

/** @keep part of the documented schema, class, factory pattern */
export class OrganizationAiModelModelFactory extends ModelFactory<
  OrganizationAiModel,
  OrganizationAiModelModel
> {
  create(createdBy: string): OrganizationAiModelModel {
    const baseModel = this._coreModelFactory.create(createdBy);
    return new OrganizationAiModelModel(baseModel.toJSON());
  }
}
