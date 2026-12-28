/**
 * Zod schemas derived from Drizzle table definitions via drizzle-zod.
 *
 * These are the single source of truth for database-layer validation.
 * Compile-time assertions in `./type-checks.ts` ensure that the
 * hand-written Zod schemas in `@portalai/core` stay in sync with these.
 */
import { createSelectSchema, createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";

import { users } from "./users.table.js";
import { organizations } from "./organizations.table.js";
import { organizationUsers } from "./organization-users.table.js";
import { connectorDefinitions } from "./connector-definitions.table.js";
import { connectorInstances } from "./connector-instances.table.js";
import { jobs } from "./jobs.table.js";
import { columnDefinitions } from "./column-definitions.table.js";
import { connectorEntities } from "./connector-entities.table.js";
import { fieldMappings } from "./field-mappings.table.js";
import { entityRecords } from "./entity-records.table.js";
import { entityTags } from "./entity-tags.table.js";
import { entityTagAssignments } from "./entity-tag-assignments.table.js";
import { favorites } from "./favorites.table.js";
import { permissionPolicies } from "./permission-policies.table.js";
import { permissionStatements } from "./permission-statements.table.js";
import { policyAttachments } from "./policy-attachments.table.js";
import { permissionGrants } from "./permission-grants.table.js";
import { roles } from "./roles.table.js";
import { userRole } from "./user-role.table.js";
import { groups } from "./groups.table.js";
import { userGroup } from "./user-group.table.js";
import { entityGroups } from "./entity-groups.table.js";
import { entityGroupMembers } from "./entity-group-members.table.js";
import { stations } from "./stations.table.js";
import { stationInstances } from "./station-instances.table.js";
import { curatedViews } from "./curated-views.table.js";
import { curatedViewFieldMappings } from "./curated-view-field-mappings.table.js";
import { stationViews } from "./station-views.table.js";
import { portals } from "./portals.table.js";
import { portalMessages } from "./portal-messages.table.js";
import { portalResults } from "./portal-results.table.js";
import { pinViewerSources } from "./pin-viewer-sources.table.js";
import { stationToolpacks } from "./station-toolpacks.table.js";
import { organizationToolpacks } from "./organization-toolpacks.table.js";
import { organizationAiModels } from "./organization-ai-models.table.js";
import { organizationAiCredentials } from "./organization-ai-credentials.table.js";
import { periodSets } from "./period-sets.table.js";
import { units } from "./units.table.js";
import { periodSetReferences } from "./period-set-references.table.js";
import { connectorInstanceLayoutPlans } from "./connector-instance-layout-plans.table.js";
import { fileUploads } from "./file-uploads.table.js";
import { wideTableColumns } from "./wide-table-columns.table.js";
import { mapDissolveGeometries } from "./map-dissolve-geometries.table.js";
import { apiEndpointConfigs } from "./api-endpoint-configs.table.js";
import { tiers } from "./tiers.table.js";
import { usage } from "./usage.table.js";
import { commercialEvents } from "./commercial-events.table.js";
import { toolUsageLedger } from "./tool-usage-ledger.table.js";
import { auditLog } from "./audit-log.table.js";
import { invitations } from "./invitations.table.js";
import { invitationEmails } from "./invitation-emails.table.js";

// ── Users ─────────────────────────────────────────────────────────────

export const UserSelectSchema = createSelectSchema(users);

export const UserInsertSchema = createInsertSchema(users);

export type UserSelect = z.infer<typeof UserSelectSchema>;
export type UserInsert = z.infer<typeof UserInsertSchema>;

// ── Organizations ─────────────────────────────────────────────────────

export const OrganizationSelectSchema = createSelectSchema(organizations);

export const OrganizationInsertSchema = createInsertSchema(organizations);

export type OrganizationSelect = z.infer<typeof OrganizationSelectSchema>;
export type OrganizationInsert = z.infer<typeof OrganizationInsertSchema>;

// ── Tiers ─────────────────────────────────────────────────────────────

export const TierSelectSchema = createSelectSchema(tiers);

export const TierInsertSchema = createInsertSchema(tiers);

export type TierSelect = z.infer<typeof TierSelectSchema>;
export type TierInsert = z.infer<typeof TierInsertSchema>;

// ── Usage ─────────────────────────────────────────────────────────────

export const UsageSelectSchema = createSelectSchema(usage);

export const UsageInsertSchema = createInsertSchema(usage);

export type UsageSelect = z.infer<typeof UsageSelectSchema>;
export type UsageInsert = z.infer<typeof UsageInsertSchema>;

// ── Commercial Events ─────────────────────────────────────────────────

export const CommercialEventSelectSchema = createSelectSchema(commercialEvents);

export const CommercialEventInsertSchema = createInsertSchema(commercialEvents);

export type CommercialEventSelect = z.infer<typeof CommercialEventSelectSchema>;
export type CommercialEventInsert = z.infer<typeof CommercialEventInsertSchema>;

// ── Tool Usage Ledger ─────────────────────────────────────────────────

export const ToolUsageLedgerSelectSchema = createSelectSchema(toolUsageLedger);

export const ToolUsageLedgerInsertSchema = createInsertSchema(toolUsageLedger);

export type ToolUsageLedgerSelect = z.infer<typeof ToolUsageLedgerSelectSchema>;
export type ToolUsageLedgerInsert = z.infer<typeof ToolUsageLedgerInsertSchema>;

// ── Audit Log ─────────────────────────────────────────────────────────

export const AuditLogSelectSchema = createSelectSchema(auditLog);

export const AuditLogInsertSchema = createInsertSchema(auditLog);

export type AuditLogSelect = z.infer<typeof AuditLogSelectSchema>;
export type AuditLogInsert = z.infer<typeof AuditLogInsertSchema>;

// ── Invitations ───────────────────────────────────────────────────────

export const InvitationSelectSchema = createSelectSchema(invitations);

export const InvitationInsertSchema = createInsertSchema(invitations);

export type InvitationSelect = z.infer<typeof InvitationSelectSchema>;
export type InvitationInsert = z.infer<typeof InvitationInsertSchema>;

// ── Invitation emails (#1184) ─────────────────────────────────────────

export const InvitationEmailSelectSchema = createSelectSchema(invitationEmails);

export const InvitationEmailInsertSchema = createInsertSchema(invitationEmails);

export type InvitationEmailSelect = z.infer<typeof InvitationEmailSelectSchema>;
export type InvitationEmailInsert = z.infer<typeof InvitationEmailInsertSchema>;

// ── Organization Users ────────────────────────────────────────────────

export const OrganizationUserSelectSchema =
  createSelectSchema(organizationUsers);

export const OrganizationUserInsertSchema =
  createInsertSchema(organizationUsers);

export type OrganizationUserSelect = z.infer<
  typeof OrganizationUserSelectSchema
>;
export type OrganizationUserInsert = z.infer<
  typeof OrganizationUserInsertSchema
>;

// ── Connector Definitions ────────────────────────────────────────────

export const ConnectorDefinitionSelectSchema =
  createSelectSchema(connectorDefinitions);

export const ConnectorDefinitionsInsertSchema =
  createInsertSchema(connectorDefinitions);

export type ConnectorDefinitionSelect = z.infer<
  typeof ConnectorDefinitionSelectSchema
>;
export type ConnectorDefinitionInsert = z.infer<
  typeof ConnectorDefinitionsInsertSchema
>;

// ── Connector Instances ─────────────────────────────────────────────

export const ConnectorInstanceSelectSchema =
  createSelectSchema(connectorInstances);

export const ConnectorInstanceInsertSchema =
  createInsertSchema(connectorInstances);

export type ConnectorInstanceSelect = z.infer<
  typeof ConnectorInstanceSelectSchema
>;
export type ConnectorInstanceInsert = z.infer<
  typeof ConnectorInstanceInsertSchema
>;

// ── Jobs ──────────────────────────────────────────────────────────────

export const JobSelectSchema = createSelectSchema(jobs);

export const JobInsertSchema = createInsertSchema(jobs);

export type JobSelect = z.infer<typeof JobSelectSchema>;
export type JobInsert = z.infer<typeof JobInsertSchema>;

// ── Column Definitions ───────────────────────────────────────────────

export const ColumnDefinitionSelectSchema =
  createSelectSchema(columnDefinitions);

export const ColumnDefinitionInsertSchema =
  createInsertSchema(columnDefinitions);

export type ColumnDefinitionSelect = z.infer<
  typeof ColumnDefinitionSelectSchema
>;
export type ColumnDefinitionInsert = z.infer<
  typeof ColumnDefinitionInsertSchema
>;

// ── Connector Entities ───────────────────────────────────────────────

export const ConnectorEntitySelectSchema =
  createSelectSchema(connectorEntities);

export const ConnectorEntityInsertSchema =
  createInsertSchema(connectorEntities);

export type ConnectorEntitySelect = z.infer<typeof ConnectorEntitySelectSchema>;
export type ConnectorEntityInsert = z.infer<typeof ConnectorEntityInsertSchema>;

// ── Field Mappings ───────────────────────────────────────────────────

export const FieldMappingSelectSchema = createSelectSchema(fieldMappings);

export const FieldMappingInsertSchema = createInsertSchema(fieldMappings);

export type FieldMappingSelect = z.infer<typeof FieldMappingSelectSchema>;
export type FieldMappingInsert = z.infer<typeof FieldMappingInsertSchema>;

// ── Entity Records ──────────────────────────────────────────────────

export const EntityRecordSelectSchema = createSelectSchema(entityRecords);

export const EntityRecordInsertSchema = createInsertSchema(entityRecords);

export type EntityRecordSelect = z.infer<typeof EntityRecordSelectSchema>;
export type EntityRecordInsert = z.infer<typeof EntityRecordInsertSchema>;

// ── Entity Tags ─────────────────────────────────────────────────────

export const EntityTagSelectSchema = createSelectSchema(entityTags);

export const EntityTagInsertSchema = createInsertSchema(entityTags);

export type EntityTagSelect = z.infer<typeof EntityTagSelectSchema>;
export type EntityTagInsert = z.infer<typeof EntityTagInsertSchema>;

// ── Entity Tag Assignments ───────────────────────────────────────────

export const EntityTagAssignmentSelectSchema =
  createSelectSchema(entityTagAssignments);

export const EntityTagAssignmentInsertSchema =
  createInsertSchema(entityTagAssignments);

export type EntityTagAssignmentSelect = z.infer<
  typeof EntityTagAssignmentSelectSchema
>;
export type EntityTagAssignmentInsert = z.infer<
  typeof EntityTagAssignmentInsertSchema
>;

// ── Favorites (#1072) ───────────────────────────────────────────────

export const FavoriteSelectSchema = createSelectSchema(favorites);

export const FavoriteInsertSchema = createInsertSchema(favorites);

export type FavoriteSelect = z.infer<typeof FavoriteSelectSchema>;
export type FavoriteInsert = z.infer<typeof FavoriteInsertSchema>;

// ── Entity Groups ───────────────────────────────────────────────────

export const EntityGroupSelectSchema = createSelectSchema(entityGroups);

export const EntityGroupInsertSchema = createInsertSchema(entityGroups);

export type EntityGroupSelect = z.infer<typeof EntityGroupSelectSchema>;
export type EntityGroupInsert = z.infer<typeof EntityGroupInsertSchema>;

// ── Entity Group Members ────────────────────────────────────────────

export const EntityGroupMemberSelectSchema =
  createSelectSchema(entityGroupMembers);

export const EntityGroupMemberInsertSchema =
  createInsertSchema(entityGroupMembers);

export type EntityGroupMemberSelect = z.infer<
  typeof EntityGroupMemberSelectSchema
>;
export type EntityGroupMemberInsert = z.infer<
  typeof EntityGroupMemberInsertSchema
>;

// ── Stations ───────────────────────────────────────────────────────────

export const StationSelectSchema = createSelectSchema(stations);

export const StationInsertSchema = createInsertSchema(stations);

export type StationSelect = z.infer<typeof StationSelectSchema>;
export type StationInsert = z.infer<typeof StationInsertSchema>;

// ── Station Instances ──────────────────────────────────────────────────

export const StationInstanceSelectSchema = createSelectSchema(stationInstances);

export const StationInstanceInsertSchema = createInsertSchema(stationInstances);

export type StationInstanceSelect = z.infer<typeof StationInstanceSelectSchema>;
export type StationInstanceInsert = z.infer<typeof StationInstanceInsertSchema>;

// ── Curated Views ────────────────────────────────────────────────────────

/** Zod schema for a `curated_views` row returned by SELECT. `filter` is a
 *  structured `FilterGroup` (#599) — refined so the drizzle-zod `jsonb` column
 *  keeps its `.$type<FilterGroup>()` shape and dual-schema parity holds. */
export const CuratedViewSelectSchema = createSelectSchema(curatedViews);

export const CuratedViewInsertSchema = createInsertSchema(curatedViews);

export type CuratedViewSelect = z.infer<typeof CuratedViewSelectSchema>;
export type CuratedViewInsert = z.infer<typeof CuratedViewInsertSchema>;

// ── Curated View Field Mappings ──────────────────────────────────────────

export const CuratedViewFieldMappingSelectSchema = createSelectSchema(
  curatedViewFieldMappings
);

export const CuratedViewFieldMappingInsertSchema = createInsertSchema(
  curatedViewFieldMappings
);

export type CuratedViewFieldMappingSelect = z.infer<
  typeof CuratedViewFieldMappingSelectSchema
>;
export type CuratedViewFieldMappingInsert = z.infer<
  typeof CuratedViewFieldMappingInsertSchema
>;

// ── Station Views ────────────────────────────────────────────────────────

export const StationViewSelectSchema = createSelectSchema(stationViews);

export const StationViewInsertSchema = createInsertSchema(stationViews);

export type StationViewSelect = z.infer<typeof StationViewSelectSchema>;
export type StationViewInsert = z.infer<typeof StationViewInsertSchema>;

// ── Portals ────────────────────────────────────────────────────────────

export const PortalSelectSchema = createSelectSchema(portals);

export const PortalInsertSchema = createInsertSchema(portals);

export type PortalSelect = z.infer<typeof PortalSelectSchema>;
export type PortalInsert = z.infer<typeof PortalInsertSchema>;

// ── Portal Messages ──────────────────────────────────────────────────

export const PortalMessageSelectSchema = createSelectSchema(portalMessages);

export const PortalMessageInsertSchema = createInsertSchema(portalMessages);

export type PortalMessageSelect = z.infer<typeof PortalMessageSelectSchema>;
export type PortalMessageInsert = z.infer<typeof PortalMessageInsertSchema>;

// ── Portal Results ───────────────────────────────────────────────────

export const PortalResultSelectSchema = createSelectSchema(portalResults);

export const PortalResultInsertSchema = createInsertSchema(portalResults);

export type PortalResultSelect = z.infer<typeof PortalResultSelectSchema>;
export type PortalResultInsert = z.infer<typeof PortalResultInsertSchema>;

// #1248: a viewer's chosen source for a pin that runs as each viewer.
export const PinViewerSourceSelectSchema = createSelectSchema(pinViewerSources);
export const PinViewerSourceInsertSchema = createInsertSchema(pinViewerSources);
export type PinViewerSourceSelect = z.infer<typeof PinViewerSourceSelectSchema>;
export type PinViewerSourceInsert = z.infer<typeof PinViewerSourceInsertSchema>;

// ── Station Toolpacks ────────────────────────────────────────────────

export const StationToolpackSelectSchema = createSelectSchema(stationToolpacks);

export const StationToolpackInsertSchema = createInsertSchema(stationToolpacks);

export type StationToolpackSelect = z.infer<typeof StationToolpackSelectSchema>;
export type StationToolpackInsert = z.infer<typeof StationToolpackInsertSchema>;

// ── Organization Toolpacks ───────────────────────────────────────────

export const OrganizationToolpackSelectSchema = createSelectSchema(
  organizationToolpacks
);

export const OrganizationToolpackInsertSchema = createInsertSchema(
  organizationToolpacks
);

export type OrganizationToolpackSelect = z.infer<
  typeof OrganizationToolpackSelectSchema
>;
export type OrganizationToolpackInsert = z.infer<
  typeof OrganizationToolpackInsertSchema
>;

// ── Organization AI Models ───────────────────────────────────────────

export const OrganizationAiModelSelectSchema =
  createSelectSchema(organizationAiModels);

export const OrganizationAiModelInsertSchema =
  createInsertSchema(organizationAiModels);

export type OrganizationAiModelSelect = z.infer<
  typeof OrganizationAiModelSelectSchema
>;
export type OrganizationAiModelInsert = z.infer<
  typeof OrganizationAiModelInsertSchema
>;

// ── OrganizationAiCredential (#1181) ─────────────────────────────────

export const OrganizationAiCredentialSelectSchema = createSelectSchema(
  organizationAiCredentials
);
export const OrganizationAiCredentialInsertSchema = createInsertSchema(
  organizationAiCredentials
);
export type OrganizationAiCredentialSelect = z.infer<
  typeof OrganizationAiCredentialSelectSchema
>;
export type OrganizationAiCredentialInsert = z.infer<
  typeof OrganizationAiCredentialInsertSchema
>;

// ── Period sets (#1350) ──────────────────────────────────────────────

export const PeriodSetSelectSchema = createSelectSchema(periodSets);
export const PeriodSetInsertSchema = createInsertSchema(periodSets);
export type PeriodSetSelect = z.infer<typeof PeriodSetSelectSchema>;
export type PeriodSetInsert = z.infer<typeof PeriodSetInsertSchema>;

export const PeriodSetReferenceSelectSchema =
  createSelectSchema(periodSetReferences);
export type PeriodSetReferenceSelect = z.infer<
  typeof PeriodSetReferenceSelectSchema
>;

// ── Connector Instance Layout Plans ──────────────────────────────────

export const ConnectorInstanceLayoutPlanSelectSchema = createSelectSchema(
  connectorInstanceLayoutPlans
);

export const ConnectorInstanceLayoutPlanInsertSchema = createInsertSchema(
  connectorInstanceLayoutPlans
);

export type ConnectorInstanceLayoutPlanSelect = z.infer<
  typeof ConnectorInstanceLayoutPlanSelectSchema
>;
export type ConnectorInstanceLayoutPlanInsert = z.infer<
  typeof ConnectorInstanceLayoutPlanInsertSchema
>;

// ── File Uploads ──────────────────────────────────────────────────────

export const FileUploadSelectSchema = createSelectSchema(fileUploads);

export const FileUploadInsertSchema = createInsertSchema(fileUploads);

export type FileUploadSelect = z.infer<typeof FileUploadSelectSchema>;
export type FileUploadInsert = z.infer<typeof FileUploadInsertSchema>;

// ── Wide Table Columns ────────────────────────────────────────────────

export const WideTableColumnSelectSchema = createSelectSchema(wideTableColumns);

export const WideTableColumnInsertSchema = createInsertSchema(wideTableColumns);

export type WideTableColumnSelect = z.infer<typeof WideTableColumnSelectSchema>;
export type WideTableColumnInsert = z.infer<typeof WideTableColumnInsertSchema>;

// ── Map Dissolve Geometries (#472) ────────────────────────────────────

/** Zod schema for a `map_dissolve_geometries` row returned by SELECT. The
 *  PostGIS `geom` column is added by migration DDL, not Drizzle, so it is
 *  absent here (read via raw SQL in the processor/serve path). */
export const MapDissolveGeometrySelectSchema = createSelectSchema(
  mapDissolveGeometries
);

export type MapDissolveGeometrySelect = z.infer<
  typeof MapDissolveGeometrySelectSchema
>;

// ── API Endpoint Configs ──────────────────────────────────────────────

export const ApiEndpointConfigSelectSchema =
  createSelectSchema(apiEndpointConfigs);

export const ApiEndpointConfigInsertSchema =
  createInsertSchema(apiEndpointConfigs);

export type ApiEndpointConfigSelect = z.infer<
  typeof ApiEndpointConfigSelectSchema
>;
export type ApiEndpointConfigInsert = z.infer<
  typeof ApiEndpointConfigInsertSchema
>;

// ── RBAC IAM engine (#598) ───────────────────────────────────────────

export const PolicySelectSchema = createSelectSchema(permissionPolicies);
export const PolicyInsertSchema = createInsertSchema(permissionPolicies);
export type PolicySelect = z.infer<typeof PolicySelectSchema>;
export type PolicyInsert = z.infer<typeof PolicyInsertSchema>;

export const PermissionStatementSelectSchema =
  createSelectSchema(permissionStatements);
export const PermissionStatementInsertSchema =
  createInsertSchema(permissionStatements);
export type PermissionStatementSelect = z.infer<
  typeof PermissionStatementSelectSchema
>;
export type PermissionStatementInsert = z.infer<
  typeof PermissionStatementInsertSchema
>;

export const PolicyAttachmentSelectSchema =
  createSelectSchema(policyAttachments);
export const PolicyAttachmentInsertSchema =
  createInsertSchema(policyAttachments);
export type PolicyAttachmentSelect = z.infer<
  typeof PolicyAttachmentSelectSchema
>;
export type PolicyAttachmentInsert = z.infer<
  typeof PolicyAttachmentInsertSchema
>;

/** Zod schema for a `permission_grants` row returned by SELECT (#621). */
export const PermissionGrantSelectSchema = createSelectSchema(permissionGrants);
export const PermissionGrantInsertSchema = createInsertSchema(permissionGrants);
export type PermissionGrantSelect = z.infer<typeof PermissionGrantSelectSchema>;
export type PermissionGrantInsert = z.infer<typeof PermissionGrantInsertSchema>;

export const RoleSelectSchema = createSelectSchema(roles);
export const RoleInsertSchema = createInsertSchema(roles);
export type RoleSelect = z.infer<typeof RoleSelectSchema>;
export type RoleInsert = z.infer<typeof RoleInsertSchema>;

/** Zod schema for a `user_role` row returned by SELECT (#620). */
export const UserRoleSelectSchema = createSelectSchema(userRole);
export const UserRoleInsertSchema = createInsertSchema(userRole);
export type UserRoleSelect = z.infer<typeof UserRoleSelectSchema>;
export type UserRoleInsert = z.infer<typeof UserRoleInsertSchema>;

// ── Groups + membership (#622) ──────────────────────────────────────

/** Zod schema for a `groups` row returned by SELECT (#622). */
export const GroupSelectSchema = createSelectSchema(groups);
export const GroupInsertSchema = createInsertSchema(groups);
export type GroupSelect = z.infer<typeof GroupSelectSchema>;
export type GroupInsert = z.infer<typeof GroupInsertSchema>;

/** Zod schema for a `user_group` row returned by SELECT (#622). */
export const UserGroupSelectSchema = createSelectSchema(userGroup);
export const UserGroupInsertSchema = createInsertSchema(userGroup);
export type UserGroupSelect = z.infer<typeof UserGroupSelectSchema>;
export type UserGroupInsert = z.infer<typeof UserGroupInsertSchema>;

// ── Units (#1349) ────────────────────────────────────────────────────

export const UnitSelectSchema = createSelectSchema(units);
export const UnitInsertSchema = createInsertSchema(units);
export type UnitSelect = z.infer<typeof UnitSelectSchema>;
export type UnitInsert = z.infer<typeof UnitInsertSchema>;
