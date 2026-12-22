import { DbService } from "./db.service.js";
import { ApiError } from "./http.service.js";
import { ApiCode } from "../constants/api-codes.constants.js";
import type { DbClient } from "../db/repositories/base.repository.js";
import { lockUnit } from "../utils/unit-lock.util.js";

/** A column definition's number fields (#1349), as stored. */
export interface NumberFields {
  type: string;
  canonicalFormat: string | null;
  scale: number | null;
  unitCurrency: string | null;
  unitBuiltin: string | null;
  unitOrgUnitId: string | null;
}

const NUMBER_ONLY = [
  "scale",
  "unitCurrency",
  "unitBuiltin",
  "unitOrgUnitId",
] as const;

const invalid = (message: string) =>
  new ApiError(400, ApiCode.COLUMN_DEFINITION_INVALID_PAYLOAD, message);

/**
 * Shared validation logic for column definition operations.
 * Used by both the REST router and entity management tools.
 */
export class ColumnDefinitionValidationService {
  /**
   * Validate that `validationPattern` is a syntactically valid regular expression.
   * Throws 400 if the pattern cannot be compiled.
   */
  static validatePattern(validationPattern: string | null | undefined): void {
    if (validationPattern == null) return;
    try {
      new RegExp(validationPattern);
    } catch {
      throw new ApiError(
        400,
        ApiCode.COLUMN_DEFINITION_INVALID_VALIDATION_PATTERN,
        `Invalid validationPattern: "${validationPattern}" is not a valid regular expression`
      );
    }
  }

  /**
   * The number fields a write leaves stored (#1349), from the stored row
   * (null on create) and the body. Scale and unit belong to number columns,
   * which carry no canonical format; a column names one named unit at most.
   * A type change away from `number` clears scale and unit, and one to
   * `number` clears the format. Setting one kind of named unit clears the
   * other unless the body names both. Throws 400 on a body that breaks
   * these rules against the stored type.
   */
  static resolveNumberFields(
    existing: NumberFields | null,
    body: Partial<NumberFields>
  ): Omit<NumberFields, "type"> {
    const base: NumberFields = existing
      ? {
          type: existing.type,
          canonicalFormat: existing.canonicalFormat,
          scale: existing.scale,
          unitCurrency: existing.unitCurrency,
          unitBuiltin: existing.unitBuiltin,
          unitOrgUnitId: existing.unitOrgUnitId,
        }
      : {
          type: body.type ?? "string",
          canonicalFormat: null,
          scale: null,
          unitCurrency: null,
          unitBuiltin: null,
          unitOrgUnitId: null,
        };
    const next: NumberFields = { ...base };
    const FIELDS = ["type", "canonicalFormat", ...NUMBER_ONLY] as const;
    for (const key of FIELDS) {
      if (body[key] !== undefined) {
        (next as unknown as Record<string, unknown>)[key] = body[key];
      }
    }
    if (body.unitBuiltin != null && body.unitOrgUnitId === undefined) {
      next.unitOrgUnitId = null;
    }
    if (body.unitOrgUnitId != null && body.unitBuiltin === undefined) {
      next.unitBuiltin = null;
    }

    if (next.type === "number") {
      if (body.canonicalFormat != null) {
        throw invalid(
          "Number columns set decimal places and a unit instead of a format"
        );
      }
      if (base.type !== "number") next.canonicalFormat = null;
    } else {
      for (const key of NUMBER_ONLY) {
        if (body[key] != null) {
          throw invalid("Only number columns have decimal places and a unit");
        }
        next[key] = null;
      }
    }
    if (next.unitBuiltin != null && next.unitOrgUnitId != null) {
      throw invalid("Pick one unit");
    }
    const { type: _type, ...fields } = next;
    return fields;
  }

  /**
   * An org unit a column is being attached to must be live in the caller's
   * org (#1349). Holds the unit's lock shared until `tx` ends, so a delete
   * can't remove it between this check and the write.
   */
  static async assertOrgUnitAttachable(
    organizationId: string,
    unitId: string,
    tx: DbClient
  ): Promise<void> {
    await lockUnit(unitId, "shared", tx);
    const unit = await DbService.repository.units.findInOrganization(
      organizationId,
      unitId,
      tx
    );
    if (!unit) {
      throw new ApiError(
        400,
        ApiCode.COLUMN_DEFINITION_UNIT_UNKNOWN,
        "That unit doesn't exist in this organization"
      );
    }
  }

  /**
   * Validate that a column definition can be deleted.
   * Blocks if any field mappings reference it directly via columnDefinitionId.
   */
  static async validateDelete(columnDefinitionId: string): Promise<void> {
    const depsByColumn =
      await DbService.repository.fieldMappings.findByColumnDefinitionId(
        columnDefinitionId
      );

    if (depsByColumn.length > 0) {
      throw new ApiError(
        422,
        ApiCode.COLUMN_DEFINITION_HAS_DEPENDENCIES,
        "Column definition has dependent field mappings",
        {
          fieldMappings: depsByColumn.map((fm) => fm.id),
        }
      );
    }
  }
}
