/**
 * Instance-less layout-plan orchestration.
 *
 * Used by the "new connector" flows (FileUploadConnector,
 * GoogleSheetsConnector, MicrosoftExcelConnector) where the
 * ConnectorInstance is created only when the user confirms the review
 * step — eliminating the orphan-instance problem that falls out of
 * prior interpret-time creation.
 *
 * Three entry points, split across the request thread / worker
 * thread boundary that the async commit pipeline introduces:
 *
 *   - `interpretDraft`        — pure compute, no DB writes. Runs
 *                                in-route. Returns the plan.
 *   - `prepareDraftCommit`    — runs in-route; validates inputs,
 *                                resolves the target connector
 *                                definition or existing pending
 *                                instance, creates the
 *                                connector_instance row (when not
 *                                `isExistingInstance`) and the plan
 *                                row, and returns the job metadata.
 *   - `runCommitDraft`        — runs in the layout-plan-commit
 *                                processor. Runs the records-write
 *                                pipeline and activates the instance;
 *                                `rollbackFailedDraftCommit` cleans up
 *                                after the final failed attempt.
 *
 * `prepareRecommit` / `runRecommit` are the recommit-endpoint
 * analogs (existing instance + plan; worker only writes records).
 */

import { ConnectorTypePolicy } from "./connector-type-policy.service.js";
import type {
  LayoutPlan,
  LayoutPlanCommitDraftRequestBody,
  LayoutPlanInterpretDraftRequestBody,
  LayoutPlanInterpretDraftResponsePayload,
} from "@portalai/core/contracts";
import {
  entityLabelTargetIssues,
  LayoutPlanSchema,
  planTextLimitIssues,
} from "@portalai/core/contracts";
import type {
  LayoutPlanCommitJobResult,
  LayoutPlanCommitMetadata,
  LayoutPlanCommitWorkbookSource,
} from "@portalai/core/models";
import type { Workbook } from "@portalai/spreadsheet-parsing";

import { ApiCode } from "../constants/api-codes.constants.js";
import { DbService } from "./db.service.js";
import type { PermissionSet } from "./permission-set.js";
import {
  FileUploadSessionService,
  uploadSessionCachePrefix,
} from "./file-upload-session.service.js";
import { GoogleSheetsConnectorService } from "./google-sheets-connector.service.js";
import { LayoutPlanCommitService } from "./layout-plan-commit.service.js";
import { LayoutPlanInterpretService } from "./layout-plan-interpret.service.js";
import { MicrosoftExcelConnectorService } from "./microsoft-excel-connector.service.js";
import { ApiError } from "./http.service.js";
import { WorkbookCacheService } from "./workbook-cache.service.js";
import { SystemUtilities } from "../utils/system.util.js";
import { workbookCacheKey } from "../utils/connector-cache-keys.util.js";
import { createLogger } from "../utils/logger.util.js";
import { interpretFailure } from "../utils/interpret-error.util.js";

const logger = createLogger({ module: "layout-plan-draft" });

export interface PreparedDraftCommit {
  connectorInstanceId: string;
  planId: string;
  metadata: Extract<LayoutPlanCommitMetadata, { kind: "draft" }>;
}

export interface PreparedRecommit {
  connectorInstanceId: string;
  planId: string;
  /** #802: the stored plan, already loaded and matched to the instance, so
   *  the route's pre-checks don't read it again. */
  plan: LayoutPlan;
  metadata: Extract<LayoutPlanCommitMetadata, { kind: "recommit" }>;
}

export class LayoutPlanDraftService {
  /**
   * Run the parser module's `interpret()` without persisting anything.
   * Returns the plan so the client can drive the review step in memory.
   */
  static async interpretDraft(
    organizationId: string,
    userId: string,
    body: LayoutPlanInterpretDraftRequestBody,
    permissions: PermissionSet
  ): Promise<LayoutPlanInterpretDraftResponsePayload> {
    const workbook = await resolveWorkbookFromBody(body, organizationId);
    try {
      return await LayoutPlanInterpretService.analyze(
        workbook,
        body.regionHints ?? [],
        organizationId,
        userId,
        permissions
      );
    } catch (err) {
      throw interpretFailure(err);
    }
  }

  /**
   * Synchronous prep for the draft commit endpoint. Validates the plan
   * envelope, resolves the target connector definition / existing
   * pending instance, and creates the `connector_instances` row
   * (status="pending" for the fresh-create path) + the
   * `connector_instance_layout_plans` row before enqueueing.
   *
   * Creating the rows in-route — not in the worker — is what lets the
   * client navigate to `/connectors/:id` immediately after the 202.
   * The lock alert in the connector-instance view (driven by
   * `JobLockService`) then surfaces the pending `layout_plan_commit`
   * job as the "import in progress" confirmation. If we deferred the
   * inserts to the worker, the destination view would 404 for the
   * full duration of the job (often tens of seconds on ~400k-row
   * uploads).
   *
   * Orphan-safety still belongs to the worker: it flips status from
   * `pending` → `active` on success, or hard-deletes the instance +
   * plan on failure (only when the route created them — pre-existing
   * instances on the OAuth path are never deleted on commit
   * rollback).
   */
  static async prepareDraftCommit(
    organizationId: string,
    userId: string,
    body: LayoutPlanCommitDraftRequestBody
  ): Promise<PreparedDraftCommit> {
    const parsedPlan = LayoutPlanSchema.safeParse(body.plan);
    if (!parsedPlan.success) {
      throw new ApiError(
        400,
        ApiCode.LAYOUT_PLAN_INVALID_PAYLOAD,
        `Invalid plan envelope: ${parsedPlan.error.issues
          .map((i) => i.message)
          .join("; ")}`,
        { issues: parsedPlan.error.issues }
      );
    }
    const plan: LayoutPlan = parsedPlan.data;

    let connectorInstanceId: string;
    let isExistingInstance = false;
    let workbookSource: LayoutPlanCommitWorkbookSource;

    if (body.connectorInstanceId) {
      const existing = await DbService.repository.connectorInstances.findById(
        body.connectorInstanceId
      );
      if (!existing) {
        throw new ApiError(
          404,
          ApiCode.CONNECTOR_INSTANCE_NOT_FOUND,
          `Connector instance not found: ${body.connectorInstanceId}`
        );
      }
      // #743: another org's instance is absent, not forbidden: the same
      // 404 as an unknown id, so its existence never leaks.
      if (existing.organizationId !== organizationId) {
        throw new ApiError(
          404,
          ApiCode.CONNECTOR_INSTANCE_NOT_FOUND,
          `Connector instance not found: ${body.connectorInstanceId}`
        );
      }
      // #1276: nor is one whose type the install doesn't offer changed.
      const existingDefinition =
        await DbService.repository.connectorDefinitions.findById(
          existing.connectorDefinitionId
        );
      if (existingDefinition)
        ConnectorTypePolicy.assertActive(existingDefinition);
      connectorInstanceId = existing.id;
      isExistingInstance = true;
      workbookSource = {
        kind: "connectorInstance",
        connectorInstanceId: existing.id,
      };
    } else {
      const definition =
        await DbService.repository.connectorDefinitions.findById(
          body.connectorDefinitionId
        );
      if (!definition) {
        throw new ApiError(
          404,
          ApiCode.CONNECTOR_DEFINITION_NOT_FOUND,
          `Connector definition not found: ${body.connectorDefinitionId}`
        );
      }
      // #1276: no new connection of a type the install doesn't offer.
      ConnectorTypePolicy.assertActive(definition);
      connectorInstanceId = SystemUtilities.id.v4.generate();
      await DbService.repository.connectorInstances.create({
        id: connectorInstanceId,
        organizationId,
        connectorDefinitionId: body.connectorDefinitionId,
        name: body.name,
        status: "pending",
        enabledCapabilityFlags: { ...definition.capabilityFlags },
        config: null,
        credentials: null,
        created: Date.now(),
        createdBy: userId,
        updated: null,
        updatedBy: null,
        deleted: null,
        deletedBy: null,
      });
      // Body refinement guarantees uploadSessionId is present when
      // connectorInstanceId is not.
      workbookSource = {
        kind: "uploadSession",
        uploadSessionId: body.uploadSessionId!,
      };
    }

    const planId = SystemUtilities.id.v4.generate();
    try {
      await DbService.repository.connectorInstanceLayoutPlans.create({
        id: planId,
        connectorInstanceId,
        planVersion: plan.planVersion,
        revisionTag: null,
        plan,
        interpretationTrace: null,
        supersededBy: null,
        created: Date.now(),
        createdBy: userId,
        updated: null,
        updatedBy: null,
        deleted: null,
        deletedBy: null,
      });
    } catch (err) {
      // Plan insert failed (e.g. constraint violation) — undo the
      // freshly-created instance so we don't leave an orphan. The
      // existing-instance path is the OAuth callback's row and stays
      // untouched.
      if (!isExistingInstance) {
        await DbService.repository.connectorInstances
          .hardDelete(connectorInstanceId)
          .catch(() => undefined);
      }
      throw err;
    }

    return {
      connectorInstanceId,
      planId,
      metadata: {
        kind: "draft",
        organizationId,
        userId,
        connectorInstanceId,
        planId,
        connectorDefinitionId: body.connectorDefinitionId,
        name: body.name,
        isExistingInstance,
        plan,
        workbookSource,
        ...(body.entityLabels ? { entityLabels: body.entityLabels } : {}),
      },
    };
  }

  /**
   * Worker entry point for the draft commit flow. The route already
   * created the `connector_instances` + `connector_instance_layout_plans`
   * rows (status="pending" for the fresh-create path) so the user could
   * navigate to the instance view immediately. This method resolves the
   * workbook, runs the records-write pipeline, then flips the instance
   * to `active`. A failure throws; `rollbackFailedDraftCommit` cleans up
   * once the retries are spent.
   */
  static async runCommitDraft(
    metadata: Extract<LayoutPlanCommitMetadata, { kind: "draft" }>,
    onProgress?: (percent: number) => void
  ): Promise<LayoutPlanCommitJobResult> {
    const {
      organizationId,
      userId,
      connectorInstanceId,
      planId,
      workbookSource,
      entityLabels,
    } = metadata;

    const workbook = await LayoutPlanDraftService.resolveWorkbookBySource(
      workbookSource,
      organizationId
    );
    // #805: read before the commit. After it, `markSessionCommitted` deletes
    // an upload session in the background and the meta (and count) can go.
    const nulStrippedValues =
      await LayoutPlanDraftService.nulStrippedValuesForSource(workbookSource);

    // Errors propagate as-is so BullMQ can retry. The orphan-row
    // cleanup that used to live here moved to
    // `rollbackFailedDraftCommit` and is invoked by the processor
    // only on the FINAL retry attempt; running it per-attempt
    // hard-deleted the plan row on the first transient failure and
    // poisoned the subsequent retries (every one of them then failed
    // with `LAYOUT_PLAN_NOT_FOUND`).
    const runStartedAt = Date.now();
    const result = await LayoutPlanCommitService.commit(
      connectorInstanceId,
      planId,
      organizationId,
      userId,
      { workbook, entityLabels },
      { onProgress, syncedAt: runStartedAt }
    );

    // Watermark reap — records whose `syncedAt` predates this run
    // weren't touched by the commit pipeline (the plan's bounds /
    // skip rules / drift exclusions skipped them). On a FIRST commit
    // this is a no-op (no prior rows). On a recommit with a shrunk
    // region (the case that surfaced this bug — user dropped from
    // 70 rows to 8) it soft-deletes the 62 records the new plan no
    // longer claims. Mirrors what `connector_sync` already does
    // post-commit in the adapter layer.
    const reapDegraded = await LayoutPlanDraftService.reapStaleRecords(
      result.connectorEntityIds,
      runStartedAt,
      userId
    );

    // Commit succeeded — flip the instance to `active` so the
    // pending chip on the detail view clears. The instance was
    // created by either this commit's route call
    // (`status: "pending"`) or the OAuth callback (also `pending`);
    // either way the flip is correct.
    await DbService.repository.connectorInstances
      .update(connectorInstanceId, { status: "active", updatedBy: userId })
      .catch((err) => {
        logger.warn(
          {
            connectorInstanceId,
            err,
          },
          "Failed to flip pending → active after commit (non-fatal)"
        );
      });

    if (workbookSource.kind === "uploadSession") {
      FileUploadSessionService.markSessionCommitted(
        workbookSource.uploadSessionId
      ).catch((err) => {
        logger.warn(
          {
            uploadSessionId: workbookSource.uploadSessionId,
            err,
          },
          "Failed to mark upload session committed (non-fatal)"
        );
      });
    }

    return {
      connectorInstanceId,
      planId,
      connectorEntityIds: result.connectorEntityIds,
      recordCounts: result.recordCounts,
      ...(nulStrippedValues > 0 ? { nulStrippedValues } : {}),
      ...(reapDegraded ? { mirrorDegraded: true as const } : {}),
    };
  }

  /**
   * Clean up after a draft commit that has exhausted BullMQ's retry
   * budget. Only invoked by the processor's terminal catch — NEVER
   * per-attempt, because mid-retry cleanup hard-deletes the plan row
   * that subsequent retries will look up, deterministically converting
   * a transient first-attempt failure into a permanent
   * `LAYOUT_PLAN_NOT_FOUND` for every retry.
   *
   * Two branches by ownership:
   *
   *   - `isExistingInstance: false` — the route created the
   *     `connector_instances` row inline as part of this commit (the
   *     fresh-create file-upload path). The user never saw it as a
   *     usable connector. Hard-delete both rows, in one transaction, so
   *     no orphan survives. Each target commits in its own transaction,
   *     so when a later target failed, an earlier one's entity holds a
   *     foreign key on the instance and the delete can't run (#968).
   *     Then keep both rows and mark the instance failed, as below: the
   *     user sees the failed connector and deletes it themselves.
   *
   *   - `isExistingInstance: true` — the row pre-existed (the OAuth
   *     callback's pending google-sheets / microsoft-excel instance,
   *     or the file-upload "commit against existing pending instance"
   *     path). Keep the plan row so the user can open it in the
   *     edit-layout-plan view, fix the identity strategy / drift
   *     knobs / blocker warnings the commit halted on, and recommit.
   *     Flip the connector to `status: "error"` + `lastErrorMessage`
   *     so the detail view surfaces "something went wrong, edit your
   *     plan and try again" instead of stranding the instance in
   *     `pending` forever.
   *
   * Defensive: no cleanup write throws, so a partial cleanup doesn't
   * mask the underlying failure when the processor re-throws.
   */
  static async rollbackFailedDraftCommit(
    metadata: Extract<LayoutPlanCommitMetadata, { kind: "draft" }>,
    reason: string
  ): Promise<void> {
    const { connectorInstanceId, planId, isExistingInstance, userId } =
      metadata;
    logger.warn(
      {
        event: "commit-draft.rollback",
        connectorInstanceId,
        planId,
        isExistingInstance,
        reason,
      },
      "rolling back draft commit (final failure)"
    );
    const markFailed = () =>
      DbService.repository.connectorInstances
        .update(connectorInstanceId, {
          status: "error",
          lastErrorMessage: reason,
          updatedBy: userId,
        })
        .catch((err) => {
          logger.warn(
            {
              connectorInstanceId,
              err,
            },
            "Failed to flip pending → error after commit rollback (non-fatal)"
          );
        });
    if (isExistingInstance) {
      // Keep the plan; flip the instance to `error` so the user can
      // recover via the edit-layout-plan flow.
      await markFailed();
      return;
    }
    // Fresh-create path — hard-delete both rows together; the user never
    // saw this connector as usable.
    const deleted = await DbService.transaction(async (tx) => {
      await DbService.repository.connectorInstanceLayoutPlans.hardDelete(
        planId,
        tx
      );
      await DbService.repository.connectorInstances.hardDelete(
        connectorInstanceId,
        tx
      );
    }).then(
      () => true,
      (err: unknown) => {
        logger.warn(
          { connectorInstanceId, planId, err },
          "Could not delete the failed commit's instance; marking it failed instead"
        );
        return false;
      }
    );
    if (!deleted) await markFailed();
  }

  /**
   * Synchronous validation for the recommit endpoint. Verifies the
   * connector instance + plan row exist and belong to the caller's
   * org, then returns the metadata the route hands to
   * `JobsService.create`. No DB writes.
   */
  static async prepareRecommit(
    organizationId: string,
    userId: string,
    connectorInstanceId: string,
    planId: string,
    workbookSource: LayoutPlanCommitWorkbookSource,
    /** #1480: the request's new-entity labels, checked against the plan. */
    entityLabels?: Record<string, string>
  ): Promise<PreparedRecommit> {
    const instance =
      await DbService.repository.connectorInstances.findById(
        connectorInstanceId
      );
    if (!instance || instance.organizationId !== organizationId) {
      throw new ApiError(
        404,
        ApiCode.CONNECTOR_INSTANCE_NOT_FOUND,
        "Connector instance not found"
      );
    }
    const planRow =
      await DbService.repository.connectorInstanceLayoutPlans.findById(planId);
    if (!planRow || planRow.connectorInstanceId !== connectorInstanceId) {
      throw new ApiError(
        404,
        ApiCode.LAYOUT_PLAN_NOT_FOUND,
        "Layout plan not found for this connector instance"
      );
    }
    // #743: the route authorizes only the instance in the URL, so the body's
    // workbook source must be that instance's own: the instance itself (a
    // cloud connector), or an upload session previously committed into it
    // (file-upload; any of them, not just the latest, since a later commit
    // may have failed). The connector type rules out a pairing the worker
    // could never resolve. Anything else, including another member's session
    // or instance, gets one answer and nothing is enqueued.
    if (
      !(await isOwnRecommitSource(instance, organizationId, workbookSource))
    ) {
      throw new ApiError(
        400,
        ApiCode.LAYOUT_PLAN_INVALID_PAYLOAD,
        "The workbook source doesn't belong to this connector instance"
      );
    }
    // #801: interpret stores region hints as given, so a stored plan is held
    // to the same text limits as a commit draft before anything is enqueued.
    // After the source check, so a foreign source gets the same answer as
    // before.
    const limitIssues = planTextLimitIssues(planRow.plan as LayoutPlan);
    if (limitIssues.length > 0) {
      throw new ApiError(
        400,
        ApiCode.LAYOUT_PLAN_INVALID_PAYLOAD,
        `Invalid plan: ${limitIssues.map((i) => i.message).join("; ")}`,
        { issues: limitIssues }
      );
    }
    // #1480: as on the draft commit, a label must name a key the plan
    // targets; here that's the stored plan, which the request doesn't carry.
    const labelIssues = entityLabels
      ? entityLabelTargetIssues(entityLabels, planRow.plan as LayoutPlan)
      : [];
    if (labelIssues.length > 0) {
      throw new ApiError(
        400,
        ApiCode.LAYOUT_PLAN_INVALID_PAYLOAD,
        `Invalid commit request body: ${labelIssues.map((i) => i.message).join("; ")}`,
        { issues: labelIssues }
      );
    }
    return {
      connectorInstanceId,
      planId,
      plan: planRow.plan as LayoutPlan,
      metadata: {
        kind: "recommit",
        organizationId,
        userId,
        connectorInstanceId,
        planId,
        workbookSource,
        ...(entityLabels ? { entityLabels } : {}),
      },
    };
  }

  /**
   * Worker entry point for the recommit flow. Resolves the workbook
   * from cache, hands off to the existing commit service. The plan
   * row already exists; failures don't roll back any state — the
   * caller is expected to retry against the same plan.
   */
  static async runRecommit(
    metadata: Extract<LayoutPlanCommitMetadata, { kind: "recommit" }>,
    onProgress?: (percent: number) => void
  ): Promise<LayoutPlanCommitJobResult> {
    const {
      organizationId,
      userId,
      connectorInstanceId,
      planId,
      workbookSource,
      entityLabels,
    } = metadata;

    const workbook = await LayoutPlanDraftService.resolveWorkbookBySource(
      workbookSource,
      organizationId
    );
    // #805: read before the commit. After it, `markSessionCommitted` deletes
    // an upload session in the background and the meta (and count) can go.
    const nulStrippedValues =
      await LayoutPlanDraftService.nulStrippedValuesForSource(workbookSource);

    const runStartedAt = Date.now();
    const result = await LayoutPlanCommitService.commit(
      connectorInstanceId,
      planId,
      organizationId,
      userId,
      { workbook, entityLabels },
      { onProgress, syncedAt: runStartedAt }
    );

    // Same watermark reap as `runCommitDraft` — sheds records that
    // the new plan no longer claims (typically because the user
    // shrunk a region's bounds or tightened a skip rule).
    const reapDegraded = await LayoutPlanDraftService.reapStaleRecords(
      result.connectorEntityIds,
      runStartedAt,
      userId
    );

    return {
      connectorInstanceId,
      planId,
      connectorEntityIds: result.connectorEntityIds,
      recordCounts: result.recordCounts,
      ...(nulStrippedValues > 0 ? { nulStrippedValues } : {}),
      ...(reapDegraded ? { mirrorDegraded: true as const } : {}),
    };
  }

  /**
   * Reap records whose `syncedAt` predates the commit run's
   * watermark — they weren't touched by this run, so the new plan
   * no longer claims them. Soft-deletes the `entity_records` rows
   * and deletes the matching `er__<id>` wide-table rows, a chunk at a
   * time, so analytic SELECTs stop seeing them. Mirrors the post-commit
   * reap loop in the Google Sheets and Microsoft Excel sync adapters.
   *
   * Best-effort (#441/#456): true when any entity's reap stopped partway
   * (#1470). The commit result carries it as `mirrorDegraded`, and the
   * next commit's or sync's reap removes the rest.
   */
  private static async reapStaleRecords(
    connectorEntityIds: string[],
    watermark: number,
    userId: string
  ): Promise<boolean> {
    let degraded = false;
    for (const connectorEntityId of connectorEntityIds) {
      const reap = await DbService.repository.entityRecords.reapBeforeWatermark(
        connectorEntityId,
        watermark,
        userId
      );
      if (reap.degraded) degraded = true;
    }
    return degraded;
  }

  /**
   * #805: how many strings the source's cached session had its U+0000
   * stripped from on ingest (0 when none, or when the session is gone). Read
   * after `resolveWorkbookBySource`, which may have re-streamed an upload
   * session from S3 under the same prefix, and before the commit (see the
   * callers).
   *
   * Best-effort: the count is report-only, so a failed read logs and answers
   * 0 rather than failing a commit (whose final-attempt failure rolls back).
   */
  static async nulStrippedValuesForSource(
    source: LayoutPlanCommitWorkbookSource
  ): Promise<number> {
    try {
      const prefix =
        source.kind === "uploadSession"
          ? uploadSessionCachePrefix(source.uploadSessionId)
          : workbookCacheKey(
              await loadConnectorSlug(source.connectorInstanceId),
              source.connectorInstanceId
            );
      const meta = await WorkbookCacheService.getSessionMeta(prefix);
      return meta?.nulStrippedValues ?? 0;
    } catch (err) {
      logger.warn(
        { source, err },
        "Couldn't read the NUL-stripped count for a commit (non-fatal)"
      );
      return 0;
    }
  }

  /**
   * Resolve the workbook for either commit kind from its
   * `LayoutPlanCommitWorkbookSource` reference. Public so the
   * processor (and any future caller working from job metadata) can
   * avoid threading the original request body around.
   */
  static async resolveWorkbookBySource(
    source: LayoutPlanCommitWorkbookSource,
    organizationId: string
  ): Promise<Workbook> {
    if (source.kind === "uploadSession") {
      return FileUploadSessionService.resolveWorkbook(
        source.uploadSessionId,
        organizationId
      );
    }
    const slug = await loadConnectorSlug(source.connectorInstanceId);
    switch (slug) {
      case "google-sheets":
        return GoogleSheetsConnectorService.resolveWorkbook(
          source.connectorInstanceId,
          organizationId
        );
      case "microsoft-excel":
        return MicrosoftExcelConnectorService.resolveWorkbook(
          source.connectorInstanceId,
          organizationId
        );
      default:
        throw new ApiError(
          400,
          ApiCode.LAYOUT_PLAN_INVALID_PAYLOAD,
          `Connector slug "${slug}" does not support layout-plan workflows`
        );
    }
  }
}

/**
 * Legacy body-shaped resolver used by `interpretDraft` (still
 * synchronous, still in-route). Forwards to
 * `resolveWorkbookBySource` after converting the body's flat fields
 * to a discriminated source ref.
 */
async function resolveWorkbookFromBody(
  body: LayoutPlanInterpretDraftRequestBody,
  organizationId: string
): Promise<Workbook> {
  if (body.uploadSessionId) {
    return LayoutPlanDraftService.resolveWorkbookBySource(
      { kind: "uploadSession", uploadSessionId: body.uploadSessionId },
      organizationId
    );
  }
  if (body.connectorInstanceId) {
    return LayoutPlanDraftService.resolveWorkbookBySource(
      {
        kind: "connectorInstance",
        connectorInstanceId: body.connectorInstanceId,
      },
      organizationId
    );
  }
  throw new ApiError(
    400,
    ApiCode.LAYOUT_PLAN_INVALID_PAYLOAD,
    "Body must include either uploadSessionId or connectorInstanceId"
  );
}

/**
 * Resolve the connector definition's slug for a connector instance.
 * Two roundtrips (instance → definition) is fine on this code path —
 * called once per interpret/commit request, not in a tight loop.
 */
/** #743: is `source` this instance's own workbook source? */
async function isOwnRecommitSource(
  instance: { id: string; connectorDefinitionId: string },
  organizationId: string,
  source: LayoutPlanCommitWorkbookSource
): Promise<boolean> {
  const slug = (
    await DbService.repository.connectorDefinitions.findById(
      instance.connectorDefinitionId
    )
  )?.slug;
  if (source.kind === "connectorInstance") {
    // A file-upload instance has no workbook of its own to re-read.
    return slug !== "file-upload" && source.connectorInstanceId === instance.id;
  }
  // A cloud connector re-reads itself, never an upload session.
  if (slug === "google-sheets" || slug === "microsoft-excel") return false;
  return DbService.repository.jobs.hasUploadSessionForConnectorInstance(
    instance.id,
    source.uploadSessionId,
    organizationId
  );
}

async function loadConnectorSlug(connectorInstanceId: string): Promise<string> {
  const instance =
    await DbService.repository.connectorInstances.findById(connectorInstanceId);
  if (!instance) {
    throw new ApiError(
      404,
      ApiCode.CONNECTOR_INSTANCE_NOT_FOUND,
      `Connector instance ${connectorInstanceId} not found`
    );
  }
  const definition = await DbService.repository.connectorDefinitions.findById(
    instance.connectorDefinitionId
  );
  if (!definition) {
    throw new ApiError(
      500,
      ApiCode.CONNECTOR_INSTANCE_NOT_FOUND,
      `Connector definition ${instance.connectorDefinitionId} not found for instance ${connectorInstanceId}`
    );
  }
  return definition.slug;
}
