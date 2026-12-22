/**
 * Fully-populated organization fixture — one org touching every
 * org-scoped table, plus a real `er__<entityId>` wide table via the
 * reconciler.
 *
 * Shared by the two whole-org cascade tests (#197's
 * `OrganizationDeleteService`, #295's `ResetService`) because both are
 * only as good as the fixture is complete: an org that avoids a table is
 * an org whose cascade gap the test can't see. When a new
 * `organizationId`-scoped table lands, extend this fixture AND both
 * cascades, or the tests prove less than they claim.
 */

import { drizzle } from "drizzle-orm/postgres-js";
import { sql } from "drizzle-orm";

import { wideTableReconcilerService } from "../../../services/wide-table-reconciler.service.js";
import * as schema from "../../../db/schema/index.js";
import {
  generateId,
  createUser,
  createOrganization,
  createOrganizationUser,
} from "./application.util.js";

type Db = ReturnType<typeof drizzle>;

export interface PopulatedOrg {
  orgId: string;
  orgName: string;
  ownerUserId: string;
  memberUserId: string;
  stationId: string;
  portalId: string;
  portalResultId: string;
  connectorInstanceId: string;
  connectorEntityId: string;
  curatedViewId: string;
  fieldMappingId: string;
  s3Key: string;
  pendingJobId: string;
  completedJobId: string;
}

function base(now: number) {
  return {
    id: generateId(),
    created: now,
    createdBy: "SYSTEM_TEST",
    updated: null,
    updatedBy: null,
    deleted: null,
    deletedBy: null,
  };
}

/**
 * Seed one organization touching every org-scoped table, plus a real
 * `er__<entityId>` wide table via the reconciler.
 */
export async function seedPopulatedOrg(
  db: Db,
  suffix: string,
  opts: { pendingJobStatus?: "pending" | "active" } = {}
): Promise<PopulatedOrg> {
  const now = Date.now();

  const owner = createUser(`auth0|owner-${suffix}-${generateId()}`);
  await db.insert(schema.users).values(owner as never);
  const member = createUser(`auth0|member-${suffix}-${generateId()}`);
  await db.insert(schema.users).values(member as never);

  const org = createOrganization(owner.id, { name: `Org ${suffix}` });
  await db.insert(schema.organizations).values(org as never);
  await db
    .insert(schema.organizationUsers)
    .values(createOrganizationUser(org.id, owner.id) as never);
  await db
    .insert(schema.organizationUsers)
    .values(createOrganizationUser(org.id, member.id) as never);

  const connDef = {
    ...base(now),
    slug: `test-conn-${suffix}-${generateId().slice(0, 8)}`,
    display: "Test Connector",
    category: "crm",
    authType: "oauth2",
    configSchema: {},
    capabilityFlags: { sync: true },
    isActive: true,
    version: "1.0.0",
  };
  await db.insert(schema.connectorDefinitions).values(connDef as never);

  const station = { ...base(now), organizationId: org.id, name: "Station" };
  await db.insert(schema.stations).values(station as never);

  const portal = {
    ...base(now),
    organizationId: org.id,
    stationId: station.id,
    name: "Portal",
  };
  await db.insert(schema.portals).values(portal as never);
  await db.insert(schema.portalMessages).values({
    ...base(now),
    portalId: portal.id,
    organizationId: org.id,
    role: "user",
    blocks: [],
  } as never);
  const pin = base(now);
  await db.insert(schema.portalResults).values({
    ...pin,
    organizationId: org.id,
    stationId: station.id,
    portalId: portal.id,
    name: "Result",
    type: "text",
    content: {},
    definerPrincipalType: "user",
    definerPrincipalId: "SYSTEM_TEST",
  } as never);

  const instance = {
    ...base(now),
    connectorDefinitionId: connDef.id,
    organizationId: org.id,
    name: "Instance",
    status: "active",
    config: {},
    credentials: null,
  };
  await db.insert(schema.connectorInstances).values(instance as never);

  const entity = {
    ...base(now),
    organizationId: org.id,
    connectorInstanceId: instance.id,
    key: "contacts",
    label: "Contacts",
  };
  await db.insert(schema.connectorEntities).values(entity as never);

  const columnDef = {
    ...base(now),
    organizationId: org.id,
    key: "email",
    label: "Email",
    type: "string",
  };
  await db.insert(schema.columnDefinitions).values(columnDef as never);

  // #1349: an org unit a number column names, so org delete is shown to
  // clear the column before the unit (FK order).
  const unit = { ...base(now) };
  await db.insert(schema.units).values({
    ...unit,
    organizationId: org.id,
    key: "desk",
    label: "Desks",
    suffix: "desks",
  } as never);
  await db.insert(schema.columnDefinitions).values({
    ...base(now),
    organizationId: org.id,
    key: "desks",
    label: "Desks",
    type: "number",
    scale: 0,
    unitOrgUnitId: unit.id,
  } as never);

  const mapping = {
    ...base(now),
    organizationId: org.id,
    connectorEntityId: entity.id,
    columnDefinitionId: columnDef.id,
    sourceField: "email",
    isPrimaryKey: true,
    normalizedKey: "email",
    required: false,
  };
  await db.insert(schema.fieldMappings).values(mapping as never);

  await db.insert(schema.entityRecords).values({
    ...base(now),
    organizationId: org.id,
    connectorEntityId: entity.id,
    data: { email: "a@example.com" },
    sourceId: "r-1",
    checksum: "sum",
    syncedAt: now,
    origin: "manual",
    isValid: true,
  } as never);

  await db.insert(schema.connectorInstanceLayoutPlans).values({
    ...base(now),
    connectorInstanceId: instance.id,
    planVersion: "v1",
    plan: {},
  } as never);

  const group = { ...base(now), organizationId: org.id, name: "People" };
  await db.insert(schema.entityGroups).values(group as never);
  await db.insert(schema.entityGroupMembers).values({
    ...base(now),
    organizationId: org.id,
    entityGroupId: group.id,
    connectorEntityId: entity.id,
    linkFieldMappingId: mapping.id,
    isPrimary: true,
  } as never);

  const tag = { ...base(now), organizationId: org.id, name: "VIP" };
  await db.insert(schema.entityTags).values(tag as never);
  await db.insert(schema.entityTagAssignments).values({
    ...base(now),
    organizationId: org.id,
    connectorEntityId: entity.id,
    entityTagId: tag.id,
  } as never);

  // #1072: the owner's favorite of the station.
  await db.insert(schema.favorites).values({
    ...base(now),
    organizationId: org.id,
    userId: owner.id,
    stationId: station.id,
    portalResultId: null,
    curatedViewId: null,
    connectorInstanceId: null,
  } as never);

  await db.insert(schema.stationToolpacks).values({
    ...base(now),
    stationId: station.id,
    builtinSlug: "web",
    organizationToolpackId: null,
  } as never);
  await db.insert(schema.stationInstances).values({
    ...base(now),
    stationId: station.id,
    connectorInstanceId: instance.id,
  } as never);

  // #802: a curated view with every dependent, so a cascade that
  // hard-deletes the view's parents (field mappings, stations, entities) is
  // proven to clear the view tables first.
  const curatedViewId = await seedCuratedViewWithDependents(db, {
    organizationId: org.id,
    connectorEntityId: entity.id,
    fieldMappingId: mapping.id,
    stationId: station.id,
    granteeUserId: member.id,
    key: `contacts_view_${suffix}`,
  });

  // #1248: a viewer's choice of view for the pin's source, so a cascade that
  // hard-deletes pins and views is proven to clear it first.
  await db.insert(schema.pinViewerSources).values({
    ...base(now),
    organizationId: org.id,
    portalResultId: pin.id,
    userId: member.id,
    viewKey: "contacts",
    curatedViewId,
  } as never);

  // #1389: pins of a view and of an entity, whose sources are hard-deleted
  // below, so a cascade is proven to clear pins before views and entities.
  for (const source of [
    { curatedViewId, connectorEntityId: null },
    { curatedViewId: null, connectorEntityId: entity.id },
  ]) {
    await db.insert(schema.portalResults).values({
      ...base(now),
      organizationId: org.id,
      stationId: null,
      ...source,
      portalId: null,
      name: "Source pin",
      type: "data-table",
      content: {},
      definerPrincipalType: "user",
      definerPrincipalId: "SYSTEM_TEST",
    } as never);
  }

  await db.insert(schema.organizationToolpacks).values({
    ...base(now),
    organizationId: org.id,
    name: `Custom Pack ${suffix}`,
    endpoints: [],
    signingSecret: "secret",
    tools: [],
    schemaFetchedAt: now,
  } as never);

  // #1179: a saved model choice, so org delete is shown to purge it.
  await db.insert(schema.organizationAiModels).values({
    ...base(now),
    organizationId: org.id,
    role: "agent",
    modelId: "claude-sonnet-4-6",
    account: "platform",
  } as never);

  // #1181: a saved provider credential with a role on it, so org delete is
  // shown to purge both in FK order. The blob is opaque here.
  const credential = { ...base(now) };
  await db.insert(schema.organizationAiCredentials).values({
    ...credential,
    organizationId: org.id,
    name: `Key ${suffix}`,
    provider: "anthropic",
    secrets: "{}",
    keyHint: "…abcd",
  } as never);
  await db.insert(schema.organizationAiModels).values({
    ...base(now),
    organizationId: org.id,
    role: "chart_codegen",
    modelId: "claude-sonnet-4-6",
    account: "org",
    credentialId: credential.id,
  } as never);

  // #1350: a period set with a period and a reference, so org delete is
  // shown to clear all three in FK order.
  const periodSet = { ...base(now) };
  await db.insert(schema.periodSets).values({
    ...periodSet,
    organizationId: org.id,
    key: `goal_${suffix}`.toLowerCase().replace(/[^a-z0-9_]/g, "_"),
    name: `Goal ${suffix}`,
    kind: "listed",
    definition: {
      kind: "listed",
      periods: [{ name: "Spring", start: "2025-03-01", end: "2025-05-31" }],
    },
  } as never);
  await db.insert(schema.periodSetPeriods).values({
    periodSetId: periodSet.id,
    organizationId: org.id,
    ordinal: 0,
    fiscalYear: 2025,
    name: "Spring",
    startDate: "2025-03-01",
    endDate: "2025-05-31",
  } as never);
  await db.insert(schema.periodSetReferences).values({
    periodSetId: periodSet.id,
    organizationId: org.id,
    referrerType: "pin",
    referrerId: generateId(),
    created: now,
  } as never);

  await db.insert(schema.apiEndpointConfigs).values({
    ...base(now),
    organizationId: org.id,
    connectorEntityId: entity.id,
    path: "/contacts",
    method: "GET",
    pagination: "none",
  } as never);

  const s3Key = `uploads/${suffix}/${generateId()}.csv`;
  await db.insert(schema.fileUploads).values({
    ...base(now),
    organizationId: org.id,
    filename: "contacts.csv",
    s3Key,
    status: "uploaded",
  } as never);

  await db.insert(schema.usage).values({
    ...base(now),
    organizationId: org.id,
    periodId: "2026-07",
    costClass: "metered",
    unitsUsed: 5,
  } as never);

  // #179: the per-call itemization behind the aggregate — retained on
  // delete exactly like `usage`.
  await db.insert(schema.toolUsageLedger).values({
    ...base(now),
    organizationId: org.id,
    toolName: "web_search",
    toolCallId: `call-${suffix}`,
    stationId: station.id,
    portalId: null,
    costClass: "metered",
    units: 5,
    periodId: "2026-07",
    userId: owner.id,
  } as never);

  const pendingJob = {
    ...base(now),
    organizationId: org.id,
    type: "connector_sync",
    status: opts.pendingJobStatus ?? "pending",
    progress: 0,
    metadata: { connectorInstanceId: instance.id },
    attempts: 0,
    maxAttempts: 3,
  };
  await db.insert(schema.jobs).values(pendingJob as never);
  const completedJob = {
    ...base(now),
    organizationId: org.id,
    type: "connector_sync",
    status: "completed",
    progress: 100,
    metadata: { connectorInstanceId: instance.id },
    attempts: 1,
    maxAttempts: 3,
  };
  await db.insert(schema.jobs).values(completedJob as never);

  await db.insert(schema.wideTableColumns).values({
    ...base(now),
    organizationId: org.id,
    connectorEntityId: entity.id,
    fieldMappingId: mapping.id,
    columnDefinitionId: columnDef.id,
    columnName: "c_email",
    pgType: "text",
  } as never);
  await wideTableReconcilerService.ensureTable(entity.id);

  return {
    orgId: org.id,
    orgName: org.name as string,
    ownerUserId: owner.id,
    memberUserId: member.id,
    stationId: station.id,
    portalId: portal.id,
    portalResultId: pin.id,
    connectorInstanceId: instance.id,
    connectorEntityId: entity.id,
    curatedViewId,
    fieldMappingId: mapping.id,
    s3Key,
    pendingJobId: pendingJob.id,
    completedJobId: completedJob.id,
  };
}

/**
 * #802: a curated view over `connectorEntityId` with every dependent the view
 * delete cascade must clear — one projection row, one station attachment and
 * a `curated_view` resource grant to `granteeUserId` (#829: a share composes
 * no field grant). Returns the view id.
 */
export async function seedCuratedViewWithDependents(
  db: Db,
  opts: {
    organizationId: string;
    connectorEntityId: string;
    fieldMappingId: string;
    stationId: string;
    granteeUserId: string;
    key: string;
  }
): Promise<string> {
  const now = Date.now();
  const view = {
    ...base(now),
    organizationId: opts.organizationId,
    connectorEntityId: opts.connectorEntityId,
    key: opts.key,
    label: opts.key,
    description: null,
    filter: null,
  };
  await db.insert(schema.curatedViews).values(view as never);
  await db.insert(schema.curatedViewFieldMappings).values({
    ...base(now),
    organizationId: opts.organizationId,
    curatedViewId: view.id,
    fieldMappingId: opts.fieldMappingId,
  } as never);
  await db.insert(schema.stationViews).values({
    ...base(now),
    organizationId: opts.organizationId,
    stationId: opts.stationId,
    curatedViewId: view.id,
  } as never);
  const grant = {
    organizationId: opts.organizationId,
    principalType: "user",
    principalId: opts.granteeUserId,
    effect: "allow",
    verb: "read",
  };
  await db.insert(schema.permissionGrants).values([
    {
      ...base(now),
      ...grant,
      resourceType: "curated_view",
      resourceId: view.id,
      condition: null,
      conditionParam: null,
    },
  ] as never);
  return view.id;
}

/** Is the entity's dynamic `er__<id>` table still in the schema? */
export async function wideTableExists(
  db: Db,
  entityId: string
): Promise<boolean> {
  const rows = await db.execute<{ tablename: string }>(sql`
    SELECT tablename FROM pg_tables
    WHERE schemaname = 'public' AND tablename = ${"er__" + entityId}
  `);
  return rows.length > 0;
}
