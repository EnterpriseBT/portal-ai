import { z } from "zod";
import { tool } from "ai";

import {
  BULK_ACTION_MAX_IDS,
  BulkActionIdSchema,
  type BulkTargetKind,
} from "@portalai/core/models";
import {
  BulkActionStartRequestSchema,
  FilterExpressionSchema,
  type BulkActionStartRequest,
  type BulkActionStartResponse,
} from "@portalai/core/contracts";

import { Tool } from "../types/tools.js";
import { BulkActionService } from "../services/bulk-action/bulk-action.service.js";
import type { PermissionContext } from "../services/permission.service.js";
import { assertStationScope } from "../utils/resolve-capabilities.util.js";
import { createLogger } from "../utils/logger.util.js";
import { ApiCode } from "../constants/api-codes.constants.js";
import { invalidPayload } from "../utils/zod-issue.util.js";
import { JobEventsService } from "../services/job-events.service.js";
import { bulkPreflightEnvelope } from "./tool-error.util.js";
import { queuedOrFalse, withQueuedNote } from "./queued-job.util.js";

const logger = createLogger({ module: "bulk-action-start.tool" });

const TargetSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("entity_record"),
    connectorEntityId: z
      .string()
      .min(1)
      .describe("The entity whose records the action changes"),
  }),
  z.object({ kind: z.literal("member") }),
  z.object({ kind: z.literal("invitation") }),
]);

const SelectionSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("ids"),
    ids: z
      .array(z.string().min(1))
      .min(1)
      .max(BULK_ACTION_MAX_IDS)
      .describe(
        "Record ids, member user ids (from member_list) or invitation ids (from invitation_list)"
      ),
  }),
  z.object({
    kind: z.literal("filter"),
    filter: FilterExpressionSchema.optional().describe(
      "Records only: the records matching this filter, by normalizedKey; omit for every record"
    ),
    search: z.string().max(200).optional(),
    isValid: z.boolean().optional(),
  }),
]);

const InputSchema = z.object({
  actionId: BulkActionIdSchema.describe(
    "entity_record.delete | entity_record.edit (input.data: normalizedKey → value) | member.add_role / member.remove_role (input.roleSlug) | member.remove | invitation.revoke | invitation.resend (input.sendEmail)"
  ),
  target: TargetSchema,
  selection: SelectionSchema,
  input: z
    .record(z.string(), z.unknown())
    .optional()
    .describe("The action's input; {} or omitted when it takes none"),
});
type Input = z.infer<typeof InputSchema>;

/** Which pack brings each target's actions: records with Entity
 *  Management, members and invitations with Members. */
export const BULK_TARGET_PACK: Record<BulkTargetKind, string> = {
  entity_record: "entity_management",
  member: "member_management",
  invitation: "member_management",
};
const PACK_NAMES: Record<string, string> = {
  entity_management: "Entity Management",
  member_management: "Members",
};

export interface BulkActionStartToolDeps {
  /** The entity must exist and be in the station's scope. */
  assertEntityInScope?: (stationId: string, entityId: string) => Promise<void>;
  start?: (
    caller: PermissionContext,
    body: BulkActionStartRequest,
    opts: { portalId: string | null }
  ) => Promise<BulkActionStartResponse>;
  /** #1459: whether the started job waits behind the organization's running
   *  bulk jobs. The tool's alone: the route's response doesn't carry it. */
  isQueued?: (jobId: string) => Promise<boolean>;
}

/** The route's body: a filter object travels as the list query's base64
 *  `filters`, so the service reads one selection shape. */
export function toStartRequest(input: Input): BulkActionStartRequest {
  const { selection } = input;
  return {
    actionId: input.actionId,
    target: input.target,
    selection:
      selection.kind === "ids"
        ? { kind: "ids", ids: selection.ids }
        : {
            kind: "filter",
            ...(selection.filter
              ? {
                  filters: Buffer.from(
                    JSON.stringify(selection.filter),
                    "utf-8"
                  ).toString("base64"),
                }
              : {}),
            ...(selection.search !== undefined
              ? { search: selection.search }
              : {}),
            ...(selection.isValid !== undefined
              ? { isValid: selection.isValid }
              : {}),
          },
    input: input.input ?? {},
  };
}

/**
 * `bulk_action_start` (#1304): the agent's way to start a bulk action, the
 * same `BulkActionService.start` that `POST /api/bulk-actions` runs, so it
 * starts the same job under the same refusals (the action's permission, the
 * connector's write setting, a running job on the entity). Authorized by the
 * service, like the member tools; free (it bills nothing). Returns at once
 * with a progress block.
 */
export class BulkActionStartTool extends Tool<typeof InputSchema> {
  slug = "bulk_action_start";
  name = "Start Bulk Action";
  description =
    "Starts a background job applying one action to many rows: delete or edit records (by ids, up to 500, or every record matching a filter), add or remove a role for members, remove members, or revoke or resend invitations. " +
    "Use it for more than 100 records, a filtered set, or several members or invitations; entity_record_update/delete stay for a few named records. " +
    "Confirm with the user first, stating the action and the count. It returns a jobId and a progress widget at once; rows it may not change are skipped and counted, not failed. Starting the job ends your turn: its outcome isn't known yet, and the user follows it on the progress widget. If the result has `queued: true`, the job waits for the organization's running bulk job and starts by itself. Needs the action's own permission (write on the entity; member.role.assign, member.remove or member.invite).";

  get schema() {
    return InputSchema;
  }

  build(
    portalId: string | null,
    stationId: string,
    caller: PermissionContext,
    /** The station's enabled packs: an action whose pack isn't on is
     *  refused, so one pack never brings the other's actions. */
    enabledPacks: ReadonlySet<string>,
    deps: BulkActionStartToolDeps = {}
  ) {
    const assertEntityInScope = deps.assertEntityInScope ?? assertStationScope;
    const start =
      deps.start ??
      ((
        c: PermissionContext,
        b: BulkActionStartRequest,
        o: { portalId: string | null }
      ) => BulkActionService.start(c, b, o));
    const isQueued =
      deps.isQueued ??
      ((jobId: string) =>
        JobEventsService.atOrgCap(caller.organizationId, "bulk_action", jobId));

    return tool({
      description: this.description,
      inputSchema: this.schema,
      execute: async (raw) => {
        try {
          const input = this.validate(raw);
          const pack = BULK_TARGET_PACK[input.target.kind];
          if (!enabledPacks.has(pack)) {
            return {
              success: false,
              code: ApiCode.STATION_TOOLPACK_NOT_ENTITLED,
              message: `This station doesn't have the ${PACK_NAMES[pack]} toolpack, which ${input.target.kind === "entity_record" ? "record" : "member and invitation"} actions need.`,
            };
          }
          if (input.target.kind === "entity_record") {
            await assertEntityInScope(
              stationId,
              input.target.connectorEntityId
            );
          }
          // The route's own contract: the action fits the target, and only
          // records select by filter.
          const body = BulkActionStartRequestSchema.safeParse(
            toStartRequest(input)
          );
          if (!body.success) {
            throw invalidPayload(
              ApiCode.BULK_ACTION_INVALID_PAYLOAD,
              "Invalid bulk action",
              body.error
            );
          }
          const started = await start(caller, body.data, { portalId });
          logger.info(
            {
              jobId: started.jobId,
              portalId,
              actionId: input.actionId,
              expectedRows: started.expectedRows,
            },
            "bulk_action_start enqueued"
          );
          const queued = await queuedOrFalse(() => isQueued(started.jobId), {
            jobId: started.jobId,
            tool: "bulk_action_start",
          });
          return {
            jobId: started.jobId,
            expectedRows: started.expectedRows,
            queued,
            message: queued
              ? withQueuedNote(`It runs on ${started.expectedRows} rows.`, true)
              : `Started on ${started.expectedRows} rows.`,
            blockKind: "bulk-job-progress",
            blockContent: {
              jobId: started.jobId,
              expectedRecords: started.expectedRows,
            },
          };
        } catch (err) {
          return bulkPreflightEnvelope(err, {
            tool: "bulk_action_start",
            fallback: "The bulk action couldn't start.",
          });
        }
      },
    });
  }
}
