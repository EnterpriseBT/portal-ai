/**
 * Full organization deletion (#197) — the tombstone hybrid:
 *
 * - All org *content* is hard-deleted (every org-scoped table plus the
 *   dynamic `er__*` wide tables and the S3 upload objects).
 * - The `organizations` row and all `organization_users` rows are
 *   soft-deleted (the tombstone — who belonged, who deleted, when).
 * - `usage` and `tool_usage_ledger` rows are retained untouched: they are
 *   the billing record of truth (aggregate + per-call itemization, #179),
 *   and their FK to `organizations.id` is satisfied by the tombstoned org
 *   row. Do not "fix" the tombstone into a hard delete.
 *
 * The caller (route) owns authorization (current-org guard, owner check)
 * and the confirmation-name gate; this service owns the job sweep and the
 * cascade itself.
 */

import { and, eq, inArray, isNull } from "drizzle-orm";

import { DbService } from "./db.service.js";
import { JobLockService } from "./job-lock.service.js";
import { JobsService } from "./jobs.service.js";
import { S3Service } from "./s3.service.js";
import { StripeService } from "./stripe.service.js";
import { BLOCKING_SUBSCRIPTION_STATUSES } from "./billing.service.js";
import { wideTableReconcilerService } from "./wide-table-reconciler.service.js";
import { ApiError } from "./http.service.js";
import { OrgClientCache } from "./ai-providers/org-client-cache.js";
import { ApiCode } from "../constants/api-codes.constants.js";
import {
  apiEndpointConfigs,
  columnDefinitions,
  units,
  connectorEntities,
  connectorInstanceLayoutPlans,
  connectorInstances,
  curatedViewFieldMappings,
  curatedViews,
  entityGroupMembers,
  entityGroups,
  entityRecords,
  entityTagAssignments,
  favorites,
  entityTags,
  fieldMappings,
  fileUploads,
  jobs,
  organizationAiCredentials,
  organizationAiModels,
  periodSetPeriods,
  periodSetReferences,
  periodSets,
  organizationToolpacks,
  organizationUsers,
  organizations,
  portalMessages,
  portalResults,
  pinViewerSources,
  portals,
  stationInstances,
  stationToolpacks,
  stationViews,
  stations,
  wideTableColumns,
  permissionGrants,
} from "../db/schema/index.js";
import { createLogger } from "../utils/logger.util.js";

const logger = createLogger({ module: "organization-delete" });

export class OrganizationDeleteService {
  /**
   * Delete an organization per the #197 contract. Throws
   * `ApiError(409, ENTITY_LOCKED_BY_JOB)` when an `active` job holds the
   * org (queued jobs are auto-cancelled first). The DB cascade runs in a
   * single transaction; S3 cleanup is post-commit best-effort.
   */
  static async deleteOrganization(
    organizationId: string,
    actorUserId: string
  ): Promise<void> {
    logger.info({ organizationId, actorUserId }, "Deleting organization");

    // Read the Stripe linkage before the cascade tombstones the row (#176
    // Q4) — the post-commit cancel below needs the subscription id.
    const org =
      await DbService.repository.organizations.findById(organizationId);

    await OrganizationDeleteService.sweepJobs(organizationId);
    const s3Keys = await OrganizationDeleteService.cascade(
      organizationId,
      actorUserId
    );
    await OrganizationDeleteService.cleanupS3(organizationId, s3Keys);
    await OrganizationDeleteService.cancelStripeSubscription(
      organizationId,
      org?.stripeCustomerId ?? null,
      org?.stripeSubscriptionId ?? null
    );

    logger.info({ organizationId, actorUserId }, "Organization deleted");
  }

  /**
   * Cancel every cancellable non-terminal job, then re-check: anything
   * `active` (a worker mid-run, which has no abort path) blocks the delete
   * with 409. Cancel-then-recheck closes the pending→active window — a
   * cancelled job is dequeued and can't start; one that raced to `active`
   * surfaces in the recheck before the transaction opens.
   */
  private static async sweepJobs(organizationId: string): Promise<void> {
    const running =
      await JobLockService.findRunningForOrganization(organizationId);
    for (const job of running) {
      if (job.status === "active") continue;
      try {
        await JobsService.cancel(job.id);
      } catch (error) {
        // Lost the race to a terminal transition — already what we want.
        if (
          error instanceof ApiError &&
          error.code === ApiCode.JOB_ALREADY_TERMINAL
        ) {
          continue;
        }
        throw error;
      }
    }

    const recheck =
      await JobLockService.findRunningForOrganization(organizationId);
    const active = recheck.filter((job) => job.status === "active");
    if (active.length > 0) {
      throw new ApiError(
        409,
        ApiCode.ENTITY_LOCKED_BY_JOB,
        "Organization is locked by an in-flight job",
        { runningJobs: active }
      );
    }
  }

  /**
   * The cascade transaction — `ResetService.resetOrganization`'s child →
   * parent order extended to full coverage, ending in the tombstone
   * soft-deletes. Returns the S3 keys collected for post-commit cleanup.
   *
   * The shared prefix is mirrored, not extracted (#295): a dev/QA data
   * reset should not depend on the customer-facing delete path and its
   * billing tombstones, S3 cleanup and Stripe cancellation. Keep the two
   * in step — a table added to either side's order is likely due here.
   */
  private static async cascade(
    organizationId: string,
    actorUserId: string
  ): Promise<string[]> {
    return DbService.transaction(async (tx) => {
      // Collect before deleting: live entity ids drive the er__* drops
      // (wide-table lifecycle is tightly coupled to its entity — a wide
      // table never outlives its entity row, so the live set is the
      // complete drop list); every upload row's key drives S3 cleanup.
      const entityRows = await tx
        .select({ id: connectorEntities.id })
        .from(connectorEntities)
        .where(
          and(
            eq(connectorEntities.organizationId, organizationId),
            isNull(connectorEntities.deleted)
          )
        );
      const uploadRows = await tx
        .select({ s3Key: fileUploads.s3Key })
        .from(fileUploads)
        .where(eq(fileUploads.organizationId, organizationId));

      // Wide tables first: the catalog rows FK field_mappings /
      // column_definitions, so they must go before those parents.
      for (const { id } of entityRows) {
        await wideTableReconcilerService.dropTable(id, tx);
      }
      await tx
        .delete(wideTableColumns)
        .where(eq(wideTableColumns.organizationId, organizationId));

      // #1070: a tag assignment can point at a view, station, pin, connector
      // or entity, all hard-deleted below, so the assignments go first.
      await tx
        .delete(entityTagAssignments)
        .where(eq(entityTagAssignments.organizationId, organizationId));
      // #1072: the same for favorites.
      await tx
        .delete(favorites)
        .where(eq(favorites.organizationId, organizationId));
      // #1248: a viewer's source choice points at a pin and a view, both
      // hard-deleted below.
      await tx
        .delete(pinViewerSources)
        .where(eq(pinViewerSources.organizationId, organizationId));
      // #1389: a pin may point at a curated view or an entity, both
      // hard-deleted below, so pins go before them.
      await tx
        .delete(portalResults)
        .where(eq(portalResults.organizationId, organizationId));

      // #802: curated views hold FKs to field mappings (projection links),
      // stations (attachments) and entities (the view itself), all
      // hard-deleted below — so the view tables go first, children before
      // the view. Their grants go with the org-wide grant sweep at the end.
      await tx
        .delete(curatedViewFieldMappings)
        .where(eq(curatedViewFieldMappings.organizationId, organizationId));
      await tx
        .delete(stationViews)
        .where(eq(stationViews.organizationId, organizationId));
      await tx
        .delete(curatedViews)
        .where(eq(curatedViews.organizationId, organizationId));

      await tx
        .delete(entityGroupMembers)
        .where(eq(entityGroupMembers.organizationId, organizationId));
      await tx
        .delete(entityRecords)
        .where(eq(entityRecords.organizationId, organizationId));
      await tx
        .delete(fieldMappings)
        .where(eq(fieldMappings.organizationId, organizationId));
      await tx
        .delete(portalMessages)
        .where(eq(portalMessages.organizationId, organizationId));
      await tx
        .delete(portals)
        .where(eq(portals.organizationId, organizationId));

      // Join tables without organizationId — scope via org stations.
      const orgStationIds = tx
        .select({ id: stations.id })
        .from(stations)
        .where(eq(stations.organizationId, organizationId));
      await tx
        .delete(stationToolpacks)
        .where(inArray(stationToolpacks.stationId, orgStationIds));
      await tx
        .delete(stationInstances)
        .where(inArray(stationInstances.stationId, orgStationIds));

      await tx
        .delete(stations)
        .where(eq(stations.organizationId, organizationId));

      // Indirectly-scoped: layout plans hang off the org's instances.
      const orgInstanceIds = tx
        .select({ id: connectorInstances.id })
        .from(connectorInstances)
        .where(eq(connectorInstances.organizationId, organizationId));
      await tx
        .delete(connectorInstanceLayoutPlans)
        .where(
          inArray(
            connectorInstanceLayoutPlans.connectorInstanceId,
            orgInstanceIds
          )
        );
      await tx
        .delete(apiEndpointConfigs)
        .where(eq(apiEndpointConfigs.organizationId, organizationId));

      await tx
        .delete(connectorEntities)
        .where(eq(connectorEntities.organizationId, organizationId));
      await tx
        .delete(connectorInstances)
        .where(eq(connectorInstances.organizationId, organizationId));
      await tx
        .delete(entityGroups)
        .where(eq(entityGroups.organizationId, organizationId));
      await tx
        .delete(entityTags)
        .where(eq(entityTags.organizationId, organizationId));
      await tx
        .delete(columnDefinitions)
        .where(eq(columnDefinitions.organizationId, organizationId));
      // #1349: after the column definitions that name them (FK order).
      await tx.delete(units).where(eq(units.organizationId, organizationId));

      // #1350: references first (their RESTRICT FK guards the sets), then
      // the derived periods (which would cascade anyway) and the sets.
      await tx
        .delete(periodSetReferences)
        .where(eq(periodSetReferences.organizationId, organizationId));
      await tx
        .delete(periodSetPeriods)
        .where(eq(periodSetPeriods.organizationId, organizationId));
      await tx
        .delete(periodSets)
        .where(eq(periodSets.organizationId, organizationId));
      await tx
        .delete(organizationToolpacks)
        .where(eq(organizationToolpacks.organizationId, organizationId));
      await tx
        .delete(organizationAiModels)
        .where(eq(organizationAiModels.organizationId, organizationId));
      // #1181: after the selections that reference them (FK order). Their
      // cached clients go too; dropping one early is harmless if the
      // transaction rolls back (it is rebuilt on next use).
      const purgedCredentials = await tx
        .delete(organizationAiCredentials)
        .where(eq(organizationAiCredentials.organizationId, organizationId))
        .returning({ id: organizationAiCredentials.id });
      for (const { id } of purgedCredentials) OrgClientCache.evict(id);
      await tx
        .delete(fileUploads)
        .where(eq(fileUploads.organizationId, organizationId));

      // Operational bookkeeping, not billing truth — hard-deleted.
      await tx.delete(jobs).where(eq(jobs.organizationId, organizationId));

      // #621: the org's stations/pins are hard-deleted above, so their object
      // grants go with them (grants die with their object's hard-delete). Role
      // policies/statements validly persist against the tombstoned org row.
      await tx
        .delete(permissionGrants)
        .where(eq(permissionGrants.organizationId, organizationId));

      // Tombstones: memberships (owner included) + the org row itself.
      // `usage` rows are deliberately untouched — the tombstoned org row
      // keeps their FK valid.
      const deletedStamp = { deleted: Date.now(), deletedBy: actorUserId };
      await tx
        .update(organizationUsers)
        .set(deletedStamp)
        .where(
          and(
            eq(organizationUsers.organizationId, organizationId),
            isNull(organizationUsers.deleted)
          )
        );
      await tx
        .update(organizations)
        .set(deletedStamp)
        .where(eq(organizations.id, organizationId));

      logger.info(
        {
          organizationId,
          wideTablesDropped: entityRows.length,
          s3KeysCollected: uploadRows.length,
        },
        "Organization cascade committed"
      );

      return uploadRows.map((row) => row.s3Key);
    });
  }

  /**
   * Post-commit, best-effort (#176 Q4): cancel the org's live Stripe
   * subscriptions (every one on the customer since #939) immediately so a
   * deleted org stops billing. Like the S3
   * cleanup, a Stripe outage never blocks deletion — failure logs a warn
   * with the ids for manual reconciliation. The tombstoned row keeps both
   * Stripe ids.
   */
  private static async cancelStripeSubscription(
    organizationId: string,
    stripeCustomerId: string | null,
    stripeSubscriptionId: string | null
  ): Promise<void> {
    // #939: a customer can carry more than the tracked subscription (a
    // duplicate from a late webhook), and every one of them would keep
    // billing a deleted org. Cancel all that can still bill; if Stripe can't
    // list them, fall back to the tracked one.
    let ids = stripeSubscriptionId ? [stripeSubscriptionId] : [];
    if (stripeCustomerId) {
      try {
        ids = (await StripeService.listSubscriptions(stripeCustomerId))
          .filter((sub) => BLOCKING_SUBSCRIPTION_STATUSES.has(sub.status))
          .map((sub) => sub.id);
      } catch (error) {
        logger.warn(
          {
            organizationId,
            stripeCustomerId,
            error,
          },
          "Failed to list Stripe subscriptions during organization delete — cancelling the tracked one only"
        );
      }
    }

    for (const id of ids) {
      try {
        await StripeService.cancelSubscription(id);
        logger.info(
          { organizationId, stripeSubscriptionId: id },
          "Cancelled Stripe subscription during organization delete"
        );
      } catch (error) {
        logger.warn(
          {
            organizationId,
            stripeSubscriptionId: id,
            error,
          },
          "Failed to cancel Stripe subscription during organization delete — reconcile manually"
        );
      }
    }
  }

  /**
   * Post-commit, best-effort: the rows referencing these objects are gone,
   * so a failed delete leaves an unreachable orphan — logged for a manual
   * sweep, never surfaced to the caller.
   */
  private static async cleanupS3(
    organizationId: string,
    s3Keys: string[]
  ): Promise<void> {
    for (const s3Key of s3Keys) {
      try {
        await S3Service.deleteObject(s3Key);
      } catch (error) {
        logger.warn(
          {
            organizationId,
            s3Key,
            error,
          },
          "Failed to delete S3 object during organization delete"
        );
      }
    }
  }
}
