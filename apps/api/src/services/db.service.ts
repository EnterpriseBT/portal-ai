/**
 * Service layer for database transaction management.
 *
 * Wraps {@link Repository} transaction helpers so that route handlers and
 * other services can manage transactions without importing the repository
 * layer directly.
 */

import {
  organizationsRepo,
  organizationUsersRepo,
  usersRepo,
  connectorDefinitionsRepo,
  connectorInstancesRepo,
  jobsRepo,
  columnDefinitionsRepo,
  connectorEntitiesRepo,
  fieldMappingsRepo,
  entityRecordsRepo,
  entityTagsRepo,
  entityTagAssignmentsRepo,
  favoritesRepo,
  permissionPoliciesRepo,
  permissionStatementsRepo,
  policyAttachmentsRepo,
  permissionGrantsRepo,
  rolesRepo,
  userRolesRepo,
  groupsRepo,
  userGroupsRepo,
  entityGroupsRepo,
  entityGroupMembersRepo,
  stationsRepo,
  stationInstancesRepo,
  curatedViewsRepo,
  curatedViewFieldMappingsRepo,
  stationViewsRepo,
  portalsRepo,
  portalMessagesRepo,
  portalResultsRepo,
  pinViewerSourcesRepo,
  stationToolpacksRepo,
  organizationToolpacksRepo,
  organizationAiModelsRepo,
  organizationAiCredentialsRepo,
  periodSetsRepo,
  unitsRepo,
  periodSetPeriodsRepo,
  periodSetReferencesRepo,
  connectorInstanceLayoutPlansRepo,
  fileUploadsRepo,
  wideTableColumnsRepo,
  wideTableRepo,
  apiEndpointsRepo,
  tiersRepo,
  usageRepo,
  commercialEventsRepo,
  toolUsageLedgerRepo,
  auditLogRepo,
  invitationsRepo,
  invitationEmailsRepo,
} from "../db/index.js";
import {
  Repository,
  type DbTransaction,
  type TransactionClient,
} from "../db/repositories/base.repository.js";

export class DbService {
  /**
   * Run a callback inside a database transaction.
   *
   * The transaction is committed when the callback resolves, or rolled back
   * when it rejects.
   *
   * @example
   *   const result = await DbService.transaction(async (tx) => {
   *     const org  = await orgsRepo.create(orgData, tx);
   *     const link = await orgUsersRepo.create({ organizationId: org.id, ...rest }, tx);
   *     return { org, link };
   *   });
   */
  static async transaction<R>(
    fn: (tx: DbTransaction) => Promise<R>
  ): Promise<R> {
    return Repository.transaction(fn);
  }

  /**
   * Create a manually controlled transaction.
   *
   * Returns a {@link TransactionClient} whose `tx` can be passed to any
   * repository method. The caller **must** call either `commit()` or
   * `rollback()` to release the underlying connection.
   *
   * @example
   *   const { tx, commit, rollback } = await DbService.createTransactionClient();
   *   try {
   *     await usersRepo.create(userData, tx);
   *     await orgsRepo.create(orgData, tx);
   *     await commit();
   *   } catch (err) {
   *     await rollback();
   *     throw err;
   *   }
   */
  static async createTransactionClient(): Promise<TransactionClient> {
    return Repository.createTransactionClient();
  }

  static get repository() {
    return {
      organizationUsers: organizationUsersRepo,
      users: usersRepo,
      organizations: organizationsRepo,
      connectorDefinitions: connectorDefinitionsRepo,
      connectorInstances: connectorInstancesRepo,
      jobs: jobsRepo,
      columnDefinitions: columnDefinitionsRepo,
      connectorEntities: connectorEntitiesRepo,
      fieldMappings: fieldMappingsRepo,
      entityRecords: entityRecordsRepo,
      entityTags: entityTagsRepo,
      entityTagAssignments: entityTagAssignmentsRepo,
      favorites: favoritesRepo,
      permissionPolicies: permissionPoliciesRepo,
      permissionStatements: permissionStatementsRepo,
      policyAttachments: policyAttachmentsRepo,
      permissionGrants: permissionGrantsRepo,
      roles: rolesRepo,
      userRole: userRolesRepo,
      groups: groupsRepo,
      userGroups: userGroupsRepo,
      entityGroups: entityGroupsRepo,
      entityGroupMembers: entityGroupMembersRepo,
      stations: stationsRepo,
      stationInstances: stationInstancesRepo,
      curatedViews: curatedViewsRepo,
      curatedViewFieldMappings: curatedViewFieldMappingsRepo,
      stationViews: stationViewsRepo,
      portals: portalsRepo,
      portalMessages: portalMessagesRepo,
      portalResults: portalResultsRepo,
      pinViewerSources: pinViewerSourcesRepo,
      stationToolpacks: stationToolpacksRepo,
      organizationToolpacks: organizationToolpacksRepo,
      organizationAiModels: organizationAiModelsRepo,
      organizationAiCredentials: organizationAiCredentialsRepo,
      periodSets: periodSetsRepo,
      units: unitsRepo,
      periodSetPeriods: periodSetPeriodsRepo,
      periodSetReferences: periodSetReferencesRepo,
      connectorInstanceLayoutPlans: connectorInstanceLayoutPlansRepo,
      fileUploads: fileUploadsRepo,
      wideTableColumns: wideTableColumnsRepo,
      wideTable: wideTableRepo,
      apiEndpoints: apiEndpointsRepo,
      tiers: tiersRepo,
      usage: usageRepo,
      commercialEvents: commercialEventsRepo,
      toolUsageLedger: toolUsageLedgerRepo,
      auditLog: auditLogRepo,
      invitations: invitationsRepo,
      invitationEmails: invitationEmailsRepo,
    };
  }
}
