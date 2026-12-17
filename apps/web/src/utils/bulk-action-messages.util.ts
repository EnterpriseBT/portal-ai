import type { BulkActionId, BulkActionResult } from "@portalai/core/models";

const plural = (n: number, one: string, many = `${one}s`) =>
  `${n.toLocaleString()} ${n === 1 ? one : many}`;

const NOUN: Record<BulkActionId, string> = {
  "entity_record.delete": "record",
  "entity_record.edit": "record",
  "member.add_role": "member",
  "member.remove_role": "member",
  "member.remove": "member",
  "invitation.revoke": "invitation",
  "invitation.resend": "invitation",
};

const STARTED: Record<BulkActionId, string> = {
  "entity_record.delete": "Deleting",
  "entity_record.edit": "Updating",
  "member.add_role": "Adding the role to",
  "member.remove_role": "Removing the role from",
  "member.remove": "Removing",
  "invitation.revoke": "Revoking",
  "invitation.resend": "Resending",
};

const DONE: Record<BulkActionId, string> = {
  "entity_record.delete": "Deleted",
  "entity_record.edit": "Updated",
  "member.add_role": "Added the role to",
  "member.remove_role": "Removed the role from",
  "member.remove": "Removed",
  "invitation.revoke": "Revoked",
  "invitation.resend": "Resent",
};

/**
 * The record delete confirmation's note on cancelling: a cancel stops the job
 * between batches, so a batch already under way still commits.
 */
export const BULK_DELETE_CANCEL_NOTE =
  "If you cancel the job, it stops between batches, so some records may still be deleted.";

/** #1304: the toast as a bulk action starts: "Deleting 12,408 records…". */
export function bulkActionStartedMessage(
  actionId: BulkActionId,
  rows: number
): string {
  return `${STARTED[actionId]} ${plural(rows, NOUN[actionId])}…`;
}

/**
 * #1304: the toast when it ends: "Deleted 12,400 records, skipped 8". Saved
 * invalid edits are named, since a single edit saves them the same way.
 */
export function bulkActionResultMessage(
  actionId: BulkActionId,
  result: Partial<BulkActionResult> | null
): { message: string; severity: "success" | "warning" } {
  const succeeded = result?.recordsSucceeded ?? 0;
  const skipped = result?.recordsSkipped ?? 0;
  const invalid = result?.recordsInvalid ?? 0;
  const parts = [`${DONE[actionId]} ${plural(succeeded, NOUN[actionId])}`];
  if (invalid > 0) parts.push(`${invalid.toLocaleString()} saved invalid`);
  if (skipped > 0) parts.push(`skipped ${skipped.toLocaleString()}`);
  return {
    message: parts.join(", "),
    severity: skipped > 0 || invalid > 0 ? "warning" : "success",
  };
}
