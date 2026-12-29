import { z } from "zod";

import { nameField } from "./text-limits.contract.js";

import { withCapabilities } from "./capabilities.contract.js";
import { ConnectorDefinitionSchema } from "../models/connector-definition.model.js";
import { ConnectorInstanceSchema } from "../models/connector-instance.model.js";
import {
  PaginatedResponsePayloadSchema,
  PaginationRequestQuerySchema,
} from "./pagination.contract.js";
import { TagListQueryFields, TaggedRowFields } from "./tag-list.contract.js";
import {
  FavoriteListQueryFields,
  FavoriteRowFields,
} from "./favorite.contract.js";

/**
 * Connector-defined public projection of a credential blob.
 *
 * Adapters opt into surfacing fields by implementing
 * `ConnectorAdapter.toPublicAccountInfo`. The `identity` field is the
 * one-line summary the connector card chip renders (typically an email
 * or workspace name); `metadata` is a free-form bag of additional public
 * fields the detail view renders generically. Primitive-only values in
 * `metadata` so the UI can humanize keys + stringify values without
 * recursion.
 */
export const PublicAccountInfoSchema = z.object({
  identity: z.string().nullable(),
  metadata: z.record(
    z.string(),
    z.union([z.string(), z.number(), z.boolean()])
  ),
});

export type PublicAccountInfo = z.infer<typeof PublicAccountInfoSchema>;

export const EMPTY_ACCOUNT_INFO: PublicAccountInfo = {
  identity: null,
  metadata: {},
};

/**
 * API-facing schema for connector instances. The repository decrypts
 * `credentials` on read; the API layer redacts it before responding and
 * surfaces only the connector-defined `accountInfo` projection.
 */
export const ConnectorInstanceApiSchema = ConnectorInstanceSchema.omit({
  credentials: true,
}).extend({
  accountInfo: PublicAccountInfoSchema,
  /**
   * Whether this instance can run a manual sync. `true` if it has a
   * committed plan and the connector supports sync; `false` if it has no
   * plan or the connector type doesn't support sync. Plans whose regions
   * use `rowPosition` identity remain `true` (the advisory surfaces via
   * `identityWarnings` instead). `undefined` on list endpoints to avoid
   * n+1 plan lookups — the UI's sync affordance reads from the detail
   * view only.
   */
  syncEligible: z.boolean().optional(),
  /**
   * Non-blocking advisories surfaced by the connector adapter's
   * `assertSyncEligibility`. Currently populated by the gsheets adapter
   * for regions whose plans use `rowPosition` identity — those sync
   * correctly but produce reap-and-recreate deltas on structural sheet
   * changes, so the UI renders an advisory tooltip on the Sync button.
   * Empty array when no advisories apply; `undefined` on list endpoints
   * (skipped to avoid n+1 plan lookups).
   */
  identityWarnings: z.array(z.object({ regionId: z.string() })).optional(),
  /** #1070: the instance's readable tags, on a list with `include=tags`. */
  ...TaggedRowFields,
  ...FavoriteRowFields,
});

export type ConnectorInstanceApi = z.infer<typeof ConnectorInstanceApiSchema>;

export const ConnectorInstanceListRequestQuerySchema =
  PaginationRequestQuerySchema.extend({
    sortBy: z.enum(["name", "status", "created"]).optional().default("created"),
    connectorDefinitionId: z.string().optional(),
    status: z.string().optional(),
    include: z.string().optional(),
    capability: z.string().optional(),
    ...TagListQueryFields,
    ...FavoriteListQueryFields,
  });

export type ConnectorInstanceListRequestQuery = z.infer<
  typeof ConnectorInstanceListRequestQuerySchema
>;

/** API schema for connector instances with their associated definition attached. */
export const ConnectorInstanceWithDefinitionApiSchema =
  ConnectorInstanceApiSchema.extend({
    connectorDefinition: ConnectorDefinitionSchema.nullable(),
  });

export type ConnectorInstanceWithDefinitionApi = z.infer<
  typeof ConnectorInstanceWithDefinitionApiSchema
>;

export const ConnectorInstanceListResponsePayloadSchema =
  PaginatedResponsePayloadSchema.extend({
    /** #688: each row with the caller's capabilities. */
    connectorInstances: z.array(withCapabilities(ConnectorInstanceApiSchema)),
  });

export type ConnectorInstanceListResponsePayload = z.infer<
  typeof ConnectorInstanceListResponsePayloadSchema
>;

export const ConnectorInstanceListWithDefinitionResponsePayloadSchema =
  PaginatedResponsePayloadSchema.extend({
    connectorInstances: z.array(
      withCapabilities(ConnectorInstanceWithDefinitionApiSchema)
    ),
  });

export type ConnectorInstanceListWithDefinitionResponsePayload = z.infer<
  typeof ConnectorInstanceListWithDefinitionResponsePayloadSchema
>;

export const ConnectorInstanceGetResponseSchema = z.object({
  connectorInstance: withCapabilities(ConnectorInstanceWithDefinitionApiSchema),
});

export type ConnectorInstanceGetResponsePayload = z.infer<
  typeof ConnectorInstanceGetResponseSchema
>;

// #745: an unknown key is a 400 naming it, not silently dropped.
export const ConnectorInstanceCreateRequestBodySchema = z
  .object({
    connectorDefinitionId: z.string(),
    organizationId: z.string(),
    name: nameField(),
    status: z.enum(["active", "inactive", "error", "pending"]),
    /**
     * Per-instance capability overrides. When omitted, the server copies
     * `definition.capabilityFlags` so the instance inherits whatever the
     * connector type supports. Callers only send this field when they
     * want to opt out of one or more capabilities at creation time
     * (e.g. read-only against a write-capable connector).
     */
    enabledCapabilityFlags: z
      .object({
        sync: z.boolean().optional(),
        read: z.boolean().optional(),
        write: z.boolean().optional(),
        push: z.boolean().optional(),
      })
      .optional(),
    config: z.record(z.string(), z.unknown()).nullable().optional(),
    credentials: z.record(z.string(), z.unknown()).nullable().optional(),
  })
  .strict();

export type ConnectorInstanceCreateRequestBody = z.infer<
  typeof ConnectorInstanceCreateRequestBodySchema
>;

export const ConnectorInstanceCreateResponseSchema = z.object({
  connectorInstance: ConnectorInstanceApiSchema,
});

export type ConnectorInstanceCreateResponsePayload = z.infer<
  typeof ConnectorInstanceCreateResponseSchema
>;

// #745: an unknown key is a 400 naming it, not silently dropped.
export const ConnectorInstancePatchRequestBodySchema = z
  .object({
    name: nameField(),
    enabledCapabilityFlags: z
      .object({
        sync: z.boolean().optional(),
        read: z.boolean().optional(),
        write: z.boolean().optional(),
        push: z.boolean().optional(),
      })
      .nullable()
      .optional(),
  })
  .strict();

export type ConnectorInstancePatchRequestBody = z.infer<
  typeof ConnectorInstancePatchRequestBodySchema
>;

// #775: a sync takes no body. Strict, so a key a caller believes does
// something (`force`) is a 400 naming it rather than silently ignored.
export const ConnectorInstanceSyncRequestBodySchema = z.object({}).strict();

export type ConnectorInstanceSyncRequestBody = z.infer<
  typeof ConnectorInstanceSyncRequestBodySchema
>;

/** `DELETE /api/connector-instances/:id` (#802). */
export const ConnectorInstanceDeleteResponsePayloadSchema = z.object({
  id: z.string(),
  /** The `entity_data_delete` job removing the instance's records and wide
   *  tables in the background; null when it had no entities. */
  recordsJobId: z.string().nullable(),
});

export type ConnectorInstanceDeleteResponsePayload = z.infer<
  typeof ConnectorInstanceDeleteResponsePayloadSchema
>;

export const ConnectorInstanceImpactResponseSchema = z.object({
  connectorEntities: z.number(),
  entityRecords: z.number(),
  fieldMappings: z.number(),
  entityTagAssignments: z.number(),
  entityGroupMembers: z.number(),
  stations: z.number(),
  /** #802: live curated views over the instance's entities — all of them,
   *  readable or not; the delete removes every one. */
  curatedViews: z.number(),
});

export type ConnectorInstanceImpact = z.infer<
  typeof ConnectorInstanceImpactResponseSchema
>;

/**
 * Trimmed summary of a running job locking a connector instance.
 * Returned by `GET /api/connector-instances/:id/running-jobs` (and
 * also surfaced under `details.runningJobs` on the
 * 409 ENTITY_LOCKED_BY_JOB envelope). Drives the lock chip + disabled
 * mutation buttons on the connector-instance view.
 *
 * `type` / `status` strings mirror `JobType` / `JobStatus` in
 * `@portalai/core/models/job.model.ts` but are kept loose here so
 * the contract stays usable without pulling the full job-model
 * machinery into every consumer.
 *
 * `lockScopes` (#769) are the `lockScopeKey`s the job holds ("entity:<id>" /
 * "instance:<id>"), so a caller can say whether it holds this entity or the
 * whole connector.
 *
 * `waitingReason` (#1459) says why a `pending` job hasn't started:
 * `"org_limit"` while its organization runs its limit of jobs of its kind,
 * null otherwise.
 */
export const RunningJobSummarySchema = z.object({
  id: z.string().min(1),
  type: z.string().min(1),
  status: z.string().min(1),
  startedAt: z.number().nullable(),
  created: z.number(),
  lockScopes: z.array(z.string()),
  waitingReason: z.string().nullable(),
});
export type RunningJobSummary = z.infer<typeof RunningJobSummarySchema>;

/**
 * Response from `GET /api/connector-instances/:id/running-jobs`.
 * `runningJobs` is empty when the instance is free to mutate; the
 * frontend treats any non-empty array as "locked".
 */
export const ConnectorInstanceRunningJobsResponseSchema = z.object({
  runningJobs: z.array(RunningJobSummarySchema),
});
export type ConnectorInstanceRunningJobsResponse = z.infer<
  typeof ConnectorInstanceRunningJobsResponseSchema
>;
