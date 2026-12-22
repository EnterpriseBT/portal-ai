/**
 * Compile-time assertions that guarantee the Drizzle table schemas
 * (source of truth) stay in sync with the hand-written Zod model
 * schemas exported from `@portalai/core`.
 *
 * If a column is added/removed/changed in a Drizzle table but the
 * corresponding Zod model in core is not updated (or vice-versa),
 * TypeScript will produce a compile error here — failing CI before
 * the mismatch can reach production.
 *
 * This file produces NO runtime code; it exists purely for the
 * type-checker.
 */

import type {
  User,
  Organization,
  OrganizationUser,
  ConnectorDefinition,
  ConnectorInstance,
  Job,
  ColumnDefinition,
  ConnectorEntity,
  FieldMapping,
  EntityRecord,
  EntityTag,
  EntityTagAssignment,
  Favorite,
  Policy,
  PermissionStatement,
  PolicyAttachment,
  PermissionGrant,
  Role,
  UserRole,
  Group,
  UserGroup,
  EntityGroup,
  EntityGroupMember,
  Core,
  Station,
  StationInstance,
  CuratedView,
  CuratedViewFieldMapping,
  StationView,
  Portal,
  PortalMessage,
  PortalResult,
  PinViewerSource,
  StationToolpack,
  OrganizationToolpack,
  PeriodSet,
  OrgUnit,
  OrganizationAiModel,
  OrganizationAiCredential,
  Tier,
  Usage,
  CommercialEvent,
  ToolUsageLedgerEntry,
  AuditLogEntry,
  Invitation,
  InvitationEmail,
} from "@portalai/core/models";
import type {
  UserSelect,
  OrganizationSelect,
  OrganizationUserSelect,
  ConnectorDefinitionSelect,
  ConnectorInstanceSelect,
  JobSelect,
  ColumnDefinitionSelect,
  ConnectorEntitySelect,
  FieldMappingSelect,
  EntityTagSelect,
  EntityTagAssignmentSelect,
  FavoriteSelect,
  PolicySelect,
  PermissionStatementSelect,
  PolicyAttachmentSelect,
  PermissionGrantSelect,
  RoleSelect,
  UserRoleSelect,
  GroupSelect,
  UserGroupSelect,
  EntityGroupSelect,
  EntityGroupMemberSelect,
  StationSelect,
  StationInstanceSelect,
  CuratedViewSelect,
  CuratedViewFieldMappingSelect,
  StationViewSelect,
  PortalSelect,
  PortalMessageSelect,
  PortalResultSelect,
  PinViewerSourceSelect,
  PeriodSetSelect,
  UnitSelect,
  StationToolpackSelect,
  OrganizationToolpackSelect,
  OrganizationAiModelSelect,
  OrganizationAiCredentialSelect,
  TierSelect,
  UsageSelect,
  CommercialEventSelect,
  ToolUsageLedgerSelect,
  AuditLogSelect,
  InvitationSelect,
  InvitationEmailSelect,
} from "./zod.js";
import type { InferSelectModel } from "drizzle-orm";
import type { EntityRecordHydrated } from "../repositories/entity-records.repository.js";
import type { users } from "./users.table.js";
import type { organizations } from "./organizations.table.js";
import type { organizationUsers } from "./organization-users.table.js";
import type { connectorDefinitions } from "./connector-definitions.table.js";
import type { connectorInstances } from "./connector-instances.table.js";
import type { jobs } from "./jobs.table.js";
import type { columnDefinitions } from "./column-definitions.table.js";
import type { connectorEntities } from "./connector-entities.table.js";
import type { fieldMappings } from "./field-mappings.table.js";
import type { entityTags } from "./entity-tags.table.js";
import type { entityTagAssignments } from "./entity-tag-assignments.table.js";
import type { favorites } from "./favorites.table.js";
import type { permissionPolicies } from "./permission-policies.table.js";
import type { permissionStatements } from "./permission-statements.table.js";
import type { policyAttachments } from "./policy-attachments.table.js";
import type { permissionGrants } from "./permission-grants.table.js";
import type { roles } from "./roles.table.js";
import type { groups } from "./groups.table.js";
import type { userGroup } from "./user-group.table.js";
import type { userRole } from "./user-role.table.js";
import type { entityGroups } from "./entity-groups.table.js";
import type { entityGroupMembers } from "./entity-group-members.table.js";
import type { stations } from "./stations.table.js";
import type { stationInstances } from "./station-instances.table.js";
import type { curatedViews } from "./curated-views.table.js";
import type { curatedViewFieldMappings } from "./curated-view-field-mappings.table.js";
import type { stationViews } from "./station-views.table.js";
import type { portals } from "./portals.table.js";
import type { portalMessages } from "./portal-messages.table.js";
import type { portalResults } from "./portal-results.table.js";
import type { pinViewerSources } from "./pin-viewer-sources.table.js";
import type { stationToolpacks } from "./station-toolpacks.table.js";
import type { organizationToolpacks } from "./organization-toolpacks.table.js";
import type { organizationAiModels } from "./organization-ai-models.table.js";
import type { organizationAiCredentials } from "./organization-ai-credentials.table.js";
import type { periodSets } from "./period-sets.table.js";
import type { units } from "./units.table.js";
import type { connectorInstanceLayoutPlans } from "./connector-instance-layout-plans.table.js";
import type { wideTableColumns } from "./wide-table-columns.table.js";
import type { mapDissolveGeometries } from "./map-dissolve-geometries.table.js";
import type { apiEndpointConfigs } from "./api-endpoint-configs.table.js";
import type { tiers } from "./tiers.table.js";
import type { usage } from "./usage.table.js";
import type { commercialEvents } from "./commercial-events.table.js";
import type { toolUsageLedger } from "./tool-usage-ledger.table.js";
import type { auditLog } from "./audit-log.table.js";
import type { invitations } from "./invitations.table.js";
import type { invitationEmails } from "./invitation-emails.table.js";
import type { InterpretationTrace, LayoutPlan } from "@portalai/core/contracts";
import type {
  ConnectorInstanceLayoutPlanSelect,
  WideTableColumnSelect,
  MapDissolveGeometrySelect,
  ApiEndpointConfigSelect,
} from "./zod.js";

// ── Helpers ─────────────────────────────────────────────────────────

/**
 * Evaluates to `true` if A is assignable to B, otherwise `never`.
 * Use in both directions for structural equality.
 */
type IsAssignable<A, B> = A extends B ? true : never;

// ── User ────────────────────────────────────────────────────

// Drizzle select row → core Zod model (every DB row must satisfy the model)
type _DrizzleToModel = IsAssignable<UserSelect, User>;
const _drizzleToModel: _DrizzleToModel = true;

// Core Zod model → Drizzle select row (every model value must be a valid row)
type _ModelToDrizzle = IsAssignable<User, UserSelect>;
const _modelToDrizzle: _ModelToDrizzle = true;

// Also verify the raw InferSelectModel matches
type _InferredRow = InferSelectModel<typeof users>;
type _InferredToModel = IsAssignable<_InferredRow, User>;
const _inferredToModel: _InferredToModel = true;

// ── Organization ────────────────────────────────────────────────

// Drizzle select row → core Zod model (every DB row must satisfy the model)
type _OrgDrizzleToModel = IsAssignable<OrganizationSelect, Organization>;
const _orgDrizzleToModel: _OrgDrizzleToModel = true;

// Core Zod model → Drizzle select row (every model value must be a valid row)
type _OrgModelToDrizzle = IsAssignable<Organization, OrganizationSelect>;
const _orgModelToDrizzle: _OrgModelToDrizzle = true;

// Also verify the raw InferSelectModel matches
type _OrgInferredRow = InferSelectModel<typeof organizations>;
type _OrgInferredToModel = IsAssignable<_OrgInferredRow, Organization>;
const _orgInferredToModel: _OrgInferredToModel = true;

// ── Tier ─────────────────────────────────────────────────────────

// Drizzle select row → core Zod model (every DB row must satisfy the model)
type _TierDrizzleToModel = IsAssignable<TierSelect, Tier>;
const _tierDrizzleToModel: _TierDrizzleToModel = true;

// Core Zod model → Drizzle select row (every model value must be a valid row)
type _TierModelToDrizzle = IsAssignable<Tier, TierSelect>;
const _tierModelToDrizzle: _TierModelToDrizzle = true;

// Also verify the raw InferSelectModel matches
type _TierInferredRow = InferSelectModel<typeof tiers>;
type _TierInferredToModel = IsAssignable<_TierInferredRow, Tier>;
const _tierInferredToModel: _TierInferredToModel = true;

// ── Usage ────────────────────────────────────────────────────────

// Drizzle select row → core Zod model (every DB row must satisfy the model)
type _UsageDrizzleToModel = IsAssignable<UsageSelect, Usage>;
const _usageDrizzleToModel: _UsageDrizzleToModel = true;

// Core Zod model → Drizzle select row (every model value must be a valid row)
type _UsageModelToDrizzle = IsAssignable<Usage, UsageSelect>;
const _usageModelToDrizzle: _UsageModelToDrizzle = true;

// Also verify the raw InferSelectModel matches
type _UsageInferredRow = InferSelectModel<typeof usage>;
type _UsageInferredToModel = IsAssignable<_UsageInferredRow, Usage>;
const _usageInferredToModel: _UsageInferredToModel = true;

// ── CommercialEvent ──────────────────────────────────────────────

// Drizzle select row → core Zod model (every DB row must satisfy the model)
type _CommEvtDrizzleToModel = IsAssignable<
  CommercialEventSelect,
  CommercialEvent
>;
const _commEvtDrizzleToModel: _CommEvtDrizzleToModel = true;

// Core Zod model → Drizzle select row (every model value must be a valid row)
type _CommEvtModelToDrizzle = IsAssignable<
  CommercialEvent,
  CommercialEventSelect
>;
const _commEvtModelToDrizzle: _CommEvtModelToDrizzle = true;

// Also verify the raw InferSelectModel matches
type _CommEvtInferredRow = InferSelectModel<typeof commercialEvents>;
type _CommEvtInferredToModel = IsAssignable<
  _CommEvtInferredRow,
  CommercialEvent
>;
const _commEvtInferredToModel: _CommEvtInferredToModel = true;

// ── ToolUsageLedgerEntry ─────────────────────────────────────────

// Drizzle select row → core Zod model (every DB row must satisfy the model)
type _LedgerDrizzleToModel = IsAssignable<
  ToolUsageLedgerSelect,
  ToolUsageLedgerEntry
>;
const _ledgerDrizzleToModel: _LedgerDrizzleToModel = true;

// Core Zod model → Drizzle select row (every model value must be a valid row)
type _LedgerModelToDrizzle = IsAssignable<
  ToolUsageLedgerEntry,
  ToolUsageLedgerSelect
>;
const _ledgerModelToDrizzle: _LedgerModelToDrizzle = true;

// Also verify the raw InferSelectModel matches
type _LedgerInferredRow = InferSelectModel<typeof toolUsageLedger>;
type _LedgerInferredToModel = IsAssignable<
  _LedgerInferredRow,
  ToolUsageLedgerEntry
>;
const _ledgerInferredToModel: _LedgerInferredToModel = true;

// ── AuditLogEntry ────────────────────────────────────────────────

// Drizzle select row → core Zod model (every DB row must satisfy the model)
type _AuditDrizzleToModel = IsAssignable<AuditLogSelect, AuditLogEntry>;
const _auditDrizzleToModel: _AuditDrizzleToModel = true;

// Core Zod model → Drizzle select row (every model value must be a valid row)
type _AuditModelToDrizzle = IsAssignable<AuditLogEntry, AuditLogSelect>;
const _auditModelToDrizzle: _AuditModelToDrizzle = true;

// Also verify the raw InferSelectModel matches
type _AuditInferredRow = InferSelectModel<typeof auditLog>;
type _AuditInferredToModel = IsAssignable<_AuditInferredRow, AuditLogEntry>;
const _auditInferredToModel: _AuditInferredToModel = true;

// ── Invitation ───────────────────────────────────────────────────

// Drizzle select row → core Zod model (every DB row must satisfy the model)
type _InvitationDrizzleToModel = IsAssignable<InvitationSelect, Invitation>;
const _invitationDrizzleToModel: _InvitationDrizzleToModel = true;

// Core Zod model → Drizzle select row (every model value must be a valid row)
type _InvitationModelToDrizzle = IsAssignable<Invitation, InvitationSelect>;
const _invitationModelToDrizzle: _InvitationModelToDrizzle = true;

// Also verify the raw InferSelectModel matches
type _InvitationInferredRow = InferSelectModel<typeof invitations>;
type _InvitationInferredToModel = IsAssignable<
  _InvitationInferredRow,
  Invitation
>;
const _invitationInferredToModel: _InvitationInferredToModel = true;

// ── InvitationEmail (#1184) ──────────────────────────────────────

type _InvitationEmailDrizzleToModel = IsAssignable<
  InvitationEmailSelect,
  InvitationEmail
>;
const _invitationEmailDrizzleToModel: _InvitationEmailDrizzleToModel = true;

type _InvitationEmailModelToDrizzle = IsAssignable<
  InvitationEmail,
  InvitationEmailSelect
>;
const _invitationEmailModelToDrizzle: _InvitationEmailModelToDrizzle = true;

type _InvitationEmailInferredRow = InferSelectModel<typeof invitationEmails>;
type _InvitationEmailInferredToModel = IsAssignable<
  _InvitationEmailInferredRow,
  InvitationEmail
>;
const _invitationEmailInferredToModel: _InvitationEmailInferredToModel = true;

// ── OrganizationUser ─────────────────────────────────────────────

// Drizzle select row → core Zod model (every DB row must satisfy the model)
type _OrgUserDrizzleToModel = IsAssignable<
  OrganizationUserSelect,
  OrganizationUser
>;
const _orgUserDrizzleToModel: _OrgUserDrizzleToModel = true;

// Core Zod model → Drizzle select row (every model value must be a valid row)
type _OrgUserModelToDrizzle = IsAssignable<
  OrganizationUser,
  OrganizationUserSelect
>;
const _orgUserModelToDrizzle: _OrgUserModelToDrizzle = true;

// Also verify the raw InferSelectModel matches
type _OrgUserInferredRow = InferSelectModel<typeof organizationUsers>;
type _OrgUserInferredToModel = IsAssignable<
  _OrgUserInferredRow,
  OrganizationUser
>;
const _orgUserInferredToModel: _OrgUserInferredToModel = true;

// ── Base Model ──────────────────────────────────────────────────────

// Ensure the base audit fields in the Drizzle row satisfy Core.
// We pick only the base keys to avoid failing on entity-specific columns.
type BaseKeys = keyof Core;
type DrizzleBaseFields = Pick<UserSelect, BaseKeys>;

type _DrizzleBaseToModel = IsAssignable<DrizzleBaseFields, Core>;
const _drizzleBaseToModel: _DrizzleBaseToModel = true;

type _ModelToBase = IsAssignable<Core, DrizzleBaseFields>;
const _modelToBase: _ModelToBase = true;

// ── ConnectorDefinition ─────────────────────────────────────────

// Drizzle select row → core Zod model (every DB row must satisfy the model)
type _ConnDefDrizzleToModel = IsAssignable<
  ConnectorDefinitionSelect,
  ConnectorDefinition
>;
const _connDefDrizzleToModel: _ConnDefDrizzleToModel = true;

// Core Zod model → Drizzle select row (every model value must be a valid row)
// Core Zod model → Drizzle select row (every model value must be a valid row)
type _ConnDefModelToDrizzle = IsAssignable<
  ConnectorDefinition,
  ConnectorDefinitionSelect
>;
const _connDefModelToDrizzle: _ConnDefModelToDrizzle = true;

// Also verify the raw InferSelectModel matches
type _ConnDefInferredRow = InferSelectModel<typeof connectorDefinitions>;
type _ConnDefInferredToModel = IsAssignable<
  _ConnDefInferredRow,
  ConnectorDefinition
>;
const _connDefInferredToModel: _ConnDefInferredToModel = true;

// ── ConnectorInstance ──────────────────────────────────────────────

// Drizzle select row → core Zod model (every DB row must satisfy the model)
type _ConnInstDrizzleToModel = IsAssignable<
  ConnectorInstanceSelect,
  ConnectorInstance
>;
const _connInstDrizzleToModel: _ConnInstDrizzleToModel = true;

// Core Zod model → Drizzle select row (every model value must be a valid row)
// Omit enabledCapabilityFlags and lastSyncTruncation (#1164) because
// drizzle-zod widens jsonb to a JSON union type that our specific object
// shapes are not directly assignable to.
type _ConnInstModelToDrizzle = IsAssignable<
  Omit<ConnectorInstance, "enabledCapabilityFlags" | "lastSyncTruncation">,
  Omit<ConnectorInstanceSelect, "enabledCapabilityFlags" | "lastSyncTruncation">
>;
const _connInstModelToDrizzle: _ConnInstModelToDrizzle = true;

// Also verify the raw InferSelectModel matches
type _ConnInstInferredRow = InferSelectModel<typeof connectorInstances>;
type _ConnInstInferredToModel = IsAssignable<
  _ConnInstInferredRow,
  ConnectorInstance
>;
const _connInstInferredToModel: _ConnInstInferredToModel = true;

// ── Job ─────────────────────────────────────────────────────────────

// Drizzle select row → core Zod model (every DB row must satisfy the model)
type _JobDrizzleToModel = IsAssignable<JobSelect, Job>;
const _jobDrizzleToModel: _JobDrizzleToModel = true;

// Core Zod model → Drizzle select row (every model value must be a valid row)
type _JobModelToDrizzle = IsAssignable<Job, JobSelect>;
const _jobModelToDrizzle: _JobModelToDrizzle = true;

// Also verify the raw InferSelectModel matches
type _JobInferredRow = InferSelectModel<typeof jobs>;
type _JobInferredToModel = IsAssignable<_JobInferredRow, Job>;
const _jobInferredToModel: _JobInferredToModel = true;

// ── ColumnDefinition ─────────────────────────────────────────────

// Drizzle select row → core Zod model (every DB row must satisfy the model)
type _ColDefDrizzleToModel = IsAssignable<
  ColumnDefinitionSelect,
  ColumnDefinition
>;
const _colDefDrizzleToModel: _ColDefDrizzleToModel = true;

// Core Zod model → Drizzle select row (every model value must be a valid row)
type _ColDefModelToDrizzle = IsAssignable<
  ColumnDefinition,
  ColumnDefinitionSelect
>;
const _colDefModelToDrizzle: _ColDefModelToDrizzle = true;

// Also verify the raw InferSelectModel matches
type _ColDefInferredRow = InferSelectModel<typeof columnDefinitions>;
type _ColDefInferredToModel = IsAssignable<
  _ColDefInferredRow,
  ColumnDefinition
>;
const _colDefInferredToModel: _ColDefInferredToModel = true;

// ── ConnectorEntity ──────────────────────────────────────────────

// Drizzle select row → core Zod model (every DB row must satisfy the model)
type _ConnEntDrizzleToModel = IsAssignable<
  ConnectorEntitySelect,
  ConnectorEntity
>;
const _connEntDrizzleToModel: _ConnEntDrizzleToModel = true;

// Core Zod model → Drizzle select row (every model value must be a valid row)
type _ConnEntModelToDrizzle = IsAssignable<
  ConnectorEntity,
  ConnectorEntitySelect
>;
const _connEntModelToDrizzle: _ConnEntModelToDrizzle = true;

// Also verify the raw InferSelectModel matches
type _ConnEntInferredRow = InferSelectModel<typeof connectorEntities>;
type _ConnEntInferredToModel = IsAssignable<
  _ConnEntInferredRow,
  ConnectorEntity
>;
const _connEntInferredToModel: _ConnEntInferredToModel = true;

// ── FieldMapping ─────────────────────────────────────────────────

// Drizzle select row → core Zod model (every DB row must satisfy the model)
type _FieldMapDrizzleToModel = IsAssignable<FieldMappingSelect, FieldMapping>;
const _fieldMapDrizzleToModel: _FieldMapDrizzleToModel = true;

// Core Zod model → Drizzle select row (every model value must be a valid row)
// Omit enumValues because drizzle-zod widens jsonb to a JSON union type
// that string[] is not directly assignable to.
type _FieldMapModelToDrizzle = IsAssignable<
  Omit<FieldMapping, "enumValues">,
  Omit<FieldMappingSelect, "enumValues">
>;
const _fieldMapModelToDrizzle: _FieldMapModelToDrizzle = true;

// Also verify the raw InferSelectModel matches
type _FieldMapInferredRow = InferSelectModel<typeof fieldMappings>;
type _FieldMapInferredToModel = IsAssignable<
  _FieldMapInferredRow,
  FieldMapping
>;
const _fieldMapInferredToModel: _FieldMapInferredToModel = true;

// ── EntityRecord ────────────────────────────────────────────────────
//
// Phase 2 slice 6 dropped `entity_records.normalized_data`, so the
// Drizzle inferred select type no longer carries `normalizedData`. The
// repository's read path returns `EntityRecordHydrated`, which is the
// inferred type plus `normalizedData` rebuilt from the wide table via
// the cache's projection. Assignability is anchored on the hydrated
// type so the API contract (`EntityRecord` from `@portalai/core`) stays
// satisfied end-to-end.

// Drizzle select row + hydrated normalizedData → core Zod model.
type _EntRecHydratedToModel = IsAssignable<EntityRecordHydrated, EntityRecord>;
const _entRecHydratedToModel: _EntRecHydratedToModel = true;

// Core Zod model → hydrated repo shape.
// Omit validationErrors because drizzle-zod widens jsonb to a JSON union
// type that the specific object array shape is not directly assignable to.
type _EntRecModelToHydrated = IsAssignable<
  Omit<EntityRecord, "validationErrors">,
  Omit<EntityRecordHydrated, "validationErrors">
>;
const _entRecModelToHydrated: _EntRecModelToHydrated = true;

// ── EntityTag ────────────────────────────────────────────────────────

// Drizzle select row → core Zod model (every DB row must satisfy the model)
type _EntTagDrizzleToModel = IsAssignable<EntityTagSelect, EntityTag>;
const _entTagDrizzleToModel: _EntTagDrizzleToModel = true;

// Core Zod model → Drizzle select row (every model value must be a valid row)
type _EntTagModelToDrizzle = IsAssignable<EntityTag, EntityTagSelect>;
const _entTagModelToDrizzle: _EntTagModelToDrizzle = true;

// Also verify the raw InferSelectModel matches
type _EntTagInferredRow = InferSelectModel<typeof entityTags>;
type _EntTagInferredToModel = IsAssignable<_EntTagInferredRow, EntityTag>;
const _entTagInferredToModel: _EntTagInferredToModel = true;

// ── EntityTagAssignment ──────────────────────────────────────────────

// Drizzle select row → core Zod model (every DB row must satisfy the model)
type _EntTagAssignDrizzleToModel = IsAssignable<
  EntityTagAssignmentSelect,
  EntityTagAssignment
>;
const _entTagAssignDrizzleToModel: _EntTagAssignDrizzleToModel = true;

// Core Zod model → Drizzle select row (every model value must be a valid row)
type _EntTagAssignModelToDrizzle = IsAssignable<
  EntityTagAssignment,
  EntityTagAssignmentSelect
>;
const _entTagAssignModelToDrizzle: _EntTagAssignModelToDrizzle = true;

// Also verify the raw InferSelectModel matches
type _EntTagAssignInferredRow = InferSelectModel<typeof entityTagAssignments>;
type _EntTagAssignInferredToModel = IsAssignable<
  _EntTagAssignInferredRow,
  EntityTagAssignment
>;
const _entTagAssignInferredToModel: _EntTagAssignInferredToModel = true;

// ── Favorite (#1072) ────────────────────────────────────────────────

type _FavoriteDrizzleToModel = IsAssignable<FavoriteSelect, Favorite>;
const _favoriteDrizzleToModel: _FavoriteDrizzleToModel = true;
type _FavoriteModelToDrizzle = IsAssignable<Favorite, FavoriteSelect>;
const _favoriteModelToDrizzle: _FavoriteModelToDrizzle = true;
type _FavoriteInferredRow = InferSelectModel<typeof favorites>;
type _FavoriteInferredToModel = IsAssignable<_FavoriteInferredRow, Favorite>;
const _favoriteInferredToModel: _FavoriteInferredToModel = true;

// ── EntityGroup ─────────────────────────────────────────────────────

// Drizzle select row → core Zod model (every DB row must satisfy the model)
type _EntGrpDrizzleToModel = IsAssignable<EntityGroupSelect, EntityGroup>;
const _entGrpDrizzleToModel: _EntGrpDrizzleToModel = true;

// Core Zod model → Drizzle select row (every model value must be a valid row)
type _EntGrpModelToDrizzle = IsAssignable<EntityGroup, EntityGroupSelect>;
const _entGrpModelToDrizzle: _EntGrpModelToDrizzle = true;

// Also verify the raw InferSelectModel matches
type _EntGrpInferredRow = InferSelectModel<typeof entityGroups>;
type _EntGrpInferredToModel = IsAssignable<_EntGrpInferredRow, EntityGroup>;
const _entGrpInferredToModel: _EntGrpInferredToModel = true;

// ── EntityGroupMember ───────────────────────────────────────────────

// Drizzle select row → core Zod model (every DB row must satisfy the model)
type _EntGrpMemDrizzleToModel = IsAssignable<
  EntityGroupMemberSelect,
  EntityGroupMember
>;
const _entGrpMemDrizzleToModel: _EntGrpMemDrizzleToModel = true;

// Core Zod model → Drizzle select row (every model value must be a valid row)
type _EntGrpMemModelToDrizzle = IsAssignable<
  EntityGroupMember,
  EntityGroupMemberSelect
>;
const _entGrpMemModelToDrizzle: _EntGrpMemModelToDrizzle = true;

// Also verify the raw InferSelectModel matches
type _EntGrpMemInferredRow = InferSelectModel<typeof entityGroupMembers>;
type _EntGrpMemInferredToModel = IsAssignable<
  _EntGrpMemInferredRow,
  EntityGroupMember
>;
const _entGrpMemInferredToModel: _EntGrpMemInferredToModel = true;

// ── Station ───────────────────────────────────────────────────────────

type _StaDrizzleToModel = IsAssignable<StationSelect, Station>;
const _staDrizzleToModel: _StaDrizzleToModel = true;

type _StaModelToDrizzle = IsAssignable<Station, StationSelect>;
const _staModelToDrizzle: _StaModelToDrizzle = true;

type _StaInferredRow = InferSelectModel<typeof stations>;
type _StaInferredToModel = IsAssignable<_StaInferredRow, Station>;
const _staInferredToModel: _StaInferredToModel = true;

// ── StationInstance ───────────────────────────────────────────────────

type _StaInstDrizzleToModel = IsAssignable<
  StationInstanceSelect,
  StationInstance
>;
const _staInstDrizzleToModel: _StaInstDrizzleToModel = true;

type _StaInstModelToDrizzle = IsAssignable<
  StationInstance,
  StationInstanceSelect
>;
const _staInstModelToDrizzle: _StaInstModelToDrizzle = true;

type _StaInstInferredRow = InferSelectModel<typeof stationInstances>;
type _StaInstInferredToModel = IsAssignable<
  _StaInstInferredRow,
  StationInstance
>;
const _staInstInferredToModel: _StaInstInferredToModel = true;

// ── CuratedView ───────────────────────────────────────────────────────

type _CurViewDrizzleToModel = IsAssignable<CuratedViewSelect, CuratedView>;
const _curViewDrizzleToModel: _CurViewDrizzleToModel = true;

type _CurViewModelToDrizzle = IsAssignable<CuratedView, CuratedViewSelect>;
const _curViewModelToDrizzle: _CurViewModelToDrizzle = true;

type _CurViewInferredRow = InferSelectModel<typeof curatedViews>;
type _CurViewInferredToModel = IsAssignable<_CurViewInferredRow, CuratedView>;
const _curViewInferredToModel: _CurViewInferredToModel = true;

// ── CuratedViewFieldMapping ───────────────────────────────────────────

type _CurViewFmDrizzleToModel = IsAssignable<
  CuratedViewFieldMappingSelect,
  CuratedViewFieldMapping
>;
const _curViewFmDrizzleToModel: _CurViewFmDrizzleToModel = true;

type _CurViewFmModelToDrizzle = IsAssignable<
  CuratedViewFieldMapping,
  CuratedViewFieldMappingSelect
>;
const _curViewFmModelToDrizzle: _CurViewFmModelToDrizzle = true;

type _CurViewFmInferredRow = InferSelectModel<typeof curatedViewFieldMappings>;
type _CurViewFmInferredToModel = IsAssignable<
  _CurViewFmInferredRow,
  CuratedViewFieldMapping
>;
const _curViewFmInferredToModel: _CurViewFmInferredToModel = true;

// ── StationView ───────────────────────────────────────────────────────

type _StaViewDrizzleToModel = IsAssignable<StationViewSelect, StationView>;
const _staViewDrizzleToModel: _StaViewDrizzleToModel = true;

type _StaViewModelToDrizzle = IsAssignable<StationView, StationViewSelect>;
const _staViewModelToDrizzle: _StaViewModelToDrizzle = true;

type _StaViewInferredRow = InferSelectModel<typeof stationViews>;
type _StaViewInferredToModel = IsAssignable<_StaViewInferredRow, StationView>;
const _staViewInferredToModel: _StaViewInferredToModel = true;

// ── StationToolpack ───────────────────────────────────────────────────

type _StaToolpackDrizzleToModel = IsAssignable<
  StationToolpackSelect,
  StationToolpack
>;
const _staToolpackDrizzleToModel: _StaToolpackDrizzleToModel = true;

type _StaToolpackInferredRow = InferSelectModel<typeof stationToolpacks>;
type _StaToolpackInferredToModel = IsAssignable<
  _StaToolpackInferredRow,
  StationToolpack
>;
const _staToolpackInferredToModel: _StaToolpackInferredToModel = true;

// ── OrganizationToolpack ──────────────────────────────────────────────
//
// drizzle-zod widens jsonb columns to a generic JSON union, and the
// `auth_headers` column is an opaque encrypted text blob at the
// table layer but a `Record<string, string> | null` plaintext map at
// the model layer (the repository decrypts on read). Skip these
// columns on the drizzle→model assignability check; the inferred-row
// check (which uses `$type<>()` annotations / the model schema)
// catches drift on the structured columns.

type _OrgToolpackOpaqueCols =
  | "endpoints"
  | "authHeaders"
  | "signingSecret"
  | "tools"
  | "metadata";

type _OrgToolpackDrizzleToModel = IsAssignable<
  Omit<OrganizationToolpackSelect, _OrgToolpackOpaqueCols>,
  Omit<OrganizationToolpack, _OrgToolpackOpaqueCols>
>;
const _orgToolpackDrizzleToModel: _OrgToolpackDrizzleToModel = true;

type _OrgToolpackInferredRow = InferSelectModel<typeof organizationToolpacks>;
type _OrgToolpackInferredToModel = IsAssignable<
  Omit<_OrgToolpackInferredRow, _OrgToolpackOpaqueCols>,
  Omit<OrganizationToolpack, _OrgToolpackOpaqueCols>
>;
const _orgToolpackInferredToModel: _OrgToolpackInferredToModel = true;

// ── OrganizationAiModel ───────────────────────────────────────────────
//
// drizzle-zod reads `role` and `account` as plain text; core narrows them to
// its enums. The inferred-row check (which honours `$type<>()`) holds them,
// and the drizzle-zod checks cover the rest of the row.

type _OrgAiModelNarrowedCols = "role" | "account";

type _OrgAiModelDrizzleToModel = IsAssignable<
  Omit<OrganizationAiModelSelect, _OrgAiModelNarrowedCols>,
  Omit<OrganizationAiModel, _OrgAiModelNarrowedCols>
>;
const _orgAiModelDrizzleToModel: _OrgAiModelDrizzleToModel = true;

type _OrgAiModelModelToDrizzle = IsAssignable<
  OrganizationAiModel,
  OrganizationAiModelSelect
>;
const _orgAiModelModelToDrizzle: _OrgAiModelModelToDrizzle = true;

type _OrgAiModelInferredRow = InferSelectModel<typeof organizationAiModels>;
type _OrgAiModelInferredToModel = IsAssignable<
  _OrgAiModelInferredRow,
  OrganizationAiModel
>;
const _orgAiModelInferredToModel: _OrgAiModelInferredToModel = true;

// ── OrganizationAiCredential (#1181) ──────────────────────────────────
//
// `secrets` is the encrypted blob, which the model omits on purpose (only
// the repository reads it). drizzle-zod reads the narrowed text columns as
// plain strings; the inferred-row check honours their `$type<>()`.

type _OrgAiCredNarrowedCols = "provider" | "status" | "rejectedReason";

type _OrgAiCredDrizzleToModel = IsAssignable<
  Omit<OrganizationAiCredentialSelect, _OrgAiCredNarrowedCols | "secrets">,
  Omit<OrganizationAiCredential, _OrgAiCredNarrowedCols>
>;
const _orgAiCredDrizzleToModel: _OrgAiCredDrizzleToModel = true;

type _OrgAiCredModelToDrizzle = IsAssignable<
  OrganizationAiCredential,
  Omit<OrganizationAiCredentialSelect, "secrets">
>;
const _orgAiCredModelToDrizzle: _OrgAiCredModelToDrizzle = true;

type _OrgAiCredInferredRow = InferSelectModel<typeof organizationAiCredentials>;
type _OrgAiCredInferredToModel = IsAssignable<
  Omit<_OrgAiCredInferredRow, "secrets">,
  OrganizationAiCredential
>;
const _orgAiCredInferredToModel: _OrgAiCredInferredToModel = true;

// ── PeriodSet (#1350) ─────────────────────────────────────────────────

type _PeriodSetDrizzleToModel = IsAssignable<PeriodSetSelect, PeriodSet>;
const _periodSetDrizzleToModel: _PeriodSetDrizzleToModel = true;

type _PeriodSetModelToDrizzle = IsAssignable<PeriodSet, PeriodSetSelect>;
const _periodSetModelToDrizzle: _PeriodSetModelToDrizzle = true;

type _PeriodSetInferredRow = InferSelectModel<typeof periodSets>;
type _PeriodSetInferredToModel = IsAssignable<_PeriodSetInferredRow, PeriodSet>;
const _periodSetInferredToModel: _PeriodSetInferredToModel = true;

// ── OrgUnit (#1349) ──────────────────────────────────────────────────

type _UnitDrizzleToModel = IsAssignable<UnitSelect, OrgUnit>;
const _unitDrizzleToModel: _UnitDrizzleToModel = true;

type _UnitModelToDrizzle = IsAssignable<OrgUnit, UnitSelect>;
const _unitModelToDrizzle: _UnitModelToDrizzle = true;

type _UnitInferredRow = InferSelectModel<typeof units>;
type _UnitInferredToModel = IsAssignable<_UnitInferredRow, OrgUnit>;
const _unitInferredToModel: _UnitInferredToModel = true;

// ── Portal ────────────────────────────────────────────────────────────

type _PortalDrizzleToModel = IsAssignable<PortalSelect, Portal>;
const _portalDrizzleToModel: _PortalDrizzleToModel = true;

type _PortalModelToDrizzle = IsAssignable<Portal, PortalSelect>;
const _portalModelToDrizzle: _PortalModelToDrizzle = true;

type _PortalInferredRow = InferSelectModel<typeof portals>;
type _PortalInferredToModel = IsAssignable<_PortalInferredRow, Portal>;
const _portalInferredToModel: _PortalInferredToModel = true;

// ── PortalMessage ─────────────────────────────────────────────────────
//
// #1179: drizzle-zod widens the `model` jsonb column to a generic JSON union,
// and core makes it optional for messages stored before attribution. The
// inferred-row check (which honours `$type<>()`) holds it.
// #1407: `timeZone` is optional in core too (only a user message sent with a
// zone has one), so the model → drizzle check leaves it out as well.

type _PortalMsgDrizzleToModel = IsAssignable<
  Omit<PortalMessageSelect, "model">,
  Omit<PortalMessage, "model">
>;
const _portalMsgDrizzleToModel: _PortalMsgDrizzleToModel = true;

type _PortalMsgModelToDrizzle = IsAssignable<
  Omit<PortalMessage, "model" | "timeZone">,
  Omit<PortalMessageSelect, "model" | "timeZone">
>;
const _portalMsgModelToDrizzle: _PortalMsgModelToDrizzle = true;

type _PortalMsgInferredRow = InferSelectModel<typeof portalMessages>;
type _PortalMsgInferredToModel = IsAssignable<
  _PortalMsgInferredRow,
  PortalMessage
>;
const _portalMsgInferredToModel: _PortalMsgInferredToModel = true;

// ── PortalResult ──────────────────────────────────────────────────────

type _PortalResDrizzleToModel = IsAssignable<PortalResultSelect, PortalResult>;
const _portalResDrizzleToModel: _PortalResDrizzleToModel = true;

type _PortalResModelToDrizzle = IsAssignable<PortalResult, PortalResultSelect>;
const _portalResModelToDrizzle: _PortalResModelToDrizzle = true;

type _PortalResInferredRow = InferSelectModel<typeof portalResults>;
type _PortalResInferredToModel = IsAssignable<
  _PortalResInferredRow,
  PortalResult
>;
const _portalResInferredToModel: _PortalResInferredToModel = true;

// ── ConnectorInstanceLayoutPlan ──────────────────────────────────────
//
// No dedicated `@portalai/core` model — the table is a thin persistence
// wrapper around a `LayoutPlan` (owned by `@portalai/spreadsheet-parsing`).
// The guards below break the build if the table's JSONB column types drift
// from the parser module's exported types.

type _CilpInferredRow = InferSelectModel<typeof connectorInstanceLayoutPlans>;
// The `plan` column must round-trip with `LayoutPlan` from the parser module.
type _CilpPlanDrizzleToModel = IsAssignable<
  _CilpInferredRow["plan"],
  LayoutPlan
>;
const _cilpPlanDrizzleToModel: _CilpPlanDrizzleToModel = true;

type _CilpPlanModelToDrizzle = IsAssignable<
  LayoutPlan,
  _CilpInferredRow["plan"]
>;
const _cilpPlanModelToDrizzle: _CilpPlanModelToDrizzle = true;

// The `interpretationTrace` column must admit `InterpretationTrace | null`.
type _CilpTraceTypeGuard = IsAssignable<
  InterpretationTrace | null,
  _CilpInferredRow["interpretationTrace"]
>;
const _cilpTraceTypeGuard: _CilpTraceTypeGuard = true;

// Derived Zod select shape must also carry the same `plan` type — catches
// a drizzle-zod regression that widens the JSONB column to `unknown`.
type _CilpSelectPlanTypeGuard = IsAssignable<
  ConnectorInstanceLayoutPlanSelect["plan"],
  LayoutPlan
>;
const _cilpSelectPlanTypeGuard: _CilpSelectPlanTypeGuard = true;

// ── WideTableColumn ──────────────────────────────────────────────────
//
// API-internal metadata table — no domain model in `@portalai/core`.
// We only assert that the Drizzle inferred row matches the drizzle-zod
// derived select schema, in both directions.

type _WtcInferredRow = InferSelectModel<typeof wideTableColumns>;

type _WtcInferredToSelect = IsAssignable<
  _WtcInferredRow,
  WideTableColumnSelect
>;
const _wtcInferredToSelect: _WtcInferredToSelect = true;

type _WtcSelectToInferred = IsAssignable<
  WideTableColumnSelect,
  _WtcInferredRow
>;
const _wtcSelectToInferred: _WtcSelectToInferred = true;

// ── MapDissolveGeometry (#472) ───────────────────────────────────────
//
// API-internal derived catalog — no domain model in `@portalai/core`. The
// PostGIS `geom` column is added by migration DDL (not Drizzle), so it is
// absent from both the inferred row and the drizzle-zod select — the two stay
// in sync. Bidirectional assertion.

type _MdgInferredRow = InferSelectModel<typeof mapDissolveGeometries>;

type _MdgInferredToSelect = IsAssignable<
  _MdgInferredRow,
  MapDissolveGeometrySelect
>;
const _mdgInferredToSelect: _MdgInferredToSelect = true;

type _MdgSelectToInferred = IsAssignable<
  MapDissolveGeometrySelect,
  _MdgInferredRow
>;
const _mdgSelectToInferred: _MdgSelectToInferred = true;

// ── ApiEndpointConfig ────────────────────────────────────────────────
//
// API-internal table — no domain model in `@portalai/core`. Bidirectional
// assertions between the Drizzle inferred row and the drizzle-zod
// derived select schema.

type _AecInferredRow = InferSelectModel<typeof apiEndpointConfigs>;

type _AecInferredToSelect = IsAssignable<
  _AecInferredRow,
  ApiEndpointConfigSelect
>;
const _aecInferredToSelect: _AecInferredToSelect = true;

type _AecSelectToInferred = IsAssignable<
  ApiEndpointConfigSelect,
  _AecInferredRow
>;
const _aecSelectToInferred: _AecSelectToInferred = true;

// ── RBAC IAM engine (#598) ───────────────────────────────────────────

// Policy
type _PolicyDrizzleToModel = IsAssignable<PolicySelect, Policy>;
const _policyDrizzleToModel: _PolicyDrizzleToModel = true;
type _PolicyModelToDrizzle = IsAssignable<Policy, PolicySelect>;
const _policyModelToDrizzle: _PolicyModelToDrizzle = true;
type _PolicyInferredRow = InferSelectModel<typeof permissionPolicies>;
type _PolicyInferredToModel = IsAssignable<_PolicyInferredRow, Policy>;
const _policyInferredToModel: _PolicyInferredToModel = true;

// PermissionStatement
type _StmtDrizzleToModel = IsAssignable<
  PermissionStatementSelect,
  PermissionStatement
>;
const _stmtDrizzleToModel: _StmtDrizzleToModel = true;
type _StmtModelToDrizzle = IsAssignable<
  PermissionStatement,
  PermissionStatementSelect
>;
const _stmtModelToDrizzle: _StmtModelToDrizzle = true;
type _StmtInferredRow = InferSelectModel<typeof permissionStatements>;
type _StmtInferredToModel = IsAssignable<_StmtInferredRow, PermissionStatement>;
const _stmtInferredToModel: _StmtInferredToModel = true;

// PolicyAttachment
type _AttachDrizzleToModel = IsAssignable<
  PolicyAttachmentSelect,
  PolicyAttachment
>;
const _attachDrizzleToModel: _AttachDrizzleToModel = true;
type _AttachModelToDrizzle = IsAssignable<
  PolicyAttachment,
  PolicyAttachmentSelect
>;
const _attachModelToDrizzle: _AttachModelToDrizzle = true;
type _AttachInferredRow = InferSelectModel<typeof policyAttachments>;
type _AttachInferredToModel = IsAssignable<
  _AttachInferredRow,
  PolicyAttachment
>;
const _attachInferredToModel: _AttachInferredToModel = true;

// PermissionGrant (#621)
type _GrantDrizzleToModel = IsAssignable<
  PermissionGrantSelect,
  PermissionGrant
>;
const _grantDrizzleToModel: _GrantDrizzleToModel = true;
type _GrantModelToDrizzle = IsAssignable<
  PermissionGrant,
  PermissionGrantSelect
>;
const _grantModelToDrizzle: _GrantModelToDrizzle = true;
type _GrantInferredRow = InferSelectModel<typeof permissionGrants>;
type _GrantInferredToModel = IsAssignable<_GrantInferredRow, PermissionGrant>;
const _grantInferredToModel: _GrantInferredToModel = true;

// Role
type _RoleDrizzleToModel = IsAssignable<RoleSelect, Role>;
const _roleDrizzleToModel: _RoleDrizzleToModel = true;
type _RoleModelToDrizzle = IsAssignable<Role, RoleSelect>;
const _roleModelToDrizzle: _RoleModelToDrizzle = true;
type _RoleInferredRow = InferSelectModel<typeof roles>;
type _RoleInferredToModel = IsAssignable<_RoleInferredRow, Role>;
const _roleInferredToModel: _RoleInferredToModel = true;

// UserRole (#620)
type _UserRoleDrizzleToModel = IsAssignable<UserRoleSelect, UserRole>;
const _userRoleDrizzleToModel: _UserRoleDrizzleToModel = true;
type _UserRoleModelToDrizzle = IsAssignable<UserRole, UserRoleSelect>;
const _userRoleModelToDrizzle: _UserRoleModelToDrizzle = true;
type _UserRoleInferredRow = InferSelectModel<typeof userRole>;
type _UserRoleInferredToModel = IsAssignable<_UserRoleInferredRow, UserRole>;
const _userRoleInferredToModel: _UserRoleInferredToModel = true;

// Group (#622)
type _GroupDrizzleToModel = IsAssignable<GroupSelect, Group>;
const _groupDrizzleToModel: _GroupDrizzleToModel = true;
type _GroupModelToDrizzle = IsAssignable<Group, GroupSelect>;
const _groupModelToDrizzle: _GroupModelToDrizzle = true;
type _GroupInferredRow = InferSelectModel<typeof groups>;
type _GroupInferredToModel = IsAssignable<_GroupInferredRow, Group>;
const _groupInferredToModel: _GroupInferredToModel = true;

// UserGroup (#622)
type _UserGroupDrizzleToModel = IsAssignable<UserGroupSelect, UserGroup>;
const _userGroupDrizzleToModel: _UserGroupDrizzleToModel = true;
type _UserGroupModelToDrizzle = IsAssignable<UserGroup, UserGroupSelect>;
const _userGroupModelToDrizzle: _UserGroupModelToDrizzle = true;
type _UserGroupInferredRow = InferSelectModel<typeof userGroup>;
type _UserGroupInferredToModel = IsAssignable<_UserGroupInferredRow, UserGroup>;
const _userGroupInferredToModel: _UserGroupInferredToModel = true;

// ── PinViewerSource (#1248) ───────────────────────────────────────────

type _PinViewerSrcDrizzleToModel = IsAssignable<
  PinViewerSourceSelect,
  PinViewerSource
>;
const _pinViewerSrcDrizzleToModel: _PinViewerSrcDrizzleToModel = true;

type _PinViewerSrcModelToDrizzle = IsAssignable<
  PinViewerSource,
  PinViewerSourceSelect
>;
const _pinViewerSrcModelToDrizzle: _PinViewerSrcModelToDrizzle = true;

type _PinViewerSrcInferredRow = InferSelectModel<typeof pinViewerSources>;
type _PinViewerSrcInferredToModel = IsAssignable<
  _PinViewerSrcInferredRow,
  PinViewerSource
>;
const _pinViewerSrcInferredToModel: _PinViewerSrcInferredToModel = true;
