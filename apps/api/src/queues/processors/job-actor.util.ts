import { UnrecoverableError } from "bullmq";

import type { OrgRole } from "@portalai/core/models";

import { DbService } from "../../services/db.service.js";
import type { PermissionContext } from "../../services/permission.service.js";

/**
 * #641: the principal a job acts as, for audit columns and cost attribution.
 * The tool forwards the caller's `userId` in the job's metadata; a job
 * enqueued before it did falls back to the job row's `createdBy`, which is
 * that same caller. Never the phantom literal SYSTEM: in prod that is neither a
 * user nor the system principal, and locally it would satisfy
 * `created_by_system`. A job whose row is gone has nothing to act for, and no
 * retry can change that.
 */
export async function resolveJobActor(
  jobId: string,
  metadataUserId: string | undefined
): Promise<string> {
  if (metadataUserId) return metadataUserId;
  const row = await DbService.repository.jobs.findById(jobId);
  if (!row) {
    throw new UnrecoverableError(
      `Job ${jobId} has no userId in its metadata and its row is gone, so it has no actor`
    );
  }
  return row.createdBy;
}

/**
 * #1304: the full permission context of the user a job acts as, read fresh,
 * as an agent session builds it (`tools.service.ts`): their effective roles
 * now, so a job that outlives a revoked grant stops being allowed what it
 * revoked. A user with no roles left in the org gets an empty set, which every
 * check refuses.
 */
export async function resolveJobPermissionContext(
  userId: string,
  organizationId: string
): Promise<PermissionContext> {
  const roles = (await DbService.repository.userRole.findEffectiveRoleNames(
    userId,
    organizationId
  )) as OrgRole[];
  return { userId, organizationId, roles };
}
