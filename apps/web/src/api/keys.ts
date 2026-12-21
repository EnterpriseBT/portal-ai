import type { TagTargetType } from "@portalai/core/models";
import type {
  AuditLogListRequestQuery,
  PeriodSetPeriodsQuery,
} from "@portalai/core/contracts";
import type { ColumnDefinitionListRequestQuery } from "@portalai/core/contracts";
import type { ConnectorDefinitionListRequestQuery } from "@portalai/core/contracts";
import type { ConnectorEntityListRequestQuery } from "@portalai/core/contracts";
import type { ConnectorInstanceListRequestQuery } from "@portalai/core/contracts";
import type { EntityRecordListRequestQuery } from "@portalai/core/contracts";
import type { FieldMappingListRequestQuery } from "@portalai/core/contracts";
import type { EntityGroupListRequestQuery } from "@portalai/core/contracts";
import type { EntityGroupMemberOverlapRequestQuery } from "@portalai/core/contracts";
import type { EntityGroupResolveRequestQuery } from "@portalai/core/contracts";
import type {
  EntityTagListRequestQuery,
  TaggedObjectListRequestQuery,
} from "@portalai/core/contracts";
import type { SearchRequestQuery } from "@portalai/core/contracts";
import type { CuratedViewListRequestQuery } from "@portalai/core/contracts";
import type { CuratedViewRecordsRequestQuery } from "@portalai/core/contracts";
import type { JobListRequestQuery } from "@portalai/core/contracts";
import type { UsageLedgerListRequestQuery } from "@portalai/core/contracts";
import type { StationListRequestQuery } from "@portalai/core/contracts";
import type { StationGetRequestQuery } from "@portalai/core/contracts";
import type { PortalListRequestQuery } from "@portalai/core/contracts";
import type { ToolpackListRequestQuery } from "@portalai/core/contracts";

export const queryKeys = {
  health: {
    root: ["health"] as const,
    check: () => [...queryKeys.health.root, "check"] as const,
  },
  auth: {
    root: ["auth"] as const,
    profile: () => [...queryKeys.auth.root, "profile"] as const,
    /** #1128: the caller's release-notes state (DB only, no Auth0 call). */
    releaseNotes: () => [...queryKeys.auth.root, "release-notes"] as const,
  },
  organizations: {
    root: ["organizations"] as const,
    current: () => [...queryKeys.organizations.root, "current"] as const,
    usage: () => [...queryKeys.organizations.root, "usage"] as const,
    usageLedger: (params?: UsageLedgerListRequestQuery) =>
      [...queryKeys.organizations.root, "usageLedger", params] as const,
    memberships: () =>
      [...queryKeys.organizations.root, "memberships"] as const,
  },
  /** #1179: the org's AI model settings. */
  aiModels: {
    root: ["aiModels"] as const,
    get: () => [...queryKeys.aiModels.root, "get"] as const,
  },
  /** #1181: the org's own AI provider accounts. */
  aiCredentials: {
    root: ["aiCredentials"] as const,
    list: () => [...queryKeys.aiCredentials.root, "list"] as const,
  },
  members: {
    root: ["members"] as const,
    list: () => [...queryKeys.members.root, "list"] as const,
  },
  grants: {
    root: ["grants"] as const,
    list: (resourceType: string, resourceId: string) =>
      [...queryKeys.grants.root, resourceType, resourceId] as const,
  },
  policies: { root: ["policies"] as const },
  roles: { root: ["roles"] as const },
  groups: {
    root: ["groups"] as const,
    members: (id: string) => ["groups", id, "members"] as const,
  },
  invitations: {
    root: ["invitations"] as const,
    list: () => [...queryKeys.invitations.root, "list"] as const,
  },
  billing: {
    root: ["billing"] as const,
    tiers: () => [...queryKeys.billing.root, "tiers"] as const,
  },
  units: {
    root: ["units"] as const,
    list: (params?: object) =>
      [...queryKeys.units.root, "list", params ?? {}] as const,
  },
  periodSets: {
    root: ["periodSets"] as const,
    list: () => [...queryKeys.periodSets.root, "list"] as const,
    periods: (id: string, params: PeriodSetPeriodsQuery) =>
      [...queryKeys.periodSets.root, "periods", id, params] as const,
  },
  auditLog: {
    root: ["auditLog"] as const,
    list: (params?: AuditLogListRequestQuery) =>
      [...queryKeys.auditLog.root, "list", params] as const,
  },
  connectorConfig: {
    root: ["connectorConfig"] as const,
    get: () => [...queryKeys.connectorConfig.root, "get"] as const,
  },
  connectorDefinitions: {
    root: ["connectorDefinitions"] as const,
    list: (params?: ConnectorDefinitionListRequestQuery) =>
      [...queryKeys.connectorDefinitions.root, "list", params] as const,
    get: (id: string) =>
      [...queryKeys.connectorDefinitions.root, "get", id] as const,
  },
  connectorEntities: {
    root: ["connectorEntities"] as const,
    list: (params?: ConnectorEntityListRequestQuery) =>
      [...queryKeys.connectorEntities.root, "list", params] as const,
    get: (id: string) =>
      [...queryKeys.connectorEntities.root, "get", id] as const,
    impact: (id: string) =>
      [...queryKeys.connectorEntities.root, "impact", id] as const,
    runningJobs: (id: string) =>
      [...queryKeys.connectorEntities.root, "running-jobs", id] as const,
  },
  connectorInstances: {
    root: ["connectorInstances"] as const,
    list: (params?: ConnectorInstanceListRequestQuery) =>
      [...queryKeys.connectorInstances.root, "list", params] as const,
    get: (id: string) =>
      [...queryKeys.connectorInstances.root, "get", id] as const,
    impact: (id: string) =>
      [...queryKeys.connectorInstances.root, "impact", id] as const,
    runningJobs: (id: string) =>
      [...queryKeys.connectorInstances.root, "running-jobs", id] as const,
  },
  columnDefinitions: {
    root: ["columnDefinitions"] as const,
    list: (params?: ColumnDefinitionListRequestQuery) =>
      [...queryKeys.columnDefinitions.root, "list", params] as const,
    /** #414: the whole catalog, paged to exhaustion — see `listAll`. */
    listAll: () => [...queryKeys.columnDefinitions.root, "listAll"] as const,
    get: (id: string) =>
      [...queryKeys.columnDefinitions.root, "get", id] as const,
    impact: (id: string) =>
      [...queryKeys.columnDefinitions.root, "impact", id] as const,
    /** #769: jobs running on any entity that maps the column definition. */
    runningJobs: (id: string) =>
      [...queryKeys.columnDefinitions.root, "runningJobs", id] as const,
  },
  fieldMappings: {
    root: ["fieldMappings"] as const,
    list: (params?: FieldMappingListRequestQuery) =>
      [...queryKeys.fieldMappings.root, "list", params] as const,
    validateBidirectional: (id: string) =>
      [...queryKeys.fieldMappings.root, "validateBidirectional", id] as const,
    impact: (id: string) =>
      [...queryKeys.fieldMappings.root, "impact", id] as const,
  },
  apiEndpoints: {
    root: ["apiEndpoints"] as const,
    byInstance: (instanceId: string) =>
      [...queryKeys.apiEndpoints.root, "byInstance", instanceId] as const,
    byEntity: (instanceId: string, entityId: string) =>
      [
        ...queryKeys.apiEndpoints.root,
        "byEntity",
        instanceId,
        entityId,
      ] as const,
  },
  entityRecords: {
    root: ["entityRecords"] as const,
    list: (connectorEntityId: string, params?: EntityRecordListRequestQuery) =>
      [
        ...queryKeys.entityRecords.root,
        "list",
        connectorEntityId,
        params,
      ] as const,
    count: (connectorEntityId: string) =>
      [...queryKeys.entityRecords.root, "count", connectorEntityId] as const,
    get: (connectorEntityId: string, recordId: string) =>
      [
        ...queryKeys.entityRecords.root,
        "get",
        connectorEntityId,
        recordId,
      ] as const,
  },
  entityGroups: {
    root: ["entityGroups"] as const,
    list: (params?: EntityGroupListRequestQuery) =>
      [...queryKeys.entityGroups.root, "list", params] as const,
    listByEntity: (connectorEntityId: string) =>
      [
        ...queryKeys.entityGroups.root,
        "listByEntity",
        connectorEntityId,
      ] as const,
    get: (id: string) => [...queryKeys.entityGroups.root, "get", id] as const,
    impact: (id: string) =>
      [...queryKeys.entityGroups.root, "impact", id] as const,
    memberOverlap: (
      id: string,
      params?: EntityGroupMemberOverlapRequestQuery
    ) => [...queryKeys.entityGroups.root, "memberOverlap", id, params] as const,
    resolve: (id: string, params?: EntityGroupResolveRequestQuery) =>
      [...queryKeys.entityGroups.root, "resolve", id, params] as const,
  },
  search: {
    root: ["search"] as const,
    query: (params: SearchRequestQuery) =>
      [...queryKeys.search.root, params] as const,
  },
  entityTags: {
    root: ["entityTags"] as const,
    list: (params?: EntityTagListRequestQuery) =>
      [...queryKeys.entityTags.root, "list", params] as const,
    get: (id: string) => [...queryKeys.entityTags.root, "get", id] as const,
    /** #1082: one page of the objects carrying a tag. */
    objects: (id: string, params?: TaggedObjectListRequestQuery) =>
      [...queryKeys.entityTags.root, "objects", id, params] as const,
  },
  curatedViews: {
    root: ["curatedViews"] as const,
    list: (params?: CuratedViewListRequestQuery) =>
      [...queryKeys.curatedViews.root, "list", params] as const,
    get: (id: string) => [...queryKeys.curatedViews.root, "get", id] as const,
    records: (id: string, params?: CuratedViewRecordsRequestQuery) =>
      [...queryKeys.curatedViews.root, "records", id, params] as const,
  },
  tagAssignments: {
    root: ["tagAssignments"] as const,
    /** #1070: the tags on one object of any taggable type. */
    listByTarget: (type: TagTargetType, id: string) =>
      [...queryKeys.tagAssignments.root, type, id] as const,
  },
  jobs: {
    root: ["jobs"] as const,
    list: (params?: JobListRequestQuery) =>
      [...queryKeys.jobs.root, "list", params] as const,
    get: (id: string) => [...queryKeys.jobs.root, "get", id] as const,
  },
  stations: {
    root: ["stations"] as const,
    list: (params?: StationListRequestQuery) =>
      [...queryKeys.stations.root, "list", params] as const,
    /** `params` is part of the key: an `include` fetch and a bare one return
     *  different payload shapes and must not share a cache entry (#300). */
    get: (id: string, params?: StationGetRequestQuery) =>
      [...queryKeys.stations.root, "get", id, params] as const,
  },
  portals: {
    root: ["portals"] as const,
    list: (params?: PortalListRequestQuery) =>
      [...queryKeys.portals.root, "list", params] as const,
    get: (id: string, params?: Record<string, unknown>) =>
      [...queryKeys.portals.root, "get", id, params] as const,
    runningJobs: (id: string) =>
      [...queryKeys.portals.root, "running-jobs", id] as const,
  },
  portalResults: {
    root: ["portalResults"] as const,
    list: (params?: Record<string, unknown>) =>
      [...queryKeys.portalResults.root, "list", params] as const,
    get: (id: string) => [...queryKeys.portalResults.root, "get", id] as const,
    /** #640: a pin's live data. Under `root`, so every pin invalidation
     *  (delete, rename, share) refetches it too. */
    data: (id: string) =>
      [...queryKeys.portalResults.root, "data", id] as const,
    /** #1248: the caller's sources for a pin that runs as each viewer. */
    viewerSources: (id: string) =>
      [...queryKeys.portalResults.root, "viewer-sources", id] as const,
    /** #1248: what a pin shows as its definer or group, per view. */
    exposure: (id: string) =>
      [...queryKeys.portalResults.root, "exposure", id] as const,
  },
  portalSql: {
    root: ["portalSql"] as const,
    handleSnapshot: (
      handleId: string,
      params?: {
        offset?: number;
        limit?: number;
        cursor?: string;
        search?: string;
        sortBy?: string;
        sortDir?: "asc" | "desc";
      }
    ) =>
      [
        ...queryKeys.portalSql.root,
        "handleSnapshot",
        handleId,
        params,
      ] as const,
  },
  toolpacks: {
    root: ["toolpacks"] as const,
    list: (params?: ToolpackListRequestQuery) =>
      [...queryKeys.toolpacks.root, "list", params] as const,
    get: (id: string) => [...queryKeys.toolpacks.root, "get", id] as const,
  },
  connectorInstanceLayoutPlans: {
    root: ["connectorInstanceLayoutPlans"] as const,
    /** `params` included for the same reason as `stations.get` (#300). */
    detail: (connectorInstanceId: string, params?: { include?: string }) =>
      [
        ...queryKeys.connectorInstanceLayoutPlans.root,
        "detail",
        connectorInstanceId,
        params,
      ] as const,
    editContext: (connectorInstanceId: string) =>
      [
        ...queryKeys.connectorInstanceLayoutPlans.root,
        "editContext",
        connectorInstanceId,
      ] as const,
  },
  layoutPlans: {
    root: ["layoutPlans"] as const,
  },
  fileUploads: {
    root: ["fileUploads"] as const,
    sheetSlice: (
      uploadSessionId: string,
      sheetId: string,
      rowStart: number,
      rowEnd: number,
      colStart: number,
      colEnd: number
    ) =>
      [
        ...queryKeys.fileUploads.root,
        "sheetSlice",
        uploadSessionId,
        sheetId,
        rowStart,
        rowEnd,
        colStart,
        colEnd,
      ] as const,
  },
  googleSheets: {
    root: ["googleSheets"] as const,
  },
  microsoftExcel: {
    root: ["microsoftExcel"] as const,
  },
};
