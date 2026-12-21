export { baseColumns } from "./base.columns.js";
export { users } from "./users.table.js";
export { organizations } from "./organizations.table.js";
export { organizationUsers } from "./organization-users.table.js";
export { connectorDefinitions } from "./connector-definitions.table.js";
export { connectorInstances } from "./connector-instances.table.js";
export {
  columnDefinitions,
  columnDataTypeEnum,
} from "./column-definitions.table.js";
export { connectorEntities } from "./connector-entities.table.js";
export { fieldMappings } from "./field-mappings.table.js";
export { entityRecords } from "./entity-records.table.js";
export { jobs, jobStatusEnum, jobTypeEnum } from "./jobs.table.js";
export { entityTags } from "./entity-tags.table.js";
export { entityTagAssignments } from "./entity-tag-assignments.table.js";
export { favorites } from "./favorites.table.js";
export { permissionPolicies } from "./permission-policies.table.js";
export { permissionStatements } from "./permission-statements.table.js";
export { policyAttachments } from "./policy-attachments.table.js";
export { permissionGrants } from "./permission-grants.table.js";
export { roles } from "./roles.table.js";
export { userRole } from "./user-role.table.js";
export { groups } from "./groups.table.js";
export { userGroup } from "./user-group.table.js";
export { entityGroups } from "./entity-groups.table.js";
export { entityGroupMembers } from "./entity-group-members.table.js";
export { stations } from "./stations.table.js";
export { stationInstances } from "./station-instances.table.js";
export { curatedViews } from "./curated-views.table.js";
export { curatedViewFieldMappings } from "./curated-view-field-mappings.table.js";
export { stationViews } from "./station-views.table.js";
export { portals } from "./portals.table.js";
export {
  portalMessages,
  portalMessageRoleEnum,
} from "./portal-messages.table.js";
export { portalResults, portalResultTypeEnum } from "./portal-results.table.js";
export { pinViewerSources } from "./pin-viewer-sources.table.js";
export { stationToolpacks } from "./station-toolpacks.table.js";
export { organizationToolpacks } from "./organization-toolpacks.table.js";
export { organizationAiModels } from "./organization-ai-models.table.js";
export { organizationAiCredentials } from "./organization-ai-credentials.table.js";
export { periodSets } from "./period-sets.table.js";
export { units } from "./units.table.js";
export { periodSetPeriods } from "./period-set-periods.table.js";
export { periodSetReferences } from "./period-set-references.table.js";
export { connectorInstanceLayoutPlans } from "./connector-instance-layout-plans.table.js";
export { fileUploads } from "./file-uploads.table.js";
export { wideTableColumns } from "./wide-table-columns.table.js";
export { mapDissolveGeometries } from "./map-dissolve-geometries.table.js";
export { apiEndpointConfigs } from "./api-endpoint-configs.table.js";
export { tiers } from "./tiers.table.js";
export { usage } from "./usage.table.js";
export { commercialEvents } from "./commercial-events.table.js";
export { toolUsageLedger } from "./tool-usage-ledger.table.js";
export { auditLog } from "./audit-log.table.js";
export { invitations } from "./invitations.table.js";
export { invitationEmails } from "./invitation-emails.table.js";

/** Drizzle-zod derived schemas for runtime validation */
export * from "./zod.js";

/**
 * Type-checks — importing this module is a no-op at runtime but
 * causes a compile error if Drizzle schemas drift from @portalai/core.
 */
import "./type-checks.js";
