import { eq, and, ne, inArray, isNull } from "drizzle-orm";

import { ShareResourceTypeSchema } from "@portalai/core/contracts";

import { ApplicationService } from "./application.service.js";
import { DbService } from "./db.service.js";
import { wideTableReconcilerService } from "./wide-table-reconciler.service.js";
import {
  apiEndpointConfigs,
  entityGroupMembers,
  entityTagAssignments,
  entityRecords,
  fieldMappings,
  connectorEntities,
  connectorInstanceLayoutPlans,
  connectorInstances,
  curatedViewFieldMappings,
  curatedViews,
  entityGroups,
  entityTags,
  columnDefinitions,
  units,
  jobs,
  organizationUsers,
  portalResults,
  pinViewerSources,
  portalMessages,
  portals,
  stationToolpacks,
  stationInstances,
  stationViews,
  stations,
  wideTableColumns,
  permissionGrants,
} from "../db/schema/index.js";
import { createLogger } from "../utils/logger.util.js";

const logger = createLogger({ module: "reset" });

/**
 * Service for resetting an organization's workspace data in local dev.
 *
 * Hard-deletes all org-scoped records **except**:
 * - The organization itself
 * - The owner user
 * - The owner's organization_users join record
 *
 * Also drops each connector entity's dynamic `er__<id>` wide table — the
 * reconciler recreates them on demand, and leaving them behind orphans
 * tables full of stale rows once their `connector_entities` row is gone.
 *
 * The org it hands back is equivalent to a freshly-provisioned one: after
 * the cascade it re-runs `ApplicationService.provisionOrganizationWorkspace`,
 * so the system column definitions, Sandbox instance, provisioned stations and
 * their toolpacks are all back exactly as org creation would have made them.
 */
export class ResetService {
  /**
   * Hard-delete all data for an organization except the org, its owner, and the owner's membership.
   * Deletions are performed in FK-safe order within a single transaction.
   */
  static async resetOrganization(organizationId: string): Promise<void> {
    const org =
      await DbService.repository.organizations.findById(organizationId);
    if (!org) {
      throw new Error(`Organization not found: ${organizationId}`);
    }

    logger.info(
      { organizationId, orgName: org.name },
      "Resetting organization workspace"
    );

    await DbService.transaction(async (tx) => {
      // Delete in child → parent order to respect FK constraints.
      //
      // This order is mirrored — deliberately, not shared — by
      // `OrganizationDeleteService.cascade`, which extends it to full
      // coverage plus the tombstones. Keep the two in step: anything
      // added here that a delete must also cover belongs there too.

      // Wide tables first: `wide_table_columns` FKs field_mappings,
      // connector_entities AND column_definitions, so its rows must go
      // before all three. `dropTable` drops the physical `er__<id>`
      // table (created by the reconciler, not by a migration — leaving
      // it behind orphans it once its entity row goes) and clears the
      // entity's catalog rows; the org-wide sweep after catches rows
      // belonging to already-soft-deleted entities.
      const liveEntityRows = await tx
        .select({ id: connectorEntities.id })
        .from(connectorEntities)
        .where(
          and(
            eq(connectorEntities.organizationId, organizationId),
            isNull(connectorEntities.deleted)
          )
        );
      for (const { id } of liveEntityRows) {
        await wideTableReconcilerService.dropTable(id, tx);
      }
      logger.info(`Dropped ${liveEntityRows.length} er__ wide tables`);

      const deletedWideTableColumns = await tx
        .delete(wideTableColumns)
        .where(eq(wideTableColumns.organizationId, organizationId))
        .returning({ id: wideTableColumns.id });
      logger.info(
        `Deleted ${deletedWideTableColumns.length} wide table columns`
      );

      // #1070: a tag assignment can point at a view, station, pin, connector
      // or entity, all hard-deleted below, so the assignments go first.
      const deletedEntityTagAssignments = await tx
        .delete(entityTagAssignments)
        .where(eq(entityTagAssignments.organizationId, organizationId))
        .returning({ id: entityTagAssignments.id });
      logger.info(
        `Deleted ${deletedEntityTagAssignments.length} tag assignments`
      );
      // #1072: the same for favorites.
      const deletedFavorites =
        await DbService.repository.favorites.hardDeleteByOrganization(
          organizationId,
          tx
        );
      logger.info(`Deleted ${deletedFavorites} favorites`);
      // #1248: viewers' source choices point at pins and views, both
      // hard-deleted below.
      const deletedViewerSources = await tx
        .delete(pinViewerSources)
        .where(eq(pinViewerSources.organizationId, organizationId))
        .returning({ id: pinViewerSources.id });
      logger.info(`Deleted ${deletedViewerSources.length} pin viewer sources`);

      // #1389: a pin may point at a curated view or an entity, both
      // hard-deleted below, so pins go before them.
      const deletedPortalResults = await tx
        .delete(portalResults)
        .where(eq(portalResults.organizationId, organizationId))
        .returning({ id: portalResults.id });
      logger.info(`Deleted ${deletedPortalResults.length} portal results`);

      // #802: curated views hold FKs to field mappings, stations and
      // entities, all hard-deleted below — clear the view tables first,
      // children before the view. #1171: drop the grants of every shareable
      // type here (views, stations, pins, all hard-deleted by this reset), so
      // none outlives its object; this sweep once took only the views'.
      const deletedViewLinks = await tx
        .delete(curatedViewFieldMappings)
        .where(eq(curatedViewFieldMappings.organizationId, organizationId))
        .returning({ id: curatedViewFieldMappings.id });
      const deletedStationViews = await tx
        .delete(stationViews)
        .where(eq(stationViews.organizationId, organizationId))
        .returning({ id: stationViews.id });
      const deletedViewGrants = await tx
        .delete(permissionGrants)
        .where(
          and(
            eq(permissionGrants.organizationId, organizationId),
            inArray(
              permissionGrants.resourceType,
              ShareResourceTypeSchema.options
            )
          )
        )
        .returning({ id: permissionGrants.id });
      const deletedCuratedViews = await tx
        .delete(curatedViews)
        .where(eq(curatedViews.organizationId, organizationId))
        .returning({ id: curatedViews.id });
      logger.info(
        `Deleted ${deletedCuratedViews.length} curated views (${deletedViewLinks.length} projection links, ${deletedStationViews.length} station attachments, ${deletedViewGrants.length} grants)`
      );

      const deletedEntityGroupMembers = await tx
        .delete(entityGroupMembers)
        .where(eq(entityGroupMembers.organizationId, organizationId))
        .returning({ id: entityGroupMembers.id });
      logger.info(
        `Deleted ${deletedEntityGroupMembers.length} entity group members`
      );

      const deletedEntityRecords = await tx
        .delete(entityRecords)
        .where(eq(entityRecords.organizationId, organizationId))
        .returning({ id: entityRecords.id });
      logger.info(`Deleted ${deletedEntityRecords.length} entity records`);

      const deletedFieldMappings = await tx
        .delete(fieldMappings)
        .where(eq(fieldMappings.organizationId, organizationId))
        .returning({ id: fieldMappings.id });
      logger.info(`Deleted ${deletedFieldMappings.length} field mappings`);

      const deletedPortalMessages = await tx
        .delete(portalMessages)
        .where(eq(portalMessages.organizationId, organizationId))
        .returning({ id: portalMessages.id });
      logger.info(`Deleted ${deletedPortalMessages.length} portal messages`);

      const deletedPortals = await tx
        .delete(portals)
        .where(eq(portals.organizationId, organizationId))
        .returning({ id: portals.id });
      logger.info(`Deleted ${deletedPortals.length} portals`);

      // station_toolpacks and station_instances are join tables without organizationId —
      // delete by matching stationId against org-scoped stations
      const orgStationIds = tx
        .select({ id: stations.id })
        .from(stations)
        .where(eq(stations.organizationId, organizationId));

      const deletedStationToolpacks = await tx
        .delete(stationToolpacks)
        .where(inArray(stationToolpacks.stationId, orgStationIds))
        .returning({ id: stationToolpacks.id });
      logger.info(
        `Deleted ${deletedStationToolpacks.length} station toolpacks`
      );

      const deletedStationInstances = await tx
        .delete(stationInstances)
        .where(inArray(stationInstances.stationId, orgStationIds))
        .returning({ id: stationInstances.id });
      logger.info(
        `Deleted ${deletedStationInstances.length} station instances`
      );

      const deletedStations = await tx
        .delete(stations)
        .where(eq(stations.organizationId, organizationId))
        .returning({ id: stations.id });
      logger.info(`Deleted ${deletedStations.length} stations`);

      // Indirectly scoped: layout plans hang off the org's instances and
      // carry no organizationId of their own.
      const orgInstanceIds = tx
        .select({ id: connectorInstances.id })
        .from(connectorInstances)
        .where(eq(connectorInstances.organizationId, organizationId));

      const deletedLayoutPlans = await tx
        .delete(connectorInstanceLayoutPlans)
        .where(
          inArray(
            connectorInstanceLayoutPlans.connectorInstanceId,
            orgInstanceIds
          )
        )
        .returning({ id: connectorInstanceLayoutPlans.id });
      logger.info(
        `Deleted ${deletedLayoutPlans.length} connector instance layout plans`
      );

      const deletedApiEndpointConfigs = await tx
        .delete(apiEndpointConfigs)
        .where(eq(apiEndpointConfigs.organizationId, organizationId))
        .returning({ id: apiEndpointConfigs.id });
      logger.info(
        `Deleted ${deletedApiEndpointConfigs.length} API endpoint configs`
      );

      const deletedConnectorEntities = await tx
        .delete(connectorEntities)
        .where(eq(connectorEntities.organizationId, organizationId))
        .returning({ id: connectorEntities.id });
      logger.info(
        `Deleted ${deletedConnectorEntities.length} connector entities`
      );

      const deletedConnectorInstances = await tx
        .delete(connectorInstances)
        .where(eq(connectorInstances.organizationId, organizationId))
        .returning({ id: connectorInstances.id });
      logger.info(
        `Deleted ${deletedConnectorInstances.length} connector instances`
      );

      const deletedEntityGroups = await tx
        .delete(entityGroups)
        .where(eq(entityGroups.organizationId, organizationId))
        .returning({ id: entityGroups.id });
      logger.info(`Deleted ${deletedEntityGroups.length} entity groups`);

      const deletedEntityTags = await tx
        .delete(entityTags)
        .where(eq(entityTags.organizationId, organizationId))
        .returning({ id: entityTags.id });
      logger.info(`Deleted ${deletedEntityTags.length} entity tags`);

      const deletedColumnDefinitions = await tx
        .delete(columnDefinitions)
        .where(eq(columnDefinitions.organizationId, organizationId))
        .returning({ id: columnDefinitions.id });
      logger.info(
        `Deleted ${deletedColumnDefinitions.length} column definitions`
      );

      // #1349: the organization's units go with the columns that used them
      // (after them, for the FK); the built-in units need no rows.
      const deletedUnits = await tx
        .delete(units)
        .where(eq(units.organizationId, organizationId))
        .returning({ id: units.id });
      logger.info(`Deleted ${deletedUnits.length} units`);

      // Re-provision the scaffolding every organization is created with —
      // system column definitions, the Sandbox instance, the provisioned
      // stations and their toolpacks (#848). The cascade
      // above deletes all of it, and an org handed back without it is one
      // the app can never otherwise produce: no station to open, no
      // sandbox to explore, no system columns to map against.
      //
      // Re-run rather than spared from the deletes: the work is idempotent
      // (column definitions upsert by key; the station/instance rows were
      // just deleted), so this also repairs orgs an earlier reset left in
      // that state. Sharing the provisioning path rather than copying it
      // is what keeps the two definitions of "a new org" from drifting.
      await ApplicationService.provisionOrganizationWorkspace(
        organizationId,
        tx
      );
      logger.info({ organizationId }, "Re-provisioned organization workspace");

      const deletedJobs = await tx
        .delete(jobs)
        .where(eq(jobs.organizationId, organizationId))
        .returning({ id: jobs.id });
      logger.info(`Deleted ${deletedJobs.length} jobs`);

      // Delete non-owner organization_users (keep the owner's membership)
      const deletedOrgUsers = await tx
        .delete(organizationUsers)
        .where(
          and(
            eq(organizationUsers.organizationId, organizationId),
            ne(organizationUsers.userId, org.ownerUserId)
          )
        )
        .returning({ id: organizationUsers.id });
      logger.info(
        `Deleted ${deletedOrgUsers.length} non-owner organization users`
      );
    });

    logger.info(
      { organizationId, orgName: org.name },
      "Organization workspace reset complete"
    );
  }

  /**
   * Reset the first organization found in the database.
   * Convenience method for local dev when there's typically one org.
   */
  static async resetFirst(): Promise<void> {
    const orgs = await DbService.repository.organizations.findMany(undefined, {
      limit: 1,
    });
    if (orgs.length === 0) {
      throw new Error("No organizations found in the database");
    }
    await ResetService.resetOrganization(orgs[0].id);
  }
}
