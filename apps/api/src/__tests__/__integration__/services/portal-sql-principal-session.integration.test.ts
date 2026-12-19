/**
 * #1248: a SQL session built for a principal other than the caller.
 *
 * A pin can run as a group (the group's own access, nobody else's) or as each
 * viewer, whose readable view stands in for the view the pin's SQL names (an
 * alias). These pin the session build end to end against real views, grants
 * and wide tables: what a group sees, that an alias replaces the station view
 * with its key and never adds one, and that a stand-in missing a column the
 * SQL reads fails as a stale reference rather than widening anything.
 */
import { describe, it, expect, beforeEach, afterEach } from "@jest/globals";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { sql } from "drizzle-orm";

import { WideTableReconcilerService } from "../../../services/wide-table-reconciler.service.js";
import {
  WideTableStatementCache,
  wideTableStatementCache as singletonStatementCache,
} from "../../../services/wide-table-statement.cache.js";
import {
  PortalSqlServiceImpl,
  type SessionPrincipal,
  type SessionOptions,
  stationScope,
} from "../../../services/portal-sql.service.js";
import { STALE_REFERENCE } from "../../../services/portal-sql-validation.util.js";
import { GroupNotFoundForPrincipalError } from "../../../services/permission.service.js";
import * as schema from "../../../db/schema/index.js";
import type { DbClient } from "../../../db/repositories/base.repository.js";
import {
  generateId,
  teardownOrg,
  createUser,
  createOrganization,
  createOrganizationUser,
  attachCuratedView,
} from "../utils/application.util.js";
import { SeedService } from "../../../services/seed.service.js";

type Db = ReturnType<typeof drizzle>;

const base = (now: number, createdBy = "SYSTEM_TEST") => ({
  created: now,
  createdBy,
  updated: null,
  updatedBy: null,
  deleted: null,
  deletedBy: null,
});

describe("a session for a group or with viewer aliases (#1248)", () => {
  let connection!: ReturnType<typeof postgres>;
  let db!: DbClient;
  let reconciler!: WideTableReconcilerService;
  let portalSql!: PortalSqlServiceImpl;

  let orgId!: string;
  let ownerId!: string;
  let viewerId!: string;
  let groupId!: string;
  let stationId!: string;
  let dealsEntityId!: string;
  /** The station's `deals` view, granted to the group. */
  let stationViewId!: string;
  /** The viewer's own slice of deals (amount > 50, `name` only). */
  let viewerViewId!: string;
  const mappingIdByKey = new Map<string, string>();

  const typed = () => db as Db;

  const grantRead = async (
    principalType: "user" | "group",
    principalId: string,
    viewId: string
  ) =>
    typed()
      .insert(schema.permissionGrants)
      .values({
        ...base(Date.now(), ownerId),
        id: generateId(),
        organizationId: orgId,
        principalType,
        principalId,
        effect: "allow",
        verb: "read",
        resourceType: "curated_view",
        resourceId: viewId,
        condition: null,
        conditionParam: null,
      } as never);

  beforeEach(async () => {
    if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL not set");
    connection = postgres(process.env.DATABASE_URL, { max: 4 });
    db = drizzle(connection, { schema });
    reconciler = new WideTableReconcilerService(
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      new WideTableStatementCache()
    );
    singletonStatementCache.clear();
    portalSql = new PortalSqlServiceImpl();
    await teardownOrg(typed());
    const now = Date.now();

    const owner = createUser(`auth0|${generateId()}`);
    const viewer = createUser(`auth0|${generateId()}`);
    ownerId = owner.id;
    viewerId = viewer.id;
    await typed()
      .insert(schema.users)
      .values([owner, viewer] as never);
    const org = createOrganization(owner.id);
    orgId = org.id;
    await typed()
      .insert(schema.organizations)
      .values(org as never);
    await new SeedService().seedRbacSystemPolicies(orgId, db);
    await typed()
      .insert(schema.organizationUsers)
      .values([
        createOrganizationUser(orgId, ownerId, { role: "owner" }),
        createOrganizationUser(orgId, viewerId),
      ] as never);

    groupId = generateId();
    await typed()
      .insert(schema.groups)
      .values({
        ...base(now, ownerId),
        id: groupId,
        organizationId: orgId,
        name: "Sales",
        description: null,
      } as never);

    const definitionId = generateId();
    await typed()
      .insert(schema.connectorDefinitions)
      .values({
        ...base(now),
        id: definitionId,
        slug: `test-pin-runs-as-${generateId().slice(0, 8)}`,
        display: "Connector",
        category: "crm",
        authType: "oauth2",
        configSchema: {},
        capabilityFlags: { read: true, write: true, sync: true },
        isActive: true,
        version: "1.0.0",
      } as never);
    const instanceId = generateId();
    await typed()
      .insert(schema.connectorInstances)
      .values({
        ...base(now),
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
    stationId = generateId();
    await typed()
      .insert(schema.stations)
      .values({
        ...base(now, ownerId),
        id: stationId,
        organizationId: orgId,
        name: "Station",
        description: null,
        toolPacks: ["data_query"],
      } as never);

    dealsEntityId = generateId();
    await typed()
      .insert(schema.connectorEntities)
      .values({
        ...base(now),
        id: dealsEntityId,
        organizationId: orgId,
        connectorInstanceId: instanceId,
        key: "deals",
        label: "Deals",
      } as never);
    mappingIdByKey.clear();
    for (const [i, [key, type]] of (
      [
        ["name", "string"],
        ["amount", "number"],
      ] as const
    ).entries()) {
      const columnDefinitionId = generateId();
      await typed()
        .insert(schema.columnDefinitions)
        .values({
          ...base(now),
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
      const mappingId = generateId();
      mappingIdByKey.set(key, mappingId);
      await typed()
        .insert(schema.fieldMappings)
        .values({
          ...base(now + i),
          id: mappingId,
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
      await typed()
        .insert(schema.entityRecords)
        .values({
          ...base(now),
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

    // The station's `deals` view: every row and column, read by the group.
    stationViewId = await attachCuratedView(typed(), {
      stationId,
      organizationId: orgId,
      connectorEntityId: dealsEntityId,
      key: "deals",
      label: "Deals",
      createdBy: ownerId,
    });
    await grantRead("group", groupId, stationViewId);

    // The viewer's slice: not on the station, big deals only, `name` only.
    viewerViewId = generateId();
    await typed()
      .insert(schema.curatedViews)
      .values({
        ...base(now, ownerId),
        id: viewerViewId,
        organizationId: orgId,
        connectorEntityId: dealsEntityId,
        key: "my_deals",
        label: "My deals",
        description: null,
        filter: {
          combinator: "and",
          conditions: [{ field: "amount", operator: "gt", value: 50 }],
        },
      } as never);
    await typed()
      .insert(schema.curatedViewFieldMappings)
      .values({
        ...base(now, ownerId),
        id: generateId(),
        organizationId: orgId,
        curatedViewId: viewerViewId,
        fieldMappingId: mappingIdByKey.get("name")!,
      } as never);
  });

  afterEach(async () => {
    try {
      await reconciler.dropTable(dealsEntityId, db);
    } catch {
      /* ignore */
    }
    singletonStatementCache.clear();
    await connection.end();
  });

  const asGroup = (): SessionPrincipal => ({ type: "group", groupId });
  const asViewer = (): SessionPrincipal => ({
    type: "user",
    userId: viewerId,
  });
  const aliasDeals = (): SessionOptions => ({
    aliases: [{ key: "deals", curatedViewId: viewerViewId }],
  });

  const sessionKeys = async (p: SessionPrincipal, opts?: SessionOptions) =>
    [
      ...(
        await portalSql.resolveViewsForSession(
          stationScope(stationId),
          orgId,
          p,
          db,
          opts
        )
      ).viewMap.keys(),
    ]
      .filter((k) => !k.startsWith("_meta"))
      .sort();

  const run = async (
    principal: SessionPrincipal,
    sqlText: string,
    session?: SessionOptions
  ) => {
    const res = await portalSql.runSqlQuery({
      userId: viewerId,
      principal,
      session,
      sql: sqlText,
      stationId,
      organizationId: orgId,
    });
    return ("rows" in res ? res.rows : []) as Array<Record<string, unknown>>;
  };

  it("a group's session is the station views the group reads, and runs", async () => {
    expect(await sessionKeys(asGroup())).toEqual(["deals"]);
    const rows = await run(
      asGroup(),
      `SELECT "c_name" AS name FROM deals ORDER BY "c_name"`
    );
    expect(rows.map((r) => r.name)).toEqual(["big", "small"]);
  });

  it("the group's access is its own: a viewer outside it reads nothing", async () => {
    expect(await sessionKeys(asViewer())).toEqual([]);
  });

  it("refuses a deleted group", async () => {
    await typed()
      .update(schema.groups)
      .set({ deleted: Date.now(), deletedBy: ownerId })
      .where(sql`${schema.groups.id} = ${groupId}`);
    await expect(
      portalSql.resolveViewsForSession(
        stationScope(stationId),
        orgId,
        asGroup(),
        db
      )
    ).rejects.toBeInstanceOf(GroupNotFoundForPrincipalError);
  });

  it("an alias serves the viewer's readable view under the recorded key", async () => {
    await grantRead("user", viewerId, viewerViewId);
    expect(await sessionKeys(asViewer(), aliasDeals())).toEqual(["deals"]);
    const rows = await run(
      asViewer(),
      `SELECT "c_name" AS name FROM deals`,
      aliasDeals()
    );
    expect(rows.map((r) => r.name)).toEqual(["big"]);
  });

  it("an alias replaces the station view with its key, even one the viewer reads", async () => {
    await grantRead("user", viewerId, stationViewId);
    await grantRead("user", viewerId, viewerViewId);
    const rows = await run(
      asViewer(),
      `SELECT "c_name" AS name FROM deals`,
      aliasDeals()
    );
    expect(rows.map((r) => r.name)).toEqual(["big"]);
  });

  it("an unreadable alias is dropped, and takes the station view with it", async () => {
    await grantRead("user", viewerId, stationViewId);
    expect(await sessionKeys(asViewer())).toEqual(["deals"]);
    expect(await sessionKeys(asViewer(), aliasDeals())).toEqual([]);
    await expect(
      run(asViewer(), `SELECT "c_name" AS name FROM deals`, aliasDeals())
    ).rejects.toMatchObject({ details: { reason: STALE_REFERENCE } });
  });

  it("an alias in another org is never served", async () => {
    const otherOrg = createOrganization(ownerId, { name: "Other" });
    await typed()
      .insert(schema.organizations)
      .values(otherOrg as never);
    await typed()
      .update(schema.curatedViews)
      .set({ organizationId: otherOrg.id })
      .where(sql`${schema.curatedViews.id} = ${viewerViewId}`);
    await grantRead("user", viewerId, viewerViewId);
    expect(await sessionKeys(asViewer(), aliasDeals())).toEqual([]);
  });

  it("a stand-in missing a column the SQL reads is a stale reference", async () => {
    await grantRead("user", viewerId, viewerViewId);
    await expect(
      run(asViewer(), `SELECT "c_name", "c_amount" FROM deals`, aliasDeals())
    ).rejects.toMatchObject({ details: { reason: STALE_REFERENCE } });
  });
});
