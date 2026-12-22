import { eq, and, inArray, isNull } from "drizzle-orm";

import { db } from "../db/client.js";
import { DbService } from "./db.service.js";
import { ApiError } from "./http.service.js";
import { CuratedViewDependencyService } from "./curated-view-dependency.service.js";
import { ApiCode } from "../constants/api-codes.constants.js";
import { connectorEntities, fieldMappings } from "../db/schema/index.js";
import {
  Repository,
  type DbClient,
} from "../db/repositories/base.repository.js";

const NORMALIZED_KEY_REGEX = /^[a-z][a-z0-9_]*$/;
const BOOLEAN_FORMAT_REGEX = /^.+\/.+$/;

export interface FieldMappingCascadeResult {
  cascadedEntityGroupMembers: number;
  counterpartCleared: boolean;
}

/**
 * Shared validation and cascade logic for field mapping operations.
 * Used by both the REST router and entity management tools.
 */
/** #1349: the number formats a column's decimal places replaced. */
export function isRetiredNumberFormat(
  format: string | null | undefined
): boolean {
  return format === "currency" || (format?.startsWith("precision:") ?? false);
}

export class FieldMappingValidationService {
  /**
   * Validate that `normalizedKey` matches the required format: lowercase
   * letters, digits, and underscores, starting with a letter.
   */
  static validateNormalizedKey(normalizedKey: string): void {
    if (!NORMALIZED_KEY_REGEX.test(normalizedKey)) {
      throw new ApiError(
        400,
        ApiCode.FIELD_MAPPING_INVALID_NORMALIZED_KEY,
        `Invalid normalizedKey "${normalizedKey}": must match /^[a-z][a-z0-9_]*$/`
      );
    }
  }

  /**
   * Validate that `normalizedKey` is unique within the connector entity.
   * Pass `excludeId` when updating an existing mapping to exclude itself.
   */
  /**
   * #802: refuse a `normalizedKey` rename a curated view's filter depends on
   * (`409 FIELD_MAPPING_KEY_IN_VIEW`). Call it in the transaction that writes
   * the rename: it takes the entity's view-dependency lock.
   */
  static async assertKeyChangeKeepsViews(
    mapping: {
      id: string;
      organizationId: string;
      connectorEntityId: string;
      normalizedKey: string;
      sourceField: string;
    },
    newKey: string | undefined,
    tx: DbClient
  ): Promise<void> {
    await CuratedViewDependencyService.assertKeyRenameKeepsViews(
      mapping.organizationId,
      mapping,
      newKey,
      tx
    );
  }

  static async validateNormalizedKeyUniqueness(
    connectorEntityId: string,
    normalizedKey: string,
    excludeId?: string
  ): Promise<void> {
    const existing = await DbService.repository.fieldMappings.findMany(
      and(
        eq(fieldMappings.connectorEntityId, connectorEntityId),
        eq(fieldMappings.normalizedKey, normalizedKey)
      )
    );

    const conflicts = excludeId
      ? existing.filter((fm) => fm.id !== excludeId)
      : existing;

    if (conflicts.length > 0) {
      throw new ApiError(
        409,
        ApiCode.FIELD_MAPPING_DUPLICATE_NORMALIZED_KEY,
        "A field mapping with this normalizedKey already exists on the same connector entity"
      );
    }
  }

  /**
   * Validate that `enumValues` is an array of non-empty strings when provided.
   */
  static validateEnumValues(enumValues: string[] | null | undefined): void {
    if (enumValues == null) return;
    if (!Array.isArray(enumValues) || enumValues.length === 0) {
      throw new ApiError(
        400,
        ApiCode.FIELD_MAPPING_INVALID_ENUM_VALUES,
        "enumValues must be a non-empty array of strings"
      );
    }
    for (const val of enumValues) {
      if (typeof val !== "string" || val.trim().length === 0) {
        throw new ApiError(
          400,
          ApiCode.FIELD_MAPPING_INVALID_ENUM_VALUES,
          "Each enumValues entry must be a non-empty string"
        );
      }
    }
  }

  /**
   * Validate that `format` is compatible with the column definition type.
   * - For `boolean` type: format must follow `"trueLabel/falseLabel"` pattern.
   * - For `number` type (#1349): `eu`, `,` or a separator pattern; never
   *   `currency` or `precision:N`.
   */
  static validateFormat(
    format: string | null | undefined,
    columnType: string
  ): void {
    if (format == null) return;
    // #1349: decimal places belong to the column now, so a mapping's number
    // format only says how the source writes numbers (`eu`, a separator
    // pattern), never how many places to keep.
    if (
      columnType === "number" &&
      (isRetiredNumberFormat(format) ||
        /[A-Za-z]/.test(format.replace(/^eu$/, "")))
    ) {
      throw new ApiError(
        400,
        ApiCode.FIELD_MAPPING_INVALID_FORMAT,
        isRetiredNumberFormat(format)
          ? "Set decimal places on the column instead."
          : `Invalid format for number type: "${format}". Use eu, or a pattern such as #.##0,00 that shows the separators.`
      );
    }
    if (columnType === "boolean" && !BOOLEAN_FORMAT_REGEX.test(format)) {
      throw new ApiError(
        400,
        ApiCode.FIELD_MAPPING_INVALID_FORMAT,
        `Invalid format for boolean type: "${format}" must follow "trueLabel/falseLabel" pattern`
      );
    }
  }

  /**
   * Validate that a field mapping can be deleted.
   * Blocks if the connector entity has any records.
   */
  static async validateDelete(fieldMappingId: string): Promise<void> {
    const mapping =
      await DbService.repository.fieldMappings.findById(fieldMappingId);
    if (!mapping) {
      throw new ApiError(
        404,
        ApiCode.FIELD_MAPPING_NOT_FOUND,
        "Field mapping not found"
      );
    }

    const recordCount =
      await DbService.repository.entityRecords.countByConnectorEntityId(
        mapping.connectorEntityId
      );
    if (recordCount > 0) {
      throw new ApiError(
        409,
        ApiCode.FIELD_MAPPING_DELETE_HAS_RECORDS,
        `Cannot delete field mapping: the connector entity has ${recordCount} record${recordCount !== 1 ? "s" : ""}. Delete the records first.`
      );
    }

    // #802: a mapping a curated view projects or filters on can't go — the
    // view would break, and dropping its last projected column would widen
    // it to every column. The user edits or deletes the view first. An early
    // answer (the tool lists it per item); executeDelete re-checks under the
    // lock, in the transaction that deletes.
    await DbService.transaction((tx) =>
      CuratedViewDependencyService.assertMappingsNotInViews(
        mapping.organizationId,
        [mapping],
        `field mapping "${mapping.sourceField}"`,
        tx
      )
    );
  }

  /**
   * #769: the entities a write to these mappings touches, for the job lock:
   * each mapping's own, plus (when it references one) the entity its
   * counterpart lives on, since deleting a reference mapping also clears the
   * counterpart (`executeDelete`). Org-scoped; ids only.
   */
  static async lockEntityIds(
    mappings: Array<{
      organizationId: string;
      connectorEntityId: string;
      refEntityKey: string | null;
    }>,
    client: DbClient = db
  ): Promise<string[]> {
    const ids = new Set(mappings.map((m) => m.connectorEntityId));
    const byOrg = new Map<string, Set<string>>();
    for (const m of mappings) {
      if (!m.refEntityKey) continue;
      const keys = byOrg.get(m.organizationId) ?? new Set<string>();
      byOrg.set(m.organizationId, keys.add(m.refEntityKey));
    }
    for (const [organizationId, keys] of byOrg) {
      const rows = await (client as typeof db)
        .select({ id: connectorEntities.id })
        .from(connectorEntities)
        .where(
          and(
            eq(connectorEntities.organizationId, organizationId),
            inArray(connectorEntities.key, [...keys]),
            isNull(connectorEntities.deleted)
          )
        );
      for (const r of rows) ids.add(r.id);
    }
    return [...ids];
  }

  /**
   * #829: the entity of the counterpart mapping that deleting `mapping` would
   * clear (`executeDelete` nulls its back-reference), or null when there's
   * none. Deleting a mapping writes that entity too, so the caller needs
   * write on it as well. Org-scoped.
   */
  static async counterpartEntityId(
    mapping: {
      organizationId: string;
      connectorEntityId: string;
      refEntityKey: string | null;
      refNormalizedKey: string | null;
    },
    client: DbClient = db
  ): Promise<string | null> {
    if (!mapping.refEntityKey || !mapping.refNormalizedKey) return null;
    const entity = await DbService.repository.connectorEntities.findById(
      mapping.connectorEntityId,
      client
    );
    if (!entity) return null;
    const counterpart =
      await DbService.repository.fieldMappings.findCounterpart(
        mapping.organizationId,
        entity.key,
        mapping.refEntityKey,
        mapping.refNormalizedKey,
        client
      );
    return counterpart?.connectorEntityId ?? null;
  }

  /**
   * Execute a cascade soft-delete of a field mapping, its dependent
   * entity group members, and clear bidirectional counterpart reference.
   *
   * When `client` is provided the operations run on that client directly
   * (useful for joining an outer transaction). Otherwise a new transaction
   * is created internally.
   */
  static async executeDelete(
    fieldMappingId: string,
    userId: string,
    client?: DbClient
  ): Promise<FieldMappingCascadeResult> {
    const mapping =
      await DbService.repository.fieldMappings.findById(fieldMappingId);
    if (!mapping) {
      throw new ApiError(
        404,
        ApiCode.FIELD_MAPPING_NOT_FOUND,
        "Field mapping not found"
      );
    }

    const run = async (tx: DbClient): Promise<FieldMappingCascadeResult> => {
      // #802: authoritative — under the entity's view-dependency lock, so no
      // view can start using the mapping before this transaction commits.
      await CuratedViewDependencyService.assertMappingsNotInViews(
        mapping.organizationId,
        [mapping],
        `field mapping "${mapping.sourceField}"`,
        tx
      );
      await DbService.repository.fieldMappings.softDelete(
        fieldMappingId,
        userId,
        tx
      );
      const cascadedEntityGroupMembers =
        await DbService.repository.entityGroupMembers.softDeleteByLinkFieldMappingId(
          fieldMappingId,
          userId,
          tx
        );

      let counterpartCleared = false;
      if (mapping.refEntityKey && mapping.refNormalizedKey) {
        // Look up the entity key for the mapping's connector entity
        const entity = await DbService.repository.connectorEntities.findById(
          mapping.connectorEntityId,
          tx
        );
        if (entity) {
          const counterpart =
            await DbService.repository.fieldMappings.findCounterpart(
              mapping.organizationId,
              entity.key,
              mapping.refEntityKey,
              mapping.refNormalizedKey,
              tx
            );
          if (counterpart) {
            await DbService.repository.fieldMappings.update(
              counterpart.id,
              {
                refNormalizedKey: null,
                refEntityKey: null,
                updated: Date.now(),
                updatedBy: userId,
              },
              tx
            );
            counterpartCleared = true;
          }
        }
      }

      return { cascadedEntityGroupMembers, counterpartCleared };
    };

    if (client) return run(client);
    return Repository.transaction(run);
  }
}
