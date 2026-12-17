import { z } from "zod";

import {
  BulkActionIdSchema,
  BulkSelectionSchema,
  BulkTargetSchema,
} from "../models/bulk-action.model.js";
import { BULK_ACTIONS } from "../registries/bulk-actions.js";

/**
 * `POST /api/bulk-actions` (#1304): start a registered bulk action over a
 * selection. The route parses `input` against the action's own schema.
 */
export const BulkActionStartRequestSchema = z
  .object({
    actionId: BulkActionIdSchema,
    target: BulkTargetSchema,
    selection: BulkSelectionSchema,
    input: z.unknown(),
  })
  .strict()
  .refine((b) => BULK_ACTIONS[b.actionId].target === b.target.kind, {
    path: ["actionId"],
    message: "This action doesn't apply to that target",
  })
  .refine(
    (b) => b.selection.kind === "ids" || b.target.kind === "entity_record",
    { path: ["selection"], message: "Only records can be selected by filter" }
  );
export type BulkActionStartRequest = z.infer<
  typeof BulkActionStartRequestSchema
>;

export const BulkActionStartResponseSchema = z.object({
  jobId: z.string(),
  /** Rows the selection held when the job was enqueued. */
  expectedRows: z.number().int().nonnegative(),
});
export type BulkActionStartResponse = z.infer<
  typeof BulkActionStartResponseSchema
>;
