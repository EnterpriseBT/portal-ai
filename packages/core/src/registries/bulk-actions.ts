import { z } from "zod";

import type {
  BulkActionId,
  BulkTargetKind,
} from "../models/bulk-action.model.js";

/**
 * The bulk-action registry (#1304). Each action is a table's existing row
 * action made bulk: it authorizes and behaves exactly as its single-row
 * counterpart, row by row. Adding one is an entry here, its handler in the
 * API's exhaustive map, and the action id in a table's list; the selection,
 * bar, route and job runner don't change.
 *
 * Icons are the web's (core's registry stays free of UI imports, since the
 * API reads it).
 */
export interface BulkActionDefinition {
  id: BulkActionId;
  target: BulkTargetKind;
  /** The action bar's label. */
  label: string;
  destructive: boolean;
  /**
   * `count`: confirm, stating how many rows. `typed-for-filter`: as `count`,
   * but a selection by filter ("all N matching") asks for the entity's name.
   */
  confirm: "none" | "count" | "typed-for-filter";
  /** Strict. The bar's form produces it; the API parses it again. */
  inputSchema: z.ZodType;
  /** The permission it needs, which a refusal names (#711). */
  permission:
    | "entity.write"
    | "member.role.assign"
    | "member.remove"
    | "member.invite";
}

const empty = z.object({}).strict();
const role = z.object({ roleSlug: z.string().min(1).max(120) }).strict();

export const BULK_ACTIONS: { [A in BulkActionId]: BulkActionDefinition } = {
  "entity_record.delete": {
    id: "entity_record.delete",
    target: "entity_record",
    label: "Delete",
    destructive: true,
    confirm: "typed-for-filter",
    inputSchema: empty,
    permission: "entity.write",
  },
  "entity_record.edit": {
    id: "entity_record.edit",
    target: "entity_record",
    label: "Edit",
    destructive: false,
    confirm: "none",
    // Normalized keys to values, as the record edit dialog sends its
    // `normalizedData`: applied to each record as that edit applies them.
    inputSchema: z
      .object({
        data: z
          .record(z.string().min(1), z.unknown())
          .refine((d) => Object.keys(d).length > 0, "Set at least one field"),
      })
      .strict(),
    permission: "entity.write",
  },
  "member.add_role": {
    id: "member.add_role",
    target: "member",
    label: "Add role",
    destructive: false,
    confirm: "none",
    inputSchema: role,
    permission: "member.role.assign",
  },
  "member.remove_role": {
    id: "member.remove_role",
    target: "member",
    label: "Remove role",
    destructive: false,
    confirm: "none",
    inputSchema: role,
    permission: "member.role.assign",
  },
  "member.remove": {
    id: "member.remove",
    target: "member",
    label: "Remove",
    destructive: true,
    confirm: "count",
    inputSchema: empty,
    permission: "member.remove",
  },
  "invitation.revoke": {
    id: "invitation.revoke",
    target: "invitation",
    label: "Revoke",
    destructive: true,
    confirm: "count",
    inputSchema: empty,
    permission: "member.invite",
  },
  "invitation.resend": {
    id: "invitation.resend",
    target: "invitation",
    label: "Resend",
    destructive: false,
    confirm: "none",
    inputSchema: z.object({ sendEmail: z.boolean() }).strict(),
    permission: "member.invite",
  },
};

/** Parse an action's input against its definition. */
export const parseBulkActionInput = (id: BulkActionId, input: unknown) =>
  BULK_ACTIONS[id].inputSchema.safeParse(input);
