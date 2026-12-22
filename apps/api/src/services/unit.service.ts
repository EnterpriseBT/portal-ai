/**
 * An organization's own units (#1349): desks, beds, seats of its own kind.
 * Built-in units and ISO 4217 currencies live in core's registry, so a unit
 * key may not be one of theirs. A unit is a label: nothing converts.
 *
 * A delete takes the unit's lock exclusively, then refuses while a live
 * column definition names it; a column create or edit that attaches the unit
 * holds the same lock shared, so the two can't interleave. Units are
 * soft-deleted, because deleted column definitions may still point at one.
 */

import crypto from "crypto";

import { and, eq } from "drizzle-orm";

import type {
  UnitCreateRequestBody,
  UnitInUseDetails,
  UnitListQuery,
  UnitUpdateRequestBody,
} from "@portalai/core/contracts";
import type { OrgUnit } from "@portalai/core/models";
import { findBuiltinUnit, findCurrency } from "@portalai/core/registries";

import { ApiCode } from "../constants/api-codes.constants.js";
import type { DbClient } from "../db/repositories/base.repository.js";
import { columnDefinitions } from "../db/schema/index.js";
import type { UnitSelect } from "../db/schema/zod.js";
import { DbService } from "./db.service.js";
import { ApiError } from "./http.service.js";
import { ObjectAccessService } from "./object-access.service.js";
import type { PermissionSet } from "./permission-set.js";
import { lockOrgUnitCreates, lockUnit } from "../utils/unit-lock.util.js";

/** The most units an organization can add. */
export const MAX_ORG_UNITS = 200;

const repos = () => DbService.repository;

const toModel = (row: UnitSelect): OrgUnit => row as OrgUnit;

/** Before and after a write, for the audit entry. */
export interface UnitWriteResult {
  unit: OrgUnit;
  before: OrgUnit | null;
}

export class UnitService {
  /** The org's units by label, filtered by `search` on label or key. */
  static async list(
    organizationId: string,
    query: UnitListQuery
  ): Promise<{ units: OrgUnit[]; total: number }> {
    const rows = await repos().units.findByOrganizationId(organizationId);
    const needle = query.search?.trim().toLowerCase();
    const matched = needle
      ? rows.filter(
          (r) =>
            r.label.toLowerCase().includes(needle) ||
            r.key.toLowerCase().includes(needle)
        )
      : rows;
    const offset = query.offset ?? 0;
    const limit = query.limit ?? MAX_ORG_UNITS;
    return {
      units: matched.slice(offset, offset + limit).map(toModel),
      total: matched.length,
    };
  }

  /** One of the org's units, else `404 UNIT_NOT_FOUND`. */
  static async get(
    organizationId: string,
    id: string,
    client?: DbClient
  ): Promise<OrgUnit> {
    const row = await repos().units.findInOrganization(
      organizationId,
      id,
      client
    );
    if (!row) {
      throw new ApiError(404, ApiCode.UNIT_NOT_FOUND, "Unit not found");
    }
    return toModel(row);
  }

  static async create(
    organizationId: string,
    userId: string,
    body: UnitCreateRequestBody
  ): Promise<UnitWriteResult> {
    UnitService.assertKeyNotReserved(body.key);
    return DbService.transaction(async (tx) => {
      await lockOrgUnitCreates(organizationId, tx);
      const count = await repos().units.countByOrganization(organizationId, tx);
      if (count >= MAX_ORG_UNITS) {
        throw new ApiError(
          409,
          ApiCode.UNIT_LIMIT_REACHED,
          `An organization can have at most ${MAX_ORG_UNITS} units. Delete one to add another.`
        );
      }
      if (await repos().units.findByKey(organizationId, body.key, tx)) {
        throw new ApiError(
          409,
          ApiCode.UNIT_KEY_TAKEN,
          `Your organization already has a unit with the key ${body.key}.`
        );
      }
      const row = await repos().units.create(
        {
          id: crypto.randomUUID(),
          created: Date.now(),
          createdBy: userId,
          updated: null,
          updatedBy: null,
          deleted: null,
          deletedBy: null,
          organizationId,
          key: body.key,
          label: body.label,
          suffix: body.suffix,
        },
        tx
      );
      return { unit: toModel(row), before: null };
    });
  }

  /** Renames a unit or changes its suffix. Its key never changes. */
  static async update(
    organizationId: string,
    userId: string,
    id: string,
    body: UnitUpdateRequestBody
  ): Promise<UnitWriteResult> {
    return DbService.transaction(async (tx) => {
      const before = await UnitService.get(organizationId, id, tx);
      const row = await repos().units.update(
        id,
        {
          label: body.label ?? before.label,
          suffix: body.suffix ?? before.suffix,
          updated: Date.now(),
          updatedBy: userId,
        },
        tx
      );
      if (!row) {
        throw new ApiError(404, ApiCode.UNIT_NOT_FOUND, "Unit not found");
      }
      return { unit: toModel(row), before };
    });
  }

  /**
   * Deletes a unit. Refused with `409 UNIT_IN_USE` while a live column
   * definition names it: the readable ones by name, the rest counted.
   */
  static async remove(
    organizationId: string,
    userId: string,
    id: string,
    permissions: PermissionSet
  ): Promise<OrgUnit> {
    return DbService.transaction(async (tx) => {
      await lockUnit(id, "exclusive", tx);
      const unit = await UnitService.get(organizationId, id, tx);
      const details = await UnitService.referrersOf(
        organizationId,
        id,
        permissions,
        tx
      );
      if (details.referrers.length > 0 || details.hiddenCount > 0) {
        throw new ApiError(
          409,
          ApiCode.UNIT_IN_USE,
          `${unit.label} is used by columns. Change their unit first.`,
          details
        );
      }
      await repos().units.softDelete(id, userId, tx);
      return unit;
    });
  }

  /** The live column definitions that name the unit. */
  static async referrersOf(
    organizationId: string,
    unitId: string,
    permissions: PermissionSet,
    tx: DbClient
  ): Promise<UnitInUseDetails> {
    const rows = await repos().columnDefinitions.findMany(
      and(
        eq(columnDefinitions.organizationId, organizationId),
        eq(columnDefinitions.unitOrgUnitId, unitId)
      )!,
      {},
      tx
    );
    const details: UnitInUseDetails = { referrers: [], hiddenCount: 0 };
    for (const row of rows) {
      if (
        ObjectAccessService.readableInOrg(
          permissions,
          organizationId,
          "column_definition",
          row
        )
      ) {
        details.referrers.push({
          type: "column_definition",
          id: row.id,
          name: row.label,
        });
      } else {
        details.hiddenCount += 1;
      }
    }
    return details;
  }

  /** A built-in unit's key or a currency code, in any case, is taken. */
  private static assertKeyNotReserved(key: string): void {
    if (findBuiltinUnit(key.toLowerCase())) {
      throw new ApiError(
        409,
        ApiCode.UNIT_KEY_RESERVED,
        `${key} is a built-in unit. Pick another key.`
      );
    }
    if (findCurrency(key.toUpperCase())) {
      throw new ApiError(
        409,
        ApiCode.UNIT_KEY_RESERVED,
        `${key} is a currency code. Pick another key.`
      );
    }
  }
}
