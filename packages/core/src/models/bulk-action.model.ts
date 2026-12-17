import { z } from "zod";

/**
 * Bulk actions (#1304): the shapes a bulk action's job and request share. The
 * action definitions live in `registries/bulk-actions.ts`, the request
 * contract in `contracts/bulk-action.contract.ts`.
 */

/** The most rows a selection may name one by one; beyond it, select by filter. */
export const BULK_ACTION_MAX_IDS = 500;

/** What a bulk action runs over. Each kind resolves its own rows server-side. */
export const BulkTargetKindSchema = z.enum([
  "entity_record",
  "member",
  "invitation",
]);
export type BulkTargetKind = z.infer<typeof BulkTargetKindSchema>;

export const BulkTargetSchema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("entity_record"),
      connectorEntityId: z.string().min(1),
    })
    .strict(),
  z.object({ kind: z.literal("member") }).strict(),
  z.object({ kind: z.literal("invitation") }).strict(),
]);
export type BulkTarget = z.infer<typeof BulkTargetSchema>;

/**
 * The rows: named ids, or every record matching the fields the record list
 * query sends (`filters` is its base64 filter expression). Never a long
 * client-side list of loaded rows.
 */
export const BulkSelectionSchema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("ids"),
      ids: z
        .array(z.string().min(1))
        .min(1)
        .max(BULK_ACTION_MAX_IDS)
        .refine((a) => new Set(a).size === a.length, "Duplicate ids"),
    })
    .strict(),
  z
    .object({
      kind: z.literal("filter"),
      search: z.string().max(200).optional(),
      filters: z.string().optional(),
      isValid: z.boolean().optional(),
    })
    .strict(),
]);
export type BulkSelection = z.infer<typeof BulkSelectionSchema>;

/** Every registered action, named `<target>.<action>`. */
export const BulkActionIdSchema = z.enum([
  "entity_record.delete",
  "entity_record.edit",
  "member.add_role",
  "member.remove_role",
  "member.remove",
  "invitation.revoke",
  "invitation.resend",
]);
export type BulkActionId = z.infer<typeof BulkActionIdSchema>;
