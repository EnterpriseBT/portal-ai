import { z } from "zod";
import { CoreModel, CoreSchema, ModelFactory } from "./base.model.js";
import { SyncTruncationSchema } from "./api-connector.model.js";

/**
 * Connector Instances model.
 * Represents a configured instance of a connector definition,
 * scoped to an organization.
 *
 * Sync with the Drizzle `connector_instances` table is enforced at
 * compile time via `apps/api/src/db/schema/type-checks.ts` and at
 * runtime via drizzle-zod derived schemas in
 * `apps/api/src/db/schema/zod.ts`.
 */
export const ConnectorInstanceSchema = CoreSchema.extend({
  connectorDefinitionId: z.string(),
  organizationId: z.string(),
  name: z.string(),
  status: z.enum(["active", "inactive", "error", "pending"]),
  config: z.record(z.string(), z.unknown()).nullable(),
  credentials: z.string().nullable(),
  lastSyncAt: z.number().nullable(),
  lastErrorMessage: z.string().nullable(),
  /**
   * #1164: the last successful sync's truncations (endpoints stopped at a
   * user limit), or null when it reached every endpoint's end. Optional so
   * the existing create paths needn't set it.
   */
  lastSyncTruncation: z.array(SyncTruncationSchema).nullable().optional(),
  enabledCapabilityFlags: z
    .object({
      sync: z.boolean().optional(),
      read: z.boolean().optional(),
      write: z.boolean().optional(),
      push: z.boolean().optional(),
    })
    .nullable(),
});

export type ConnectorInstance = z.infer<typeof ConnectorInstanceSchema>;

export class ConnectorInstanceModel extends CoreModel<ConnectorInstance> {
  get schema() {
    return ConnectorInstanceSchema;
  }

  parse(): ConnectorInstance {
    return this.schema.parse(this._model);
  }

  validate(): z.ZodSafeParseResult<ConnectorInstance> {
    return this.schema.safeParse(this._model);
  }
}

export class ConnectorInstanceModelFactory extends ModelFactory<
  ConnectorInstance,
  ConnectorInstanceModel
> {
  create(createdBy: string): ConnectorInstanceModel {
    const baseModel = this._coreModelFactory.create(createdBy);
    const connectorInstanceModel = new ConnectorInstanceModel(
      baseModel.toJSON()
    );
    return connectorInstanceModel;
  }
}
