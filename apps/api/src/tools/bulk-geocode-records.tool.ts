import { z } from "zod";
import { tool } from "ai";

import { Tool } from "../types/tools.js";
import { ApiError } from "../services/http.service.js";
import {
  ApiCode,
  ApiCodeDefaultRecommendation,
} from "../constants/api-codes.constants.js";
import {
  CostAcknowledgementService,
  computeJobSignature,
} from "../services/cost-acknowledgement.service.js";
import { JobLockService } from "../services/job-lock.service.js";
import { assertStationScope } from "../utils/resolve-capabilities.util.js";
import { BulkTransformService } from "../services/bulk-transform.service.js";
import { createLogger } from "../utils/logger.util.js";
import { NormalizationService } from "../services/normalization.service.js";
import { JobEventsService } from "../services/job-events.service.js";
import { bulkPreflightEnvelope } from "./tool-error.util.js";
import { queuedOrFalse, withQueuedNote } from "./queued-job.util.js";
import { ConnectorTypePolicy } from "../services/connector-type-policy.service.js";

const logger = createLogger({ module: "bulk-geocode-records.tool" });

/** Fixed batch size for the geocode signature (the processor paces itself). */
const BULK_GEOCODE_BATCH = 500;

const InputSchema = z.object({
  connectorEntityId: z
    .string()
    .min(1)
    .describe("The entity whose address column is geocoded."),
  sourceColumnKey: z
    .string()
    .min(1)
    .describe("The address column's `normalizedKey`, from `station_context`."),
  targetColumnKey: z
    .string()
    .min(1)
    .describe(
      'The `normalizedKey` of a column whose `type` is `"geometry"` in `station_context`, to write GeoJSON Points into; never another column. If the entity has none, say so and offer to add one; add it only if the user agrees.'
    ),
  acknowledgeCost: z
    .boolean()
    .optional()
    .describe(
      "Set true ONLY after surfacing the cost to the user and receiving a reply."
    ),
});

/** DB/queue seams, injected so the ack/lock/enqueue path unit-tests without a
 *  live database or worker. */
export interface BulkGeocodeToolDeps {
  /** #802: the entity must exist and be in the station's scope. */
  assertEntityInScope?: (stationId: string, entityId: string) => Promise<void>;
  /** #1276: the entity's connector type must be offered on this install. */
  assertTypeActive?: (entityIds: string[]) => Promise<void>;
  /** The entity's columns by field-mapping `normalizedKey`, with their
   *  column definition's `type`: what the processor reads and writes by
   *  (#1232). Read from the field mappings, not a process-local cache, so a
   *  mapping added on another API instance counts at once. */
  loadColumns?: (
    entityId: string
  ) => Promise<ReadonlyArray<{ normalizedKey: string; type: string | null }>>;
  countRecords?: (entityId: string, organizationId: string) => Promise<number>;
  assertUnlocked?: (ids: string[], organizationId: string) => Promise<void>;
  createJob?: (
    userId: string,
    params: {
      organizationId: string;
      type: "bulk_geocode";
      metadata: Record<string, unknown>;
    }
  ) => Promise<{ id: string }>;
  recordRejection?: (
    portalId: string,
    signature: string,
    rejectedAt: number
  ) => Promise<void>;
  validateAck?: (
    portalId: string,
    signature: string
  ) => Promise<{ ok: true } | { ok: false; reason: "missing" | "stale" }>;
  /** #1459: whether the queued job waits behind the organization's running
   *  bulk jobs. */
  isQueued?: (jobId: string) => Promise<boolean>;
}

/** Refuse a column the entity lacks (or a non-geometry target) before any
 *  cost step, naming the real keys. Otherwise the job only found out after
 *  it was queued (#1232). */
function assertColumns(
  columns: ReadonlyArray<{ normalizedKey: string; type: string | null }>,
  sourceColumnKey: string,
  targetColumnKey: string
): void {
  const keys = columns.map((c) => c.normalizedKey);
  for (const key of [sourceColumnKey, targetColumnKey]) {
    if (!keys.includes(key)) {
      throw new ApiError(
        400,
        ApiCode.TOOL_COLUMN_INVALID,
        `This entity has no column "${key}". Its columns are: ${keys.join(", ")}. Use a column's normalizedKey from station_context.`
      );
    }
  }
  const geometry = columns
    .filter((c) => c.type === "geometry")
    .map((c) => c.normalizedKey);
  if (!geometry.includes(targetColumnKey)) {
    throw new ApiError(
      400,
      ApiCode.TOOL_COLUMN_INVALID,
      geometry.length > 0
        ? `"${targetColumnKey}" isn't a geometry column. This entity's geometry columns are: ${geometry.join(", ")}.`
        : `"${targetColumnKey}" isn't a geometry column, and this entity has none. Add a geometry field mapping first.`
    );
  }
}

function toEnvelope(err: unknown): Record<string, unknown> {
  return bulkPreflightEnvelope(err, {
    tool: "bulk_geocode_records",
    fallback: "The bulk geocode couldn't start.",
  });
}

/**
 * `bulk_geocode_records` (#315) — geocode an entire address column as an
 * async, `expensive` queue job. Server-enforced two-step cost acknowledgement
 * (the `transform_entity_records` gate); the target entity is locked while the
 * job runs (mutations 409); the processor (slice 4) writes GeoJSON Points and
 * bills on success. Returns immediately with a progress block.
 */
export class BulkGeocodeRecordsTool extends Tool<typeof InputSchema> {
  slug = "bulk_geocode_records";
  name = "Bulk Geocode Records";
  description =
    "Geocode every address in an entity column into GeoJSON Points as a background job; use it for 100 or more rows instead of geocode in a loop. " +
    "It returns a jobId and a progress widget at once, and the entity is locked from edits until the job completes. " +
    "Starting the job ends your turn: its outcome isn't known yet, and the user follows it on the progress widget. " +
    "If the result has `queued: true`, the job waits for the organization's running bulk job and starts by itself.\n\n" +
    "**Cost confirmation.** Each uncached address is charged against the plan's expensive allocation; cached ones are free. " +
    "The first call is rejected with an estimate: tell the user the cost, and retry with `acknowledgeCost: true` only after they reply. Needs write permission on the entity.";

  get schema() {
    return InputSchema;
  }

  build(
    portalId: string,
    stationId: string,
    organizationId: string,
    userId: string,
    deps: BulkGeocodeToolDeps = {}
  ) {
    const assertEntityInScope = deps.assertEntityInScope ?? assertStationScope;
    const assertTypeActive =
      deps.assertTypeActive ??
      ((ids: string[]) => ConnectorTypePolicy.assertEntitiesActive(ids));
    const loadColumns =
      deps.loadColumns ??
      (async (entityId: string) =>
        (await NormalizationService.loadMappings(entityId)).map((m) => ({
          normalizedKey: m.normalizedKey,
          type: m.columnDefinition?.type ?? null,
        })));
    const countRecords =
      deps.countRecords ??
      ((entityId: string, orgId: string) =>
        BulkTransformService.countSourceRows(entityId, orgId));
    // #769: a pre-check before counting rows; the enqueue re-checks
    // atomically and is what actually refuses a racing job.
    const assertUnlocked =
      deps.assertUnlocked ??
      ((ids: string[], orgId: string) =>
        JobLockService.assertNoneRunning(
          ids.map((id) => ({ kind: "connectorEntity" as const, id })),
          { organizationId: orgId }
        ));
    const createJob =
      deps.createJob ??
      ((uid: string, params) =>
        JobLockService.enqueueExclusive(uid, params) as Promise<{
          id: string;
        }>);
    const recordRejection =
      deps.recordRejection ??
      ((pid: string, sig: string, at: number) =>
        CostAcknowledgementService.recordRejection(pid, sig, at));
    const validateAck =
      deps.validateAck ??
      ((pid: string, sig: string) =>
        CostAcknowledgementService.validate(pid, sig));
    const isQueued =
      deps.isQueued ??
      ((jobId: string) =>
        JobEventsService.atOrgCap(organizationId, "bulk_geocode", jobId));

    return tool({
      description: this.description,
      inputSchema: this.schema,
      execute: async (input) => {
        try {
          const {
            connectorEntityId,
            sourceColumnKey,
            targetColumnKey,
            acknowledgeCost,
          } = this.validate(input);

          // #802: a deleted entity (or one outside this station) is refused
          // before anything is recorded or charged. Once an entity or
          // connector delete commits, its records belong to the
          // entity_data_delete job, and nothing else may write them —
          // transform_entity_records refuses the same way.
          await assertEntityInScope(stationId, connectorEntityId);
          // #1276: no geocoding into a connection of a type the install
          // doesn't offer.
          await assertTypeActive([connectorEntityId]);
          assertColumns(
            await loadColumns(connectorEntityId),
            sourceColumnKey,
            targetColumnKey
          );

          // Server-enforced cost gate (expensive) — record→ack→retry, mirroring
          // transform_entity_records. The agent can't bypass it prompt-side.
          const signature = computeJobSignature({
            sourceConnectorEntityId: connectorEntityId,
            targetConnectorEntityId: connectorEntityId,
            expression: { geocode: { sourceColumnKey, targetColumnKey } },
            keyField: sourceColumnKey,
            batchSize: BULK_GEOCODE_BATCH,
          });

          if (acknowledgeCost !== true) {
            await recordRejection(portalId, signature, Date.now());
            throw new ApiError(
              400,
              ApiCode.BULK_DISPATCH_COST_NOT_ACKNOWLEDGED,
              "Bulk geocoding is charged per uncached address. Surface the cost to the user, then retry with acknowledgeCost: true AFTER they reply.",
              {
                recommendation:
                  ApiCodeDefaultRecommendation[
                    ApiCode.BULK_DISPATCH_COST_NOT_ACKNOWLEDGED
                  ],
              }
            );
          }

          const ack = await validateAck(portalId, signature);
          if (!ack.ok) {
            const message =
              ack.reason === "missing"
                ? "No prior cost rejection on file for this operation. Call without acknowledgeCost first to surface the cost to the user."
                : "User has not replied since the cost rejection. Wait for their next message before retrying with acknowledgeCost: true.";
            throw new ApiError(
              400,
              ApiCode.BULK_DISPATCH_COST_ACKNOWLEDGEMENT_INVALID,
              message,
              {
                recommendation:
                  ApiCodeDefaultRecommendation[
                    ApiCode.BULK_DISPATCH_COST_ACKNOWLEDGEMENT_INVALID
                  ],
                details: { reason: ack.reason },
              }
            );
          }

          // Lock check — a competing job on the same entity refuses here.
          await assertUnlocked([connectorEntityId], organizationId);

          const expectedRecords = await countRecords(
            connectorEntityId,
            organizationId
          );

          const job = await createJob(userId, {
            organizationId,
            type: "bulk_geocode",
            metadata: {
              connectorEntityId,
              sourceColumnKey,
              targetColumnKey,
              targetConnectorEntityIds: [connectorEntityId],
              portalId,
              expectedRecords,
              acknowledgeCost,
              // Threaded through the BullMQ payload (JobData spreads metadata)
              // so the processor can scope SQL + attribute the charge.
              organizationId,
              userId,
              stationId,
            },
          });

          logger.info(
            { jobId: job.id, portalId, connectorEntityId, expectedRecords },
            "bulk_geocode_records enqueued"
          );

          const queued = await queuedOrFalse(() => isQueued(job.id), {
            jobId: job.id,
            tool: "bulk_geocode_records",
          });
          return {
            jobId: job.id,
            expectedRecords,
            queued,
            message: withQueuedNote(
              `Geocoding ${expectedRecords} addresses. Cached addresses are free; only new lookups bill.`,
              queued
            ),
            blockKind: "bulk-job-progress",
            blockContent: {
              jobId: job.id,
              expectedRecords,
              viewKind: "histogram",
            },
          };
        } catch (err) {
          return toEnvelope(err);
        }
      },
    });
  }
}
