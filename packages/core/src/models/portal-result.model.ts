import { z } from "zod";
import { CoreModel, CoreSchema, ModelFactory } from "./base.model.js";

/**
 * Portal Result model.
 * Represents a pinned/saved result produced during a portal session —
 * any durable block kind (#312): narrative text, or a data-table / `d3` /
 * `geo` recipe whose data executes live as the pin's definer (#640). Transient kinds
 * (job progress) are deliberately not part of this vocabulary.
 *
 * Sync with the Drizzle `portal_results` table is enforced at compile
 * time via `apps/api/src/db/schema/type-checks.ts` and at runtime
 * via drizzle-zod derived schemas in `apps/api/src/db/schema/zod.ts`.
 */
export const PortalResultTypeSchema = z.enum([
  "text",
  "data-table",
  "d3",
  "geo",
]);

export type PortalResultType = z.infer<typeof PortalResultTypeSchema>;

/**
 * Whose access a pin's data runs with (#640, #1248): a `user` (its creator by
 * default) or a `group`, named by `definerPrincipalId`; or `viewer`, each
 * reader's own access, with no id. #1248 dropped `role`, which nothing wrote.
 */
export const PIN_DEFINER_PRINCIPAL_TYPES = ["user", "group", "viewer"] as const;
export const PinDefinerPrincipalTypeSchema = z.enum(
  PIN_DEFINER_PRINCIPAL_TYPES
);
export type PinDefinerPrincipalType = z.infer<
  typeof PinDefinerPrincipalTypeSchema
>;

export const PortalResultSchema = CoreSchema.extend({
  organizationId: z.string(),
  stationId: z.string(),
  portalId: z.string().nullable(),
  messageId: z.string().nullable(),
  blockIndex: z.number().int().min(0).nullable(),
  name: z.string().min(1),
  type: PortalResultTypeSchema,
  content: z.record(z.string(), z.unknown()),
  definerPrincipalType: PinDefinerPrincipalTypeSchema,
  /** The user or group; `null` exactly when the pin runs as each viewer. */
  definerPrincipalId: z.string().nullable(),
}).refine(
  (v) =>
    (v.definerPrincipalType === "viewer") === (v.definerPrincipalId === null),
  {
    message: "A pin names its definer unless it runs as each viewer",
    path: ["definerPrincipalId"],
  }
);

export type PortalResult = z.infer<typeof PortalResultSchema>;

export class PortalResultModel extends CoreModel<PortalResult> {
  get schema() {
    return PortalResultSchema;
  }

  parse(): PortalResult {
    return this.schema.parse(this._model);
  }

  validate(): z.ZodSafeParseResult<PortalResult> {
    return this.schema.safeParse(this._model);
  }
}

export class PortalResultModelFactory extends ModelFactory<
  PortalResult,
  PortalResultModel
> {
  create(createdBy: string): PortalResultModel {
    const baseModel = this._coreModelFactory.create(createdBy);
    const portalResultModel = new PortalResultModel(baseModel.toJSON());
    return portalResultModel;
  }
}
