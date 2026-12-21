import { z } from "zod";

import { CoreModel, CoreSchema, ModelFactory } from "./base.model.js";
import { findBuiltinUnit } from "../registries/units.js";

/**
 * Org units (#1349): named units an organization adds beside the built-ins
 * (`registries/units.ts`), such as "desks" or "beds". A number column names
 * one by id. Sync with the Drizzle `units` table is enforced at compile time
 * via `apps/api/src/db/schema/type-checks.ts`.
 */

export const OrgUnitSchema = CoreSchema.extend({
  organizationId: z.string(),
  key: z.string().regex(/^[a-z][a-z0-9_]*$/),
  label: z.string(),
  suffix: z.string(),
});

export type OrgUnit = z.infer<typeof OrgUnitSchema>;

export class OrgUnitModel extends CoreModel<OrgUnit> {
  get schema() {
    return OrgUnitSchema;
  }

  parse(): OrgUnit {
    return this.schema.parse(this._model);
  }

  validate(): z.ZodSafeParseResult<OrgUnit> {
    return this.schema.safeParse(this._model);
  }
}

export class OrgUnitModelFactory extends ModelFactory<OrgUnit, OrgUnitModel> {
  create(createdBy: string): OrgUnitModel {
    const baseModel = this._coreModelFactory.create(createdBy);
    return new OrgUnitModel(baseModel.toJSON());
  }
}

/** A column's unit, resolved for display and metadata. */
export const ResolvedUnitSchema = z.object({
  /** ISO 4217 code, when the unit is or includes a currency. */
  currency: z.string().nullable(),
  named: z
    .object({ key: z.string(), label: z.string(), suffix: z.string() })
    .nullable(),
  /** "USD", "sq ft", or a rate: "USD / sq ft". */
  label: z.string(),
});

export type ResolvedUnit = z.infer<typeof ResolvedUnitSchema>;

/** The unit fields a number column carries. */
export interface ColumnUnitFields {
  unitCurrency: string | null;
  unitBuiltin: string | null;
  unitOrgUnitId: string | null;
}

/**
 * Resolves a column's unit fields. A named unit that can't be found (an org
 * unit the caller's map lacks) is dropped rather than guessed, so the result
 * keeps only what's known.
 */
export function resolveColumnUnit(
  column: ColumnUnitFields,
  orgUnits: ReadonlyMap<string, OrgUnit>
): ResolvedUnit | null {
  const builtin = column.unitBuiltin
    ? findBuiltinUnit(column.unitBuiltin)
    : undefined;
  const org = column.unitOrgUnitId
    ? orgUnits.get(column.unitOrgUnitId)
    : undefined;
  const namedSource = builtin ?? org;
  const named = namedSource
    ? {
        key: namedSource.key,
        label: namedSource.label,
        suffix: namedSource.suffix,
      }
    : null;
  const currency = column.unitCurrency;

  if (!currency && !named) return null;
  const label =
    currency && named
      ? `${currency} / ${named.suffix}`
      : (currency ?? named!.suffix);
  return { currency, named, label };
}
