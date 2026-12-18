import { z } from "zod";
import { CoreModel, CoreSchema, ModelFactory } from "./base.model.js";

/**
 * A viewer's choice of source for a pin that runs as each viewer (#1248).
 *
 * The pin's SQL names a view by `viewKey`; for this viewer, their readable
 * `curatedViewId` (on the same entity) is served under that key. One live row
 * per (pin, viewer, key). A key with no row falls back to the viewer's first
 * candidate.
 *
 * Sync with the Drizzle `pin_viewer_sources` table is enforced at compile
 * time via `apps/api/src/db/schema/type-checks.ts` and at runtime via
 * drizzle-zod derived schemas in `apps/api/src/db/schema/zod.ts`.
 */
export const PinViewerSourceSchema = CoreSchema.extend({
  organizationId: z.string(),
  portalResultId: z.string(),
  userId: z.string(),
  viewKey: z.string().min(1),
  curatedViewId: z.string(),
});

export type PinViewerSource = z.infer<typeof PinViewerSourceSchema>;

export class PinViewerSourceModel extends CoreModel<PinViewerSource> {
  get schema() {
    return PinViewerSourceSchema;
  }

  parse(): PinViewerSource {
    return this.schema.parse(this._model);
  }

  validate(): z.ZodSafeParseResult<PinViewerSource> {
    return this.schema.safeParse(this._model);
  }
}

export class PinViewerSourceModelFactory extends ModelFactory<
  PinViewerSource,
  PinViewerSourceModel
> {
  create(createdBy: string): PinViewerSourceModel {
    const baseModel = this._coreModelFactory.create(createdBy);
    return new PinViewerSourceModel(baseModel.toJSON());
  }
}
