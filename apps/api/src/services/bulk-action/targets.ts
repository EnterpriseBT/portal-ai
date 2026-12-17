import { and, lte } from "drizzle-orm";

import type {
  BulkSelection,
  BulkTarget,
  BulkTargetKind,
} from "@portalai/core/models";
import type { BulkActionDefinition } from "@portalai/core/registries";

import { entityRecords } from "../../db/schema/index.js";
import { DbService } from "../db.service.js";
import { EntityRecordFilterService } from "../entity-record-filter.service.js";
import { ParentAccessService } from "../parent-access.service.js";
import {
  PermissionService,
  type PermissionAction,
  type PermissionContext,
} from "../permission.service.js";
import { assertWriteCapability } from "../../utils/resolve-capabilities.util.js";

/** One batch of a selection, and the anchor after it (null: nothing after). */
export interface BulkBatch {
  ids: string[];
  cursor: string | null;
}

/**
 * How a bulk action finds and authorizes its rows, per target kind (#1304).
 * A selection by ids walks those ids, sorted, so an id that isn't a live row
 * reaches its handler and is reported as not found; a selection by filter
 * (records only) walks the matching records created up to the job's fence.
 */
export interface BulkTargetResolver {
  /** The start's check: the same refusal the single-row route would give. */
  authorizeStart(
    caller: PermissionContext,
    target: BulkTarget,
    action: BulkActionDefinition
  ): Promise<void>;
  count(
    caller: PermissionContext,
    target: BulkTarget,
    selection: BulkSelection,
    fenceCreatedAt: number
  ): Promise<number>;
  nextBatch(
    caller: PermissionContext,
    target: BulkTarget,
    selection: BulkSelection,
    fenceCreatedAt: number,
    cursor: string | null,
    size: number
  ): Promise<BulkBatch>;
}

/** The next `size` of a sorted id list after `cursor` (the last id done). */
export function idsBatch(
  ids: readonly string[],
  cursor: string | null,
  size: number
): BulkBatch {
  const sorted = [...ids].sort();
  const rest = cursor === null ? sorted : sorted.filter((id) => id > cursor);
  const batch = rest.slice(0, size);
  return {
    ids: batch,
    cursor: rest.length > size ? batch[batch.length - 1] : null,
  };
}

const recordEntityId = (target: BulkTarget): string => {
  if (target.kind !== "entity_record") {
    throw new Error(`Expected a record target, got ${target.kind}`);
  }
  return target.connectorEntityId;
};

/** A filter selection's WHERE: the record list's, fenced to the job's start. */
async function filterWhere(
  connectorEntityId: string,
  selection: Extract<BulkSelection, { kind: "filter" }>,
  fenceCreatedAt: number
) {
  const q = {
    search: selection.search,
    filters: selection.filters,
    isValid: selection.isValid,
  };
  const where = await EntityRecordFilterService.buildWhere(
    connectorEntityId,
    q
  );
  return {
    where: and(where, lte(entityRecords.created, fenceCreatedAt))!,
    requiresWideTable: EntityRecordFilterService.requiresWideTable(q),
  };
}

/** `created:id`, the `(created, id)` keyset anchor of a record page. */
const encodeRecordCursor = (r: { created: number; id: string }) =>
  `${r.created}:${r.id}`;
const decodeRecordCursor = (c: string | null) => {
  if (c === null) return null;
  const at = c.indexOf(":");
  return { created: Number(c.slice(0, at)), id: c.slice(at + 1) };
};

/** Records: write on the entity, on a writable connector, as a record write. */
const recordTarget: BulkTargetResolver = {
  async authorizeStart(caller, target) {
    const entityId = recordEntityId(target);
    await ParentAccessService.loadOwner(
      await PermissionService.loadSet(caller),
      caller.organizationId,
      entityId,
      "write"
    );
    await assertWriteCapability(entityId);
  },

  async count(_caller, target, selection, fenceCreatedAt) {
    if (selection.kind === "ids") return selection.ids.length;
    const entityId = recordEntityId(target);
    const { where, requiresWideTable } = await filterWhere(
      entityId,
      selection,
      fenceCreatedAt
    );
    return DbService.repository.entityRecords.countHydrated(
      entityId,
      where,
      undefined,
      { requiresWideTable }
    );
  },

  async nextBatch(_caller, target, selection, fenceCreatedAt, cursor, size) {
    if (selection.kind === "ids") return idsBatch(selection.ids, cursor, size);
    const entityId = recordEntityId(target);
    const { where, requiresWideTable } = await filterWhere(
      entityId,
      selection,
      fenceCreatedAt
    );
    const rows = await DbService.repository.entityRecords.findIdPage(
      entityId,
      where,
      { after: decodeRecordCursor(cursor), limit: size, requiresWideTable }
    );
    return {
      ids: rows.map((r) => r.id),
      cursor:
        rows.length < size ? null : encodeRecordCursor(rows[rows.length - 1]),
    };
  },
};

/**
 * Members and invitations: the action's permission, as its single-row route
 * checks it. Selected by ids only; each row's own method refuses one outside
 * the caller's org (404), which its handler reports as a skip.
 */
const seatTarget: BulkTargetResolver = {
  async authorizeStart(caller, _target, action) {
    await PermissionService.check(
      caller,
      action.permission as PermissionAction
    );
  },
  async count(_caller, _target, selection) {
    return selection.kind === "ids" ? selection.ids.length : 0;
  },
  async nextBatch(_caller, _target, selection, _fence, cursor, size) {
    return selection.kind === "ids"
      ? idsBatch(selection.ids, cursor, size)
      : { ids: [], cursor: null };
  },
};

export const BULK_TARGETS: Record<BulkTargetKind, BulkTargetResolver> = {
  entity_record: recordTarget,
  member: seatTarget,
  invitation: seatTarget,
};
