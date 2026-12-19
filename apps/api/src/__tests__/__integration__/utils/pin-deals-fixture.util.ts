/**
 * #1248: an org with one `deals` entity (rows "big" at 100 and "small" at 10)
 * behind two station views, for pins that run as someone other than their
 * reader:
 *
 * - `big_deals`: amount > 50, read by the group "Sales" and by `member`;
 * - `all_deals`: every row, read by nobody but the owner (an owner reads
 *   everything).
 *
 * Users: `owner` (org owner), `member` (a plain member, not yet in the
 * group) and `reader` (a plain member with no grants). Pins are written
 * directly with whatever definer a test needs.
 */
import { drizzle } from "drizzle-orm/postgres-js";
import { sql } from "drizzle-orm";

import * as schema from "../../../db/schema/index.js";
import type { DbClient } from "../../../db/repositories/base.repository.js";
import { WideTableReconcilerService } from "../../../services/wide-table-reconciler.service.js";
import { WideTableStatementCache } from "../../../services/wide-table-statement.cache.js";
import { SeedService } from "../../../services/seed.service.js";
import {
  generateId,
  createUser,
  createOrganization,
  createOrganizationUser,
  attachCuratedView,
} from "./application.util.js";

type Db = ReturnType<typeof drizzle>;

export const audit = (now: number, createdBy: string) => ({
  created: now,
  createdBy,
  updated: null,
  updatedBy: null,
  deleted: null,
  deletedBy: null,
});

/** Pin SQL over each view, a single `name` column ordered by it. */
export const BIG_DEALS_SQL = `SELECT "c_name" AS name FROM big_deals ORDER BY "c_name"`;
export const ALL_DEALS_SQL = `SELECT "c_name" AS name FROM all_deals ORDER BY "c_name"`;

export interface PinDealsFixture {
  orgId: string;
  ownerId: string;
  memberId: string;
  readerId: string;
  groupId: string;
  stationId: string;
  dealsEntityId: string;
  bigDealsViewId: string;
  allDealsViewId: string;
  /** Allow `read` on one object to a user or group. Returns the grant id. */
  grantRead(
    principalType: "user" | "group",
    principalId: string,
    resourceType: "curated_view" | "pin" | "entity" | "group",
    resourceId: string
  ): Promise<string>;
  /** Put a user in the group. Returns the membership id. */
  addToGroup(userId: string): Promise<string>;
  /** A data-table (or geo) pin over `sqlText`, written directly; a text pin
   *  stores no query, so it ignores `sql`. */
  insertPin(args: {
    sql: string;
    createdBy: string;
    definer: { type: "user" | "group" | "viewer"; id: string | null };
    type?: "data-table" | "geo" | "text";
  }): Promise<string>;
  /** #1389: a pin of a view or of the deals entity, written directly. It
   *  stores no query and has no station or portal. */
  insertSourcePin(args: {
    source: { curatedViewId: string } | { connectorEntityId: string };
    createdBy: string;
    definer: { type: "user" | "group" | "viewer"; id: string | null };
  }): Promise<string>;
  /** Drop the wide table. */
  cleanup(): Promise<void>;
}

export async function seedPinDealsFixture(
  db: DbClient,
  subs: { owner: string; member: string; reader: string }
): Promise<PinDealsFixture> {
  const typed = db as Db;
  const reconciler = new WideTableReconcilerService(
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    new WideTableStatementCache()
  );
  const now = Date.now();

  const owner = createUser(subs.owner);
  const member = createUser(subs.member);
  const reader = createUser(subs.reader);
  await typed.insert(schema.users).values([owner, member, reader] as never);
  const org = createOrganization(owner.id);
  const orgId = org.id;
  await typed.insert(schema.organizations).values(org as never);
  await new SeedService().seedRbacSystemPolicies(orgId, db);
  await typed
    .insert(schema.organizationUsers)
    .values([
      createOrganizationUser(orgId, owner.id, { role: "owner" }),
      createOrganizationUser(orgId, member.id),
      createOrganizationUser(orgId, reader.id),
    ] as never);

  const groupId = generateId();
  await typed.insert(schema.groups).values({
    ...audit(now, owner.id),
    id: groupId,
    organizationId: orgId,
    name: "Sales",
    description: null,
  } as never);

  const definitionId = generateId();
  await typed.insert(schema.connectorDefinitions).values({
    ...audit(now, "SYSTEM_TEST"),
    id: definitionId,
    slug: `test-pin-deals-${generateId().slice(0, 8)}`,
    display: "Connector",
    category: "crm",
    authType: "oauth2",
    configSchema: {},
    capabilityFlags: { read: true, write: true, sync: true },
    isActive: true,
    version: "1.0.0",
  } as never);
  const instanceId = generateId();
  await typed.insert(schema.connectorInstances).values({
    ...audit(now, "SYSTEM_TEST"),
    id: instanceId,
    connectorDefinitionId: definitionId,
    organizationId: orgId,
    name: "Instance",
    status: "active",
    config: {},
    credentials: null,
    lastSyncAt: null,
    lastErrorMessage: null,
    enabledCapabilityFlags: { read: true, write: true, sync: true },
  } as never);
  const stationId = generateId();
  await typed.insert(schema.stations).values({
    ...audit(now, owner.id),
    id: stationId,
    organizationId: orgId,
    name: "Station",
    description: null,
    toolPacks: ["data_query"],
  } as never);

  const dealsEntityId = generateId();
  await typed.insert(schema.connectorEntities).values({
    ...audit(now, "SYSTEM_TEST"),
    id: dealsEntityId,
    organizationId: orgId,
    connectorInstanceId: instanceId,
    key: "deals",
    label: "Deals",
  } as never);
  for (const [i, [key, type]] of (
    [
      ["name", "string"],
      ["amount", "number"],
    ] as const
  ).entries()) {
    const columnDefinitionId = generateId();
    await typed.insert(schema.columnDefinitions).values({
      ...audit(now, "SYSTEM_TEST"),
      id: columnDefinitionId,
      organizationId: orgId,
      key: `${key}_${i}`,
      label: key,
      type,
      description: null,
      validationPattern: null,
      validationMessage: null,
      canonicalFormat: null,
      system: false,
    } as never);
    await typed.insert(schema.fieldMappings).values({
      ...audit(now + i, "SYSTEM_TEST"),
      id: generateId(),
      organizationId: orgId,
      connectorEntityId: dealsEntityId,
      columnDefinitionId,
      sourceField: key,
      isPrimaryKey: false,
      normalizedKey: key,
      required: false,
      defaultValue: null,
      format: null,
      enumValues: null,
      refNormalizedKey: null,
      refEntityKey: null,
    } as never);
  }
  await reconciler.reconcileEntity(dealsEntityId, db);

  const row = async (sourceId: string, name: string, amount: number) => {
    const id = generateId();
    await typed.insert(schema.entityRecords).values({
      ...audit(now, "SYSTEM_TEST"),
      id,
      organizationId: orgId,
      connectorEntityId: dealsEntityId,
      sourceId,
      isValid: true,
      validationErrors: null,
      normalizedData: {},
      syncedAt: now,
      data: {},
      checksum: `checksum-${sourceId}`,
      origin: "sync",
    } as never);
    return sql`(${id}, ${orgId}, ${now}, true, ${sourceId}, ${name}, ${amount})`;
  };
  await db.execute(
    sql`INSERT INTO ${sql.raw(`"er__${dealsEntityId}"`)} ("entity_record_id", "organization_id", "synced_at", "is_valid", "source_id", "c_name", "c_amount") VALUES ${sql.join(
      [await row("d-1", "big", 100), await row("d-2", "small", 10)],
      sql`, `
    )}`
  );

  const bigDealsViewId = await attachCuratedView(typed, {
    stationId,
    organizationId: orgId,
    connectorEntityId: dealsEntityId,
    key: "big_deals",
    label: "Big deals",
    createdBy: owner.id,
    filter: {
      combinator: "and",
      conditions: [{ field: "amount", operator: "gt", value: 50 }],
    },
  });
  const allDealsViewId = await attachCuratedView(typed, {
    stationId,
    organizationId: orgId,
    connectorEntityId: dealsEntityId,
    key: "all_deals",
    label: "All deals",
    createdBy: owner.id,
  });

  const grantRead: PinDealsFixture["grantRead"] = async (
    principalType,
    principalId,
    resourceType,
    resourceId
  ) => {
    const id = generateId();
    await typed.insert(schema.permissionGrants).values({
      ...audit(Date.now(), owner.id),
      id,
      organizationId: orgId,
      principalType,
      principalId,
      effect: "allow",
      verb: "read",
      resourceType,
      resourceId,
      condition: null,
      conditionParam: null,
    } as never);
    return id;
  };
  await grantRead("group", groupId, "curated_view", bigDealsViewId);
  await grantRead("user", member.id, "curated_view", bigDealsViewId);

  return {
    orgId,
    ownerId: owner.id,
    memberId: member.id,
    readerId: reader.id,
    groupId,
    stationId,
    dealsEntityId,
    bigDealsViewId,
    allDealsViewId,
    grantRead,
    async addToGroup(userId) {
      const id = generateId();
      await typed.insert(schema.userGroup).values({
        ...audit(Date.now(), owner.id),
        id,
        organizationId: orgId,
        userId,
        groupId,
      } as never);
      return id;
    },
    async insertPin(args) {
      const t = Date.now();
      const portalId = generateId();
      await typed.insert(schema.portals).values({
        ...audit(t, args.createdBy),
        id: portalId,
        organizationId: orgId,
        stationId,
        name: "Portal",
      } as never);
      const pinId = generateId();
      const pipeline = { sql: args.sql, stationId, organizationId: orgId };
      await typed.insert(schema.portalResults).values({
        ...audit(t, args.createdBy),
        id: pinId,
        organizationId: orgId,
        stationId,
        portalId,
        name: "Deals",
        type: args.type ?? "data-table",
        content:
          args.type === "text"
            ? { text: "A note" }
            : args.type === "geo"
              ? { spec: { layers: [] }, tiled: true, pipeline }
              : { columns: ["name"], pipeline },
        definerPrincipalType: args.definer.type,
        definerPrincipalId: args.definer.id,
      } as never);
      return pinId;
    },
    async insertSourcePin(args) {
      const pinId = generateId();
      await typed.insert(schema.portalResults).values({
        ...audit(Date.now(), args.createdBy),
        id: pinId,
        organizationId: orgId,
        stationId: null,
        curatedViewId:
          "curatedViewId" in args.source ? args.source.curatedViewId : null,
        connectorEntityId:
          "connectorEntityId" in args.source
            ? args.source.connectorEntityId
            : null,
        portalId: null,
        name: "Deals",
        type: "data-table",
        content: {},
        definerPrincipalType: args.definer.type,
        definerPrincipalId: args.definer.id,
      } as never);
      return pinId;
    },
    async cleanup() {
      try {
        await reconciler.dropTable(dealsEntityId, db);
      } catch {
        /* ignore */
      }
    },
  };
}
