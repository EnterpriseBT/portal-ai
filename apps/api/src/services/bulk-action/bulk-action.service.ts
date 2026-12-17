import type {
  BulkActionStartRequest,
  BulkActionStartResponse,
} from "@portalai/core/contracts";
import type { BulkActionMetadata } from "@portalai/core/models";
import { BULK_ACTIONS, parseBulkActionInput } from "@portalai/core/registries";

import { ApiCode } from "../../constants/api-codes.constants.js";
import { invalidPayload } from "../../utils/zod-issue.util.js";
import { JobLockService } from "../job-lock.service.js";
import { JobsService } from "../jobs.service.js";
import type { PermissionContext } from "../permission.service.js";
import { NormalizationService } from "../normalization.service.js";
import { RecordWriteService } from "../record-write.service.js";
import { BULK_TARGETS } from "./targets.js";

/**
 * Starts a bulk action (#1304): parses its input, authorizes the start as
 * the single-row action would, counts the selection (fenced to now) and
 * enqueues the `bulk_action` job. A record action locks its entity, so it
 * starts through `enqueueExclusive` and is refused with the usual 409 while
 * another job holds the entity; a seat action locks nothing.
 */
export class BulkActionService {
  static async start(
    caller: PermissionContext,
    body: BulkActionStartRequest,
    opts: { portalId: string | null }
  ): Promise<BulkActionStartResponse> {
    const action = BULK_ACTIONS[body.actionId];
    const input = parseBulkActionInput(body.actionId, body.input);
    if (!input.success) {
      throw invalidPayload(
        ApiCode.BULK_ACTION_INVALID_PAYLOAD,
        "Invalid bulk action input",
        input.error
      );
    }
    const resolver = BULK_TARGETS[body.target.kind];
    await resolver.authorizeStart(caller, body.target, action);
    // An edit's own values are normalized as a record edit would normalize
    // them, so a geometry that can't be parsed is refused here (400), not
    // by every batch of a queued job.
    if (
      body.actionId === "entity_record.edit" &&
      body.target.kind === "entity_record"
    ) {
      const mappings = await NormalizationService.loadMappings(
        body.target.connectorEntityId
      );
      RecordWriteService.normalize(mappings, [
        {
          sourceId: "bulk-edit",
          input: RecordWriteService.mergePatch(
            mappings,
            {},
            {
              normalizedData: (input.data as { data: Record<string, unknown> })
                .data,
            }
          ),
        },
      ]);
    }

    const fenceCreatedAt = Date.now();
    // Counting decodes a filter too, so a malformed one is refused here.
    const expectedRows = await resolver.count(
      caller,
      body.target,
      body.selection,
      fenceCreatedAt
    );

    const metadata: BulkActionMetadata = {
      actionId: body.actionId,
      target: body.target,
      selection: body.selection,
      input: input.data,
      organizationId: caller.organizationId,
      userId: caller.userId,
      portalId: opts.portalId,
      expectedRows,
      fenceCreatedAt,
    };
    const params = {
      type: "bulk_action" as const,
      organizationId: caller.organizationId,
      metadata: metadata as unknown as Record<string, unknown>,
    };
    const job =
      body.target.kind === "entity_record"
        ? await JobLockService.enqueueExclusive(caller.userId, params, {
            onSameJob: "refuse",
          })
        : await JobsService.create(caller.userId, params);
    return { jobId: job.id, expectedRows };
  }
}
