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
import { periodSetPeriods } from "./period-set-periods.table.js";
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

/** Zod schema for a `users` row returned by SELECT. */
export const UserSelectSchema = createSelectSchema(users);

/** Zod schema for inserting into `users`. */
export const UserInsertSchema = createInsertSchema(users);

/** Inferred types */
export type UserSelect = z.infer<typeof UserSelectSchema>;
export type UserInsert = z.infer<typeof UserInsertSchema>;

// ── Organizations ─────────────────────────────────────────────────────

/** Zod schema for an `organizations` row returned by SELECT. */
export const OrganizationSelectSchema = createSelectSchema(organizations);

/** Zod schema for inserting into `organizations`. */
export const OrganizationInsertSchema = createInsertSchema(organizations);

/** Inferred types */
export type OrganizationSelect = z.infer<typeof OrganizationSelectSchema>;
export type OrganizationInsert = z.infer<typeof OrganizationInsertSchema>;

// ── Tiers ─────────────────────────────────────────────────────────────

/** Zod schema for a `tiers` row returned by SELECT. */
export const TierSelectSchema = createSelectSchema(tiers);

/** Zod schema for inserting into `tiers`. */
export const TierInsertSchema = createInsertSchema(tiers);

/** Inferred types */
export type TierSelect = z.infer<typeof TierSelectSchema>;
export type TierInsert = z.infer<typeof TierInsertSchema>;

// ── Usage ─────────────────────────────────────────────────────────────

/** Zod schema for a `usage` row returned by SELECT. */
export const UsageSelectSchema = createSelectSchema(usage);

/** Zod schema for inserting into `usage`. */
export const UsageInsertSchema = createInsertSchema(usage);

/** Inferred types */
export type UsageSelect = z.infer<typeof UsageSelectSchema>;
export type UsageInsert = z.infer<typeof UsageInsertSchema>;

// ── Commercial Events ─────────────────────────────────────────────────

/** Zod schema for a `commercial_events` row returned by SELECT. */
export const CommercialEventSelectSchema = createSelectSchema(commercialEvents);

/** Zod schema for inserting into `commercial_events`. */
export const CommercialEventInsertSchema = createInsertSchema(commercialEvents);

/** Inferred types */
export type CommercialEventSelect = z.infer<typeof CommercialEventSelectSchema>;
export type CommercialEventInsert = z.infer<typeof CommercialEventInsertSchema>;

// ── Tool Usage Ledger ─────────────────────────────────────────────────

/** Zod schema for a `tool_usage_ledger` row returned by SELECT. */
export const ToolUsageLedgerSelectSchema = createSelectSchema(toolUsageLedger);

/** Zod schema for inserting into `tool_usage_ledger`. */
export const ToolUsageLedgerInsertSchema = createInsertSchema(toolUsageLedger);

/** Inferred types */
export type ToolUsageLedgerSelect = z.infer<typeof ToolUsageLedgerSelectSchema>;
export type ToolUsageLedgerInsert = z.infer<typeof ToolUsageLedgerInsertSchema>;

// ── Audit Log ─────────────────────────────────────────────────────────

/** Zod schema for an `audit_log` row returned by SELECT. */
export const AuditLogSelectSchema = createSelectSchema(auditLog);

/** Zod schema for inserting into `audit_log`. */
export const AuditLogInsertSchema = createInsertSchema(auditLog);

/** Inferred types */
export type AuditLogSelect = z.infer<typeof AuditLogSelectSchema>;
export type AuditLogInsert = z.infer<typeof AuditLogInsertSchema>;

// ── Invitations ───────────────────────────────────────────────────────

/** Zod schema for an `invitations` row returned by SELECT. */
export const InvitationSelectSchema = createSelectSchema(invitations);

/** Zod schema for inserting into `invitations`. */
export const InvitationInsertSchema = createInsertSchema(invitations);

/** Inferred types */
export type InvitationSelect = z.infer<typeof InvitationSelectSchema>;
export type InvitationInsert = z.infer<typeof InvitationInsertSchema>;

// ── Invitation emails (#1184) ─────────────────────────────────────────

/** Zod schema for an `invitation_emails` row returned by SELECT. */
export const InvitationEmailSelectSchema = createSelectSchema(invitationEmails);

/** Zod schema for inserting into `invitation_emails`. */
export const InvitationEmailInsertSchema = createInsertSchema(invitationEmails);

/** Inferred types */
export type InvitationEmailSelect = z.infer<typeof InvitationEmailSelectSchema>;
export type InvitationEmailInsert = z.infer<typeof InvitationEmailInsertSchema>;

// ── Organization Users ────────────────────────────────────────────────

/** Zod schema for an `organization_users` row returned by SELECT. */
export const OrganizationUserSelectSchema =
  createSelectSchema(organizationUsers);

/** Zod schema for inserting into `organization_users`. */
export const OrganizationUserInsertSchema =
  createInsertSchema(organizationUsers);

/** Inferred types */
export type OrganizationUserSelect = z.infer<
  typeof OrganizationUserSelectSchema
>;
export type OrganizationUserInsert = z.infer<
  typeof OrganizationUserInsertSchema
>;

// ── Connector Definitions ────────────────────────────────────────────

/** Zod schema for a `connector_definitions` row returned by SELECT. */
export const ConnectorDefinitionSelectSchema =
  createSelectSchema(connectorDefinitions);

/** Zod schema for inserting into `connector_definitions`. */
export const ConnectorDefinitionsInsertSchema =
  createInsertSchema(connectorDefinitions);

/** Inferred types */
export type ConnectorDefinitionSelect = z.infer<
  typeof ConnectorDefinitionSelectSchema
>;
export type ConnectorDefinitionInsert = z.infer<
  typeof ConnectorDefinitionsInsertSchema
>;

// ── Connector Instances ─────────────────────────────────────────────

/** Zod schema for a `connector_instances` row returned by SELECT. */
export const ConnectorInstanceSelectSchema =
  createSelectSchema(connectorInstances);

/** Zod schema for inserting into `connector_instances`. */
export const ConnectorInstanceInsertSchema =
  createInsertSchema(connectorInstances);

/** Inferred types */
export type ConnectorInstanceSelect = z.infer<
  typeof ConnectorInstanceSelectSchema
>;
export type ConnectorInstanceInsert = z.infer<
  typeof ConnectorInstanceInsertSchema
>;

// ── Jobs ──────────────────────────────────────────────────────────────

/** Zod schema for a `jobs` row returned by SELECT. */
export const JobSelectSchema = createSelectSchema(jobs);

/** Zod schema for inserting into `jobs`. */
export const JobInsertSchema = createInsertSchema(jobs);

/** Inferred types */
export type JobSelect = z.infer<typeof JobSelectSchema>;
export type JobInsert = z.infer<typeof JobInsertSchema>;

// ── Column Definitions ───────────────────────────────────────────────

/** Zod schema for a `column_definitions` row returned by SELECT. */
export const ColumnDefinitionSelectSchema =
  createSelectSchema(columnDefinitions);

/** Zod schema for inserting into `column_definitions`. */
export const ColumnDefinitionInsertSchema =
  createInsertSchema(columnDefinitions);

/** Inferred types */
export type ColumnDefinitionSelect = z.infer<
  typeof ColumnDefinitionSelectSchema
>;
export type ColumnDefinitionInsert = z.infer<
  typeof ColumnDefinitionInsertSchema
>;

// ── Connector Entities ───────────────────────────────────────────────

/** Zod schema for a `connector_entities` row returned by SELECT. */
export const ConnectorEntitySelectSchema =
  createSelectSchema(connectorEntities);

/** Zod schema for inserting into `connector_entities`. */
export const ConnectorEntityInsertSchema =
  createInsertSchema(connectorEntities);

/** Inferred types */
export type ConnectorEntitySelect = z.infer<typeof ConnectorEntitySelectSchema>;
export type ConnectorEntityInsert = z.infer<typeof ConnectorEntityInsertSchema>;

// ── Field Mappings ───────────────────────────────────────────────────

/** Zod schema for a `field_mappings` row returned by SELECT. */
export const FieldMappingSelectSchema = createSelectSchema(fieldMappings);

/** Zod schema for inserting into `field_mappings`. */
export const FieldMappingInsertSchema = createInsertSchema(fieldMappings);

/** Inferred types */
export type FieldMappingSelect = z.infer<typeof FieldMappingSelectSchema>;
export type FieldMappingInsert = z.infer<typeof FieldMappingInsertSchema>;

// ── Entity Records ──────────────────────────────────────────────────

/** Zod schema for an `entity_records` row returned by SELECT. */
export const EntityRecordSelectSchema = createSelectSchema(entityRecords);

/** Zod schema for inserting into `entity_records`. */
export const EntityRecordInsertSchema = createInsertSchema(entityRecords);

/** Inferred types */
export type EntityRecordSelect = z.infer<typeof EntityRecordSelectSchema>;
export type EntityRecordInsert = z.infer<typeof EntityRecordInsertSchema>;

// ── Entity Tags ─────────────────────────────────────────────────────

/** Zod schema for an `entity_tags` row returned by SELECT. */
export const EntityTagSelectSchema = createSelectSchema(entityTags);

/** Zod schema for inserting into `entity_tags`. */
export const EntityTagInsertSchema = createInsertSchema(entityTags);

/** Inferred types */
export type EntityTagSelect = z.infer<typeof EntityTagSelectSchema>;
export type EntityTagInsert = z.infer<typeof EntityTagInsertSchema>;

// ── Entity Tag Assignments ───────────────────────────────────────────

/** Zod schema for an `entity_tag_assignments` row returned by SELECT. */
export const EntityTagAssignmentSelectSchema =
  createSelectSchema(entityTagAssignments);

/** Zod schema for inserting into `entity_tag_assignments`. */
export const EntityTagAssignmentInsertSchema =
  createInsertSchema(entityTagAssignments);

/** Inferred types */
export type EntityTagAssignmentSelect = z.infer<
  typeof EntityTagAssignmentSelectSchema
>;
export type EntityTagAssignmentInsert = z.infer<
  typeof EntityTagAssignmentInsertSchema
>;

// ── Favorites (#1072) ───────────────────────────────────────────────

/** Zod schema for a `favorites` row returned by SELECT. */
export const FavoriteSelectSchema = createSelectSchema(favorites);

/** Zod schema for inserting into `favorites`. */
export const FavoriteInsertSchema = createInsertSchema(favorites);

/** Inferred types */
export type FavoriteSelect = z.infer<typeof FavoriteSelectSchema>;
export type FavoriteInsert = z.infer<typeof FavoriteInsertSchema>;

// ── Entity Groups ───────────────────────────────────────────────────

/** Zod schema for an `entity_groups` row returned by SELECT. */
export const EntityGroupSelectSchema = createSelectSchema(entityGroups);

/** Zod schema for inserting into `entity_groups`. */
export const EntityGroupInsertSchema = createInsertSchema(entityGroups);

/** Inferred types */
export type EntityGroupSelect = z.infer<typeof EntityGroupSelectSchema>;
export type EntityGroupInsert = z.infer<typeof EntityGroupInsertSchema>;

// ── Entity Group Members ────────────────────────────────────────────

/** Zod schema for an `entity_group_members` row returned by SELECT. */
export const EntityGroupMemberSelectSchema =
  createSelectSchema(entityGroupMembers);

/** Zod schema for inserting into `entity_group_members`. */
export const EntityGroupMemberInsertSchema =
  createInsertSchema(entityGroupMembers);

/** Inferred types */
export type EntityGroupMemberSelect = z.infer<
  typeof EntityGroupMemberSelectSchema
>;
export type EntityGroupMemberInsert = z.infer<
  typeof EntityGroupMemberInsertSchema
>;

// ── Stations ───────────────────────────────────────────────────────────

/** Zod schema for a `stations` row returned by SELECT. */
export const StationSelectSchema = createSelectSchema(stations);

/** Zod schema for inserting into `stations`. */
export const StationInsertSchema = createInsertSchema(stations);

/** Inferred types */
export type StationSelect = z.infer<typeof StationSelectSchema>;
export type StationInsert = z.infer<typeof StationInsertSchema>;

// ── Station Instances ──────────────────────────────────────────────────

/** Zod schema for a `station_instances` row returned by SELECT. */
export const StationInstanceSelectSchema = createSelectSchema(stationInstances);

/** Zod schema for inserting into `station_instances`. */
export const StationInstanceInsertSchema = createInsertSchema(stationInstances);

/** Inferred types */
export type StationInstanceSelect = z.infer<typeof StationInstanceSelectSchema>;
export type StationInstanceInsert = z.infer<typeof StationInstanceInsertSchema>;

// ── Curated Views ────────────────────────────────────────────────────────

/** Zod schema for a `curated_views` row returned by SELECT. `filter` is a
 *  structured `FilterGroup` (#599) — refined so the drizzle-zod `jsonb` column
 *  keeps its `.$type<FilterGroup>()` shape and dual-schema parity holds. */
export const CuratedViewSelectSchema = createSelectSchema(curatedViews);

/** Zod schema for inserting into `curated_views`. */
export const CuratedViewInsertSchema = createInsertSchema(curatedViews);

/** Inferred types */
export type CuratedViewSelect = z.infer<typeof CuratedViewSelectSchema>;
export type CuratedViewInsert = z.infer<typeof CuratedViewInsertSchema>;

// ── Curated View Field Mappings ──────────────────────────────────────────

/** Zod schema for a `curated_view_field_mappings` row returned by SELECT. */
export const CuratedViewFieldMappingSelectSchema = createSelectSchema(
  curatedViewFieldMappings
);

/** Zod schema for inserting into `curated_view_field_mappings`. */
export const CuratedViewFieldMappingInsertSchema = createInsertSchema(
  curatedViewFieldMappings
);

/** Inferred types */
export type CuratedViewFieldMappingSelect = z.infer<
  typeof CuratedViewFieldMappingSelectSchema
>;
export type CuratedViewFieldMappingInsert = z.infer<
  typeof CuratedViewFieldMappingInsertSchema
>;

// ── Station Views ────────────────────────────────────────────────────────

/** Zod schema for a `station_views` row returned by SELECT. */
export const StationViewSelectSchema = createSelectSchema(stationViews);

/** Zod schema for inserting into `station_views`. */
export const StationViewInsertSchema = createInsertSchema(stationViews);

/** Inferred types */
export type StationViewSelect = z.infer<typeof StationViewSelectSchema>;
export type StationViewInsert = z.infer<typeof StationViewInsertSchema>;

// ── Portals ────────────────────────────────────────────────────────────

/** Zod schema for a `portals` row returned by SELECT. */
export const PortalSelectSchema = createSelectSchema(portals);

/** Zod schema for inserting into `portals`. */
export const PortalInsertSchema = createInsertSchema(portals);

/** Inferred types */
export type PortalSelect = z.infer<typeof PortalSelectSchema>;
export type PortalInsert = z.infer<typeof PortalInsertSchema>;

// ── Portal Messages ──────────────────────────────────────────────────

/** Zod schema for a `portal_messages` row returned by SELECT. */
export const PortalMessageSelectSchema = createSelectSchema(portalMessages);

/** Zod schema for inserting into `portal_messages`. */
export const PortalMessageInsertSchema = createInsertSchema(portalMessages);

/** Inferred types */
export type PortalMessageSelect = z.infer<typeof PortalMessageSelectSchema>;
export type PortalMessageInsert = z.infer<typeof PortalMessageInsertSchema>;

// ── Portal Results ───────────────────────────────────────────────────

/** Zod schema for a `portal_results` row returned by SELECT. */
export const PortalResultSelectSchema = createSelectSchema(portalResults);

/** Zod schema for inserting into `portal_results`. */
export const PortalResultInsertSchema = createInsertSchema(portalResults);

/** Inferred types */
export type PortalResultSelect = z.infer<typeof PortalResultSelectSchema>;
export type PortalResultInsert = z.infer<typeof PortalResultInsertSchema>;

// #1248: a viewer's chosen source for a pin that runs as each viewer.
export const PinViewerSourceSelectSchema = createSelectSchema(pinViewerSources);
export const PinViewerSourceInsertSchema = createInsertSchema(pinViewerSources);
export type PinViewerSourceSelect = z.infer<typeof PinViewerSourceSelectSchema>;
export type PinViewerSourceInsert = z.infer<typeof PinViewerSourceInsertSchema>;

// ── Station Toolpacks ────────────────────────────────────────────────

/** Zod schema for a `station_toolpacks` row returned by SELECT. */
export const StationToolpackSelectSchema = createSelectSchema(stationToolpacks);

/** Zod schema for inserting into `station_toolpacks`. */
export const StationToolpackInsertSchema = createInsertSchema(stationToolpacks);

/** Inferred types */
export type StationToolpackSelect = z.infer<typeof StationToolpackSelectSchema>;
export type StationToolpackInsert = z.infer<typeof StationToolpackInsertSchema>;

// ── Organization Toolpacks ───────────────────────────────────────────

/** Zod schema for an `organization_toolpacks` row returned by SELECT. */
export const OrganizationToolpackSelectSchema = createSelectSchema(
  organizationToolpacks
);

/** Zod schema for inserting into `organization_toolpacks`. */
export const OrganizationToolpackInsertSchema = createInsertSchema(
  organizationToolpacks
);

/** Inferred types */
export type OrganizationToolpackSelect = z.infer<
  typeof OrganizationToolpackSelectSchema
>;
export type OrganizationToolpackInsert = z.infer<
  typeof OrganizationToolpackInsertSchema
>;

// ── Organization AI Models ───────────────────────────────────────────

/** Zod schema for an `organization_ai_models` row returned by SELECT. */
export const OrganizationAiModelSelectSchema =
  createSelectSchema(organizationAiModels);

/** Zod schema for inserting into `organization_ai_models`. */
export const OrganizationAiModelInsertSchema =
  createInsertSchema(organizationAiModels);

/** Inferred types */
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

export const PeriodSetPeriodSelectSchema = createSelectSchema(periodSetPeriods);
export const PeriodSetPeriodInsertSchema = createInsertSchema(periodSetPeriods);
export type PeriodSetPeriodSelect = z.infer<typeof PeriodSetPeriodSelectSchema>;
export type PeriodSetPeriodInsert = z.infer<typeof PeriodSetPeriodInsertSchema>;

export const PeriodSetReferenceSelectSchema =
  createSelectSchema(periodSetReferences);
export const PeriodSetReferenceInsertSchema =
  createInsertSchema(periodSetReferences);
export type PeriodSetReferenceSelect = z.infer<
  typeof PeriodSetReferenceSelectSchema
>;
export type PeriodSetReferenceInsert = z.infer<
  typeof PeriodSetReferenceInsertSchema
>;

// ── Connector Instance Layout Plans ──────────────────────────────────

/** Zod schema for a `connector_instance_layout_plans` row returned by SELECT. */
export const ConnectorInstanceLayoutPlanSelectSchema = createSelectSchema(
  connectorInstanceLayoutPlans
);

/** Zod schema for inserting into `connector_instance_layout_plans`. */
export const ConnectorInstanceLayoutPlanInsertSchema = createInsertSchema(
  connectorInstanceLayoutPlans
);

/** Inferred types */
export type ConnectorInstanceLayoutPlanSelect = z.infer<
  typeof ConnectorInstanceLayoutPlanSelectSchema
>;
export type ConnectorInstanceLayoutPlanInsert = z.infer<
  typeof ConnectorInstanceLayoutPlanInsertSchema
>;

// ── File Uploads ──────────────────────────────────────────────────────

/** Zod schema for a `file_uploads` row returned by SELECT. */
export const FileUploadSelectSchema = createSelectSchema(fileUploads);

/** Zod schema for inserting into `file_uploads`. */
export const FileUploadInsertSchema = createInsertSchema(fileUploads);

/** Inferred types */
export type FileUploadSelect = z.infer<typeof FileUploadSelectSchema>;
export type FileUploadInsert = z.infer<typeof FileUploadInsertSchema>;

// ── Wide Table Columns ────────────────────────────────────────────────

/** Zod schema for a `wide_table_columns` row returned by SELECT. */
export const WideTableColumnSelectSchema = createSelectSchema(wideTableColumns);

/** Zod schema for inserting into `wide_table_columns`. */
export const WideTableColumnInsertSchema = createInsertSchema(wideTableColumns);

/** Inferred types */
export type WideTableColumnSelect = z.infer<typeof WideTableColumnSelectSchema>;
export type WideTableColumnInsert = z.infer<typeof WideTableColumnInsertSchema>;

// ── Map Dissolve Geometries (#472) ────────────────────────────────────

/** Zod schema for a `map_dissolve_geometries` row returned by SELECT. The
 *  PostGIS `geom` column is added by migration DDL, not Drizzle, so it is
 *  absent here (read via raw SQL in the processor/serve path). */
export const MapDissolveGeometrySelectSchema = createSelectSchema(
  mapDissolveGeometries
);

/** Zod schema for inserting into `map_dissolve_geometries`. */
export const MapDissolveGeometryInsertSchema = createInsertSchema(
  mapDissolveGeometries
);

/** Inferred types */
export type MapDissolveGeometrySelect = z.infer<
  typeof MapDissolveGeometrySelectSchema
>;
export type MapDissolveGeometryInsert = z.infer<
  typeof MapDissolveGeometryInsertSchema
>;

// ── API Endpoint Configs ──────────────────────────────────────────────

/** Zod schema for an `api_endpoint_configs` row returned by SELECT. */
export const ApiEndpointConfigSelectSchema =
  createSelectSchema(apiEndpointConfigs);

/** Zod schema for inserting into `api_endpoint_configs`. */
export const ApiEndpointConfigInsertSchema =
  createInsertSchema(apiEndpointConfigs);

/** Inferred types */
export type ApiEndpointConfigSelect = z.infer<
  typeof ApiEndpointConfigSelectSchema
>;
export type ApiEndpointConfigInsert = z.infer<
  typeof ApiEndpointConfigInsertSchema
>;

// ── RBAC IAM engine (#598) ───────────────────────────────────────────

/** Zod schema for a `permission_policies` row returned by SELECT. */
export const PolicySelectSchema = createSelectSchema(permissionPolicies);
/** Zod schema for inserting into `permission_policies`. */
export const PolicyInsertSchema = createInsertSchema(permissionPolicies);
export type PolicySelect = z.infer<typeof PolicySelectSchema>;
export type PolicyInsert = z.infer<typeof PolicyInsertSchema>;

/** Zod schema for a `permission_statements` row returned by SELECT. */
export const PermissionStatementSelectSchema =
  createSelectSchema(permissionStatements);
/** Zod schema for inserting into `permission_statements`. */
export const PermissionStatementInsertSchema =
  createInsertSchema(permissionStatements);
export type PermissionStatementSelect = z.infer<
  typeof PermissionStatementSelectSchema
>;
export type PermissionStatementInsert = z.infer<
  typeof PermissionStatementInsertSchema
>;

/** Zod schema for a `policy_attachments` row returned by SELECT. */
export const PolicyAttachmentSelectSchema =
  createSelectSchema(policyAttachments);
/** Zod schema for inserting into `policy_attachments`. */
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
/** Zod schema for inserting into `permission_grants`. */
export const PermissionGrantInsertSchema = createInsertSchema(permissionGrants);
export type PermissionGrantSelect = z.infer<typeof PermissionGrantSelectSchema>;
export type PermissionGrantInsert = z.infer<typeof PermissionGrantInsertSchema>;

/** Zod schema for a `roles` row returned by SELECT. */
export const RoleSelectSchema = createSelectSchema(roles);
/** Zod schema for inserting into `roles`. */
export const RoleInsertSchema = createInsertSchema(roles);
export type RoleSelect = z.infer<typeof RoleSelectSchema>;
export type RoleInsert = z.infer<typeof RoleInsertSchema>;

/** Zod schema for a `user_role` row returned by SELECT (#620). */
export const UserRoleSelectSchema = createSelectSchema(userRole);
/** Zod schema for inserting into `user_role`. */
export const UserRoleInsertSchema = createInsertSchema(userRole);
export type UserRoleSelect = z.infer<typeof UserRoleSelectSchema>;
export type UserRoleInsert = z.infer<typeof UserRoleInsertSchema>;

// ── Groups + membership (#622) ──────────────────────────────────────

/** Zod schema for a `groups` row returned by SELECT (#622). */
export const GroupSelectSchema = createSelectSchema(groups);
/** Zod schema for inserting into `groups`. */
export const GroupInsertSchema = createInsertSchema(groups);
export type GroupSelect = z.infer<typeof GroupSelectSchema>;
export type GroupInsert = z.infer<typeof GroupInsertSchema>;

/** Zod schema for a `user_group` row returned by SELECT (#622). */
export const UserGroupSelectSchema = createSelectSchema(userGroup);
/** Zod schema for inserting into `user_group`. */
export const UserGroupInsertSchema = createInsertSchema(userGroup);
export type UserGroupSelect = z.infer<typeof UserGroupSelectSchema>;
export type UserGroupInsert = z.infer<typeof UserGroupInsertSchema>;

// ── Units (#1349) ────────────────────────────────────────────────────

export const UnitSelectSchema = createSelectSchema(units);
export const UnitInsertSchema = createInsertSchema(units);
export type UnitSelect = z.infer<typeof UnitSelectSchema>;
export type UnitInsert = z.infer<typeof UnitInsertSchema>;
