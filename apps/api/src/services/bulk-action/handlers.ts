import type { BulkActionId, BulkTarget } from "@portalai/core/models";

import { ApiCode } from "../../constants/api-codes.constants.js";
import { DbService } from "../db.service.js";
import { EntityRecordCountCache } from "../entity-record-count.cache.js";
import { ApiError } from "../http.service.js";
import { ParentAccessService } from "../parent-access.service.js";
import {
  PermissionService,
  type PermissionContext,
} from "../permission.service.js";
import { RecordBatchWriteService } from "../record-batch-write.service.js";
import { SeatService, type SeatAuditContext } from "../seat.service.js";
import { assertWriteCapability } from "../../utils/resolve-capabilities.util.js";
import type { DbClient } from "../../db/repositories/base.repository.js";

export interface BulkSkip {
  id: string;
  code: string;
  message: string;
}

/** What one batch did: rows changed, rows saved invalid, rows skipped and why. */
export interface BatchApplied {
  succeeded: string[];
  invalid: string[];
  skipped: BulkSkip[];
}

export interface BulkHandlerContext {
  /** The job's actor, rebuilt for this batch. */
  caller: PermissionContext;
  jobId: string;
  auditCtx: SeatAuditContext;
  /**
   * Saves the job's checkpoint for this batch. A record handler calls it in
   * the batch's own transaction, so the batch and its counts commit together
   * and a retry never re-counts or loses a batch. A handler that doesn't call
   * it (a seat row, a batch skipped whole) leaves the save to the runner.
   */
  checkpoint?: (tx: DbClient, applied: BatchApplied) => Promise<void>;
}

export type BulkActionHandler = (
  ctx: BulkHandlerContext,
  target: BulkTarget,
  ids: string[],
  /** Already parsed against the action's input schema. */
  input: Record<string, unknown>
) => Promise<BatchApplied>;

/** A refusal a row can carry: a client error, never a server failure. */
const isRowRefusal = (e: unknown): e is ApiError =>
  e instanceof ApiError && (e.status ?? 500) >= 400 && (e.status ?? 500) < 500;

const skip = (id: string, e: { code: string; message: string }): BulkSkip => ({
  id,
  code: e.code,
  message: e.message,
});

const notFound = (ids: string[]): BulkSkip[] =>
  ids.map((id) => ({
    id,
    code: ApiCode.ENTITY_RECORD_NOT_FOUND,
    message: "Entity record not found",
  }));

/**
 * A record action over one batch (#1304), in one transaction. Write on the
 * entity is re-checked first, from the actor's permissions now: a refusal
 * skips the whole batch with that code. The job holds the entity's lock, so
 * it writes directly (no `withUnlocked`: the worker is the holder).
 */
const recordHandler =
  (
    write: (
      tx: Parameters<typeof RecordBatchWriteService.deleteMany>[0],
      args: {
        connectorEntityId: string;
        ids: string[];
        userId: string;
        input: Record<string, unknown>;
      }
    ) => Promise<{ done: string[]; invalid: string[]; missing: string[] }>
  ): BulkActionHandler =>
  async (ctx, target, ids, input) => {
    if (target.kind !== "entity_record") {
      throw new Error(`A record action got a ${target.kind} target`);
    }
    const connectorEntityId = target.connectorEntityId;
    try {
      await ParentAccessService.loadOwner(
        await PermissionService.loadSet(ctx.caller),
        ctx.caller.organizationId,
        connectorEntityId,
        "write"
      );
      await assertWriteCapability(connectorEntityId);
    } catch (e) {
      if (!isRowRefusal(e)) throw e;
      return {
        succeeded: [],
        invalid: [],
        skipped: ids.map((id) => skip(id, e)),
      };
    }
    const userId = ctx.caller.userId;
    let applied: BatchApplied;
    try {
      applied = await DbService.transaction(async (tx) => {
        const out = await write(tx, { connectorEntityId, ids, userId, input });
        const batch: BatchApplied = {
          succeeded: out.done,
          invalid: out.invalid,
          skipped: notFound(out.missing),
        };
        await ctx.checkpoint?.(tx, batch);
        return batch;
      });
    } catch (e) {
      // A row the write refuses (a stored geometry that no longer parses)
      // rolled back the whole batch. Redo it row by row, so only the refused
      // rows are skipped instead of the job failing on every retry. The
      // processor checkpoints the merged batch afterwards; a crash between
      // those row commits and that checkpoint redoes them, which an edit
      // repeats harmlessly and a delete reports as not found.
      if (!isRowRefusal(e) || ids.length === 1) {
        if (isRowRefusal(e)) {
          applied = { succeeded: [], invalid: [], skipped: [skip(ids[0], e)] };
        } else throw e;
      } else {
        applied = { succeeded: [], invalid: [], skipped: [] };
        for (const id of ids) {
          try {
            const out = await DbService.transaction((tx) =>
              write(tx, { connectorEntityId, ids: [id], userId, input })
            );
            applied.succeeded.push(...out.done);
            applied.invalid.push(...out.invalid);
            applied.skipped.push(...notFound(out.missing));
          } catch (rowError) {
            if (!isRowRefusal(rowError)) throw rowError;
            applied.skipped.push(skip(id, rowError));
          }
        }
      }
    }
    // After the commit, so a count read can't cache the old total (#1232).
    await EntityRecordCountCache.invalidate(connectorEntityId);
    return applied;
  };

/** A seat action, one row at a time through its single-row method. */
const seatHandler =
  (
    apply: (
      ctx: BulkHandlerContext,
      id: string,
      input: Record<string, unknown>
    ) => Promise<BulkSkip | null>
  ): BulkActionHandler =>
  async (ctx, _target, ids, input) => {
    const out: BatchApplied = { succeeded: [], invalid: [], skipped: [] };
    for (const id of ids) {
      try {
        const unchanged = await apply(ctx, id, input);
        if (unchanged) out.skipped.push(unchanged);
        else out.succeeded.push(id);
      } catch (e) {
        if (!isRowRefusal(e)) throw e;
        out.skipped.push(skip(id, e));
      }
    }
    return out;
  };

const memberNotFound = () =>
  new ApiError(
    404,
    ApiCode.ORGANIZATION_MEMBER_NOT_FOUND,
    "Member not found in this organization"
  );

/** A member's role slugs as the caller can see them, or a 404. */
async function visibleRoleSlugs(caller: PermissionContext, userId: string) {
  const member = await SeatService.getMember(caller.organizationId, userId);
  if (!member) throw memberNotFound();
  const [visible] = await SeatService.readableGroupsAndRoles(caller, [member]);
  return visible.roleSlugs;
}

const unchanged = (id: string, message: string): BulkSkip => ({
  id,
  code: ApiCode.BULK_ACTION_ROW_UNCHANGED,
  message,
});

/**
 * Every registered action's handler (#1304), exhaustive over the action ids.
 * Each behaves as its single-row counterpart, row by row.
 */
export const BULK_ACTION_HANDLERS: Record<BulkActionId, BulkActionHandler> = {
  "entity_record.delete": recordHandler(
    async (tx, { connectorEntityId, ids, userId }) => {
      const { deleted, missing } = await RecordBatchWriteService.deleteMany(
        tx,
        { connectorEntityId, recordIds: ids, userId }
      );
      return { done: deleted, invalid: [], missing };
    }
  ),

  "entity_record.edit": recordHandler(
    async (tx, { connectorEntityId, ids, userId, input }) => {
      const data = input.data as Record<string, unknown>;
      const { updated, invalid, missing } =
        await RecordBatchWriteService.patchMany(tx, {
          connectorEntityId,
          // Keyed by normalized key, as the record edit dialog sends its
          // `normalizedData`, so both store a value the same way.
          patches: ids.map((recordId) => ({
            recordId,
            patch: { normalizedData: data },
          })),
          userId,
        });
      return { done: updated, invalid, missing };
    }
  ),

  "member.add_role": seatHandler(async (ctx, id, input) => {
    const roleSlug = input.roleSlug as string;
    const slugs = await visibleRoleSlugs(ctx.caller, id);
    if (slugs.includes(roleSlug)) {
      return unchanged(id, `Already has the role "${roleSlug}"`);
    }
    await SeatService.setMemberRoles(
      ctx.caller,
      id,
      [...slugs, roleSlug],
      ctx.auditCtx
    );
    return null;
  }),

  "member.remove_role": seatHandler(async (ctx, id, input) => {
    const roleSlug = input.roleSlug as string;
    const slugs = await visibleRoleSlugs(ctx.caller, id);
    // A role the caller can't read is absent to them (#845), as here.
    if (!slugs.includes(roleSlug)) {
      return unchanged(id, `Doesn't have the role "${roleSlug}"`);
    }
    await SeatService.setMemberRoles(
      ctx.caller,
      id,
      slugs.filter((s) => s !== roleSlug),
      ctx.auditCtx
    );
    return null;
  }),

  "member.remove": seatHandler(async (ctx, id) => {
    // The confirmation says you're skipped: a bulk remove never removes the
    // person running it (the last owner is refused by removeMember itself).
    if (id === ctx.caller.userId) {
      return unchanged(id, "You can't remove yourself");
    }
    await SeatService.removeMember(ctx.caller, id, ctx.auditCtx);
    return null;
  }),

  "invitation.revoke": seatHandler(async (ctx, id) => {
    await SeatService.revoke(ctx.caller, id, ctx.auditCtx);
    return null;
  }),

  "invitation.resend": seatHandler(async (ctx, id, input) => {
    await SeatService.resend(
      ctx.caller,
      id,
      { sendEmail: input.sendEmail as boolean },
      ctx.auditCtx
    );
    return null;
  }),
};
