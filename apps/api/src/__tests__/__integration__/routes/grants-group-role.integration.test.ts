import {
  jest,
  describe,
  it,
  expect,
  beforeAll,
  afterEach,
  afterAll,
} from "@jest/globals";
import request from "supertest";
import { Request, Response, NextFunction } from "express";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { and, eq, isNull } from "drizzle-orm";
import { PermissionGrantModelFactory } from "@portalai/core/models";

import * as schema from "../../../db/schema/index.js";
import { ApiCode } from "../../../constants/api-codes.constants.js";
import { SystemUtilities } from "../../../utils/system.util.js";
import { entityLockKey } from "../../../db/advisory-lock.util.js";
import {
  createUser,
  createOrganization,
  createOrganizationUser,
  generateId,
  teardownOrg,
  seedRbacForOrg,
} from "../utils/application.util.js";

/**
 * #845: a station, pin or curated view shared with a group or a role gives
 * every group member and role holder exactly that access, through every
 * read path, and changes the moment membership does.
 *
 * Each request acts as the user its `x-test-sub` header names, so one test
 * can compare the sharer, a group member, a role holder and an outsider.
 */
const OWNER_AUTH0 = "auth0|gr-owner";

jest.unstable_mockModule("../../../middleware/auth.middleware.js", () => ({
  jwtCheck: (req: Request, _res: Response, next: NextFunction) => {
    if (req.headers.authorization) {
      const sub = (req.headers["x-test-sub"] as string) ?? OWNER_AUTH0;
      req.auth = { payload: { sub } } as never;
    }
    next();
  },
}));
jest.unstable_mockModule("../../../services/auth0.service.js", () => ({
  Auth0Service: {
    hasAccessToken: jest.fn(),
    getAccessToken: jest.fn(),
    getAuth0UserProfile: jest.fn(),
  },
}));

const { app } = await import("../../../app.js");
const { GrantService } = await import("../../../services/grant.service.js");

const SYSTEM = SystemUtilities.id.system;

describe("sharing with groups and roles (#845)", () => {
  let connection: ReturnType<typeof postgres>;
  let db: ReturnType<typeof drizzle>;

  beforeAll(() => {
    connection = postgres(process.env.DATABASE_URL as string, { max: 1 });
    db = drizzle(connection, { schema });
  });
  afterEach(async () => {
    await new Promise((r) => setTimeout(r, 150)); // let fail-open audits land
    await teardownOrg(db);
    await db.delete(schema.tiers).where(eq(schema.tiers.createdBy, "GR_TEST"));
  });
  afterAll(async () => {
    await connection.end();
  });

  const base = (createdBy: string) => ({
    created: Date.now(),
    createdBy,
    updated: null,
    updatedBy: null,
    deleted: null,
    deletedBy: null,
  });

  interface Fixture {
    orgId: string;
    ownerId: string;
    /** In the group. */
    inGroup: { id: string; sub: string };
    /** Holds the custom role. */
    withRole: { id: string; sub: string };
    /** Neither. */
    outsider: { id: string; sub: string };
    groupId: string;
    roleId: string;
  }

  async function addUser(orgId: string, role: "owner" | "member") {
    const sub = `auth0|gr-${generateId()}`;
    const u = createUser(sub);
    await db.insert(schema.users).values(u as never);
    await db.insert(schema.organizationUsers).values(
      createOrganizationUser(orgId, u.id, {
        role,
        lastLogin: Date.now(),
      }) as never
    );
    return { id: u.id, sub };
  }

  async function seed(): Promise<Fixture> {
    const owner = createUser(OWNER_AUTH0);
    await db.insert(schema.users).values(owner as never);
    const org = createOrganization(owner.id);
    await db.insert(schema.organizations).values(org as never);
    await seedRbacForOrg(db as never, org.id);
    await db.insert(schema.organizationUsers).values(
      createOrganizationUser(org.id, owner.id, {
        role: "owner",
        lastLogin: Date.now(),
      }) as never
    );
    const inGroup = await addUser(org.id, "member");
    const withRole = await addUser(org.id, "member");
    const outsider = await addUser(org.id, "member");

    const groupId = generateId();
    await db.insert(schema.groups).values({
      id: groupId,
      organizationId: org.id,
      name: "Finance analysts",
      description: null,
      sourcePortalId: null,
      ...base(owner.id),
    } as never);
    await addToGroup(org.id, groupId, inGroup.id);

    const roleId = generateId();
    await db.insert(schema.roles).values({
      id: roleId,
      organizationId: org.id,
      name: "Finance lead",
      slug: "finance-lead",
      kind: "custom",
      sourcePortalId: null,
      ...base(owner.id),
    } as never);
    await assignRole(org.id, roleId, withRole.id);

    return {
      orgId: org.id,
      ownerId: owner.id,
      inGroup,
      withRole,
      outsider,
      groupId,
      roleId,
    };
  }

  async function addToGroup(orgId: string, groupId: string, userId: string) {
    await db.insert(schema.userGroup).values({
      id: generateId(),
      organizationId: orgId,
      groupId,
      userId,
      ...base(SYSTEM),
    } as never);
  }

  async function removeFromGroup(groupId: string, userId: string) {
    await db
      .update(schema.userGroup)
      .set({ deleted: Date.now(), deletedBy: SYSTEM } as never)
      .where(
        and(
          eq(schema.userGroup.groupId, groupId),
          eq(schema.userGroup.userId, userId),
          isNull(schema.userGroup.deleted)
        )
      );
  }

  async function assignRole(orgId: string, roleId: string, userId: string) {
    await db.insert(schema.userRole).values({
      id: generateId(),
      organizationId: orgId,
      roleId,
      userId,
      ...base(SYSTEM),
    } as never);
  }

  async function stripRole(roleId: string, userId: string) {
    await db
      .update(schema.userRole)
      .set({ deleted: Date.now(), deletedBy: SYSTEM } as never)
      .where(
        and(
          eq(schema.userRole.roleId, roleId),
          eq(schema.userRole.userId, userId),
          isNull(schema.userRole.deleted)
        )
      );
  }

  async function addStation(orgId: string, createdBy: string) {
    const id = generateId();
    await db.insert(schema.stations).values({
      id,
      organizationId: orgId,
      name: `st-${id.slice(0, 6)}`,
      description: null,
      ...base(createdBy),
    } as never);
    return id;
  }

  async function addPin(orgId: string, createdBy: string) {
    const stationId = await addStation(orgId, SYSTEM);
    const portalId = generateId();
    await db.insert(schema.portals).values({
      id: portalId,
      organizationId: orgId,
      stationId,
      name: "Portal",
      lastOpened: null,
      ...base(createdBy),
    } as never);
    const id = generateId();
    await db.insert(schema.portalResults).values({
      id,
      organizationId: orgId,
      stationId,
      portalId,
      name: `Pin ${id.slice(0, 6)}`,
      type: "text",
      content: { text: "hello" },
      ...base(createdBy),
      definerPrincipalType: "user",
      definerPrincipalId: createdBy,
    } as never);
    return id;
  }

  async function addCuratedView(orgId: string, createdBy: string) {
    const connDefId = generateId();
    await db.insert(schema.connectorDefinitions).values({
      id: connDefId,
      slug: `cd-${connDefId.slice(0, 8)}`,
      display: "CD",
      category: "crm",
      authType: "oauth2",
      configSchema: {},
      capabilityFlags: { read: true, write: true, sync: true },
      isActive: true,
      version: "1.0.0",
      ...base(createdBy),
    } as never);
    const instId = generateId();
    await db.insert(schema.connectorInstances).values({
      id: instId,
      connectorDefinitionId: connDefId,
      organizationId: orgId,
      name: "Inst",
      status: "active",
      config: {},
      credentials: null,
      lastSyncAt: null,
      lastErrorMessage: null,
      enabledCapabilityFlags: { read: true, write: true, sync: true },
      ...base(createdBy),
    } as never);
    const entityId = generateId();
    await db.insert(schema.connectorEntities).values({
      id: entityId,
      organizationId: orgId,
      connectorInstanceId: instId,
      key: `e-${entityId.slice(0, 6)}`,
      label: "E",
      ...base(createdBy),
    } as never);
    const viewId = generateId();
    await db.insert(schema.curatedViews).values({
      id: viewId,
      organizationId: orgId,
      connectorEntityId: entityId,
      key: `v-${viewId.slice(0, 6)}`,
      label: "V",
      description: null,
      filter: null,
      ...base(createdBy),
    } as never);
    return viewId;
  }

  const as = (sub: string) => ({
    get: (path: string) =>
      request(app)
        .get(path)
        .set("Authorization", "Bearer t")
        .set("x-test-sub", sub),
    post: (path: string, body: object) =>
      request(app)
        .post(path)
        .set("Authorization", "Bearer t")
        .set("x-test-sub", sub)
        .send(body),
    put: (path: string, body: object) =>
      request(app)
        .put(path)
        .set("Authorization", "Bearer t")
        .set("x-test-sub", sub)
        .send(body),
    delete: (path: string) =>
      request(app)
        .delete(path)
        .set("Authorization", "Bearer t")
        .set("x-test-sub", sub),
  });
  const owner = as(OWNER_AUTH0);

  const TYPES = {
    station: { path: "/api/stations", list: "stations", row: "station" },
    pin: {
      path: "/api/portal-results",
      list: "portalResults",
      row: "portalResult",
    },
    curated_view: {
      path: "/api/curated-views",
      list: "curatedViews",
      row: "curatedView",
    },
  } as const;
  type ShareType = keyof typeof TYPES;

  /** What `sub` sees of the object: its capabilities, or null when absent
   *  from both the by-id read and the list. */
  async function seenBy(sub: string, type: ShareType, id: string) {
    const t = TYPES[type];
    const one = await as(sub).get(`${t.path}/${id}`);
    const list = await as(sub).get(`${t.path}?limit=100`);
    expect(list.status).toBe(200);
    const listed = (
      list.body.payload[t.list] as { id: string; capabilities: object }[]
    ).find((r) => r.id === id);
    if (one.status === 404) {
      expect(listed).toBeUndefined();
      return null;
    }
    expect(one.status).toBe(200);
    expect(listed?.capabilities).toEqual(one.body.payload[t.row].capabilities);
    return one.body.payload[t.row].capabilities as Record<string, boolean>;
  }

  // #1248: a pin also carries `publish`, which a share never grants.
  const caps = (type: ShareType, write: boolean) => ({
    read: true,
    write,
    delete: false,
    share: false,
    ...(type === "pin" ? { publish: false } : {}),
  });

  async function seedObject(type: ShareType, orgId: string, by: string) {
    if (type === "station") return addStation(orgId, by);
    if (type === "pin") return addPin(orgId, by);
    return addCuratedView(orgId, by);
  }

  describe.each(["station", "pin", "curated_view"] as const)("%s", (type) => {
    it("shared with a group at read: members read it, nobody else does", async () => {
      const fx = await seed();
      const id = await seedObject(type, fx.orgId, fx.ownerId);
      const res = await owner.post("/api/grants", {
        resourceType: type,
        resourceId: id,
        grantee: { type: "group", groupId: fx.groupId },
        access: "read",
      });
      expect(res.status).toBe(200);
      expect(res.body.payload.grant).toMatchObject({
        principalType: "group",
        principalId: fx.groupId,
        access: "read",
      });

      expect(await seenBy(fx.inGroup.sub, type, id)).toEqual(caps(type, false));
      expect(await seenBy(fx.withRole.sub, type, id)).toBeNull();
      expect(await seenBy(fx.outsider.sub, type, id)).toBeNull();
    });

    it("shared with a role at read-write: holders write it, never delete or share", async () => {
      const fx = await seed();
      const id = await seedObject(type, fx.orgId, fx.ownerId);
      const res = await owner.post("/api/grants", {
        resourceType: type,
        resourceId: id,
        grantee: { type: "role", roleId: fx.roleId },
        access: "read-write",
      });
      expect(res.status).toBe(200);
      expect(res.body.payload.grant).toMatchObject({
        principalType: "role",
        principalId: fx.roleId,
        access: "read-write",
      });

      expect(await seenBy(fx.withRole.sub, type, id)).toEqual(caps(type, true));
      expect(await seenBy(fx.inGroup.sub, type, id)).toBeNull();
      expect(await seenBy(fx.outsider.sub, type, id)).toBeNull();
    });
  });

  it("never conveys more than the sharer's own access", async () => {
    const fx = await seed();
    const station = await addStation(fx.orgId, fx.ownerId);
    // The outsider may share the station and read it, but not write it.
    for (const verb of ["share", "read"] as const) {
      await db.insert(schema.permissionGrants).values(
        new PermissionGrantModelFactory()
          .create("system")
          .update({
            organizationId: fx.orgId,
            principalType: "user",
            principalId: fx.outsider.id,
            effect: "allow",
            verb,
            resourceType: "station",
            resourceId: station,
            condition: null,
          })
          .parse() as never
      );
    }
    const sharer = as(fx.outsider.sub);
    const bad = await sharer.post("/api/grants", {
      resourceType: "station",
      resourceId: station,
      grantee: { type: "group", groupId: fx.groupId },
      access: "read-write",
    });
    expect(bad.status).toBe(403);
    expect(bad.body.code).toBe(ApiCode.RBAC_GRANT_EXCEEDS_BOUNDARY);

    const ok = await sharer.post("/api/grants", {
      resourceType: "station",
      resourceId: station,
      grantee: { type: "group", groupId: fx.groupId },
      access: "read",
    });
    expect(ok.status).toBe(200);
  });

  it("joining or leaving the group changes access on the next request", async () => {
    const fx = await seed();
    const station = await addStation(fx.orgId, fx.ownerId);
    await owner.post("/api/grants", {
      resourceType: "station",
      resourceId: station,
      grantee: { type: "group", groupId: fx.groupId },
      access: "read",
    });

    await addToGroup(fx.orgId, fx.groupId, fx.outsider.id);
    expect(await seenBy(fx.outsider.sub, "station", station)).toEqual(
      caps("station", false)
    );

    await removeFromGroup(fx.groupId, fx.inGroup.id);
    expect(await seenBy(fx.inGroup.sub, "station", station)).toBeNull();
  });

  it("gaining or losing the role changes access on the next request", async () => {
    const fx = await seed();
    const station = await addStation(fx.orgId, fx.ownerId);
    await owner.post("/api/grants", {
      resourceType: "station",
      resourceId: station,
      grantee: { type: "role", roleId: fx.roleId },
      access: "read",
    });

    await assignRole(fx.orgId, fx.roleId, fx.outsider.id);
    expect(await seenBy(fx.outsider.sub, "station", station)).toEqual(
      caps("station", false)
    );

    await stripRole(fx.roleId, fx.withRole.id);
    expect(await seenBy(fx.withRole.sub, "station", station)).toBeNull();
  });

  it("revoking a group share removes access for every member at once", async () => {
    const fx = await seed();
    await addToGroup(fx.orgId, fx.groupId, fx.outsider.id);
    const station = await addStation(fx.orgId, fx.ownerId);
    const res = await owner.post("/api/grants", {
      resourceType: "station",
      resourceId: station,
      grantee: { type: "group", groupId: fx.groupId },
      access: "read-write",
    });
    const revoke = await owner.delete(
      `/api/grants/${res.body.payload.grant.id}`
    );
    expect(revoke.status).toBe(200);
    expect(await seenBy(fx.inGroup.sub, "station", station)).toBeNull();
    expect(await seenBy(fx.outsider.sub, "station", station)).toBeNull();
  });

  it("a conditional share to a group applies only while its access is unchanged", async () => {
    const fx = await seed();
    const station = await addStation(fx.orgId, fx.ownerId);
    const grantee = { type: "group", groupId: fx.groupId };
    await owner.post("/api/grants", {
      resourceType: "station",
      resourceId: station,
      grantee,
      access: "read-write",
    });

    const stale = await owner.post("/api/grants", {
      resourceType: "station",
      resourceId: station,
      grantee,
      access: "read",
      expectedAccess: "none",
    });
    expect(stale.status).toBe(409);
    expect(stale.body.code).toBe(ApiCode.GRANT_SHARE_CHANGED);
    expect(stale.body.details).toEqual({ currentAccess: "read-write" });

    const undo = await owner.post("/api/grants", {
      resourceType: "station",
      resourceId: station,
      grantee,
      access: "read",
      expectedAccess: "read-write",
    });
    expect(undo.status).toBe(200);
    expect(undo.body.payload.replaced).toEqual({ access: "read-write" });
  });

  it("a role grantee naming the base member role is the team share", async () => {
    const fx = await seed();
    const station = await addStation(fx.orgId, fx.ownerId);
    const res = await owner.post("/api/grants", {
      resourceType: "station",
      resourceId: station,
      grantee: { type: "role", roleId: `sysrole:${fx.orgId}:member` },
      access: "read",
    });
    expect(res.status).toBe(200);
    expect(res.body.payload.grant).toMatchObject({
      principalType: "role",
      principalId: `sysrole:${fx.orgId}:member`,
      principalLabel: "The team",
    });
    // Sharing with the team now replaces it rather than adding a second.
    const team = await owner.post("/api/grants", {
      resourceType: "station",
      resourceId: station,
      grantee: { type: "team" },
      access: "read-write",
    });
    expect(team.body.payload.replaced).toEqual({ access: "read" });
  });

  it("the share list names each group and role share, the team, and a removed group", async () => {
    const fx = await seed();
    const station = await addStation(fx.orgId, fx.ownerId);
    for (const grantee of [
      { type: "group", groupId: fx.groupId },
      { type: "role", roleId: fx.roleId },
      { type: "team" },
      { type: "user", userId: fx.outsider.id },
    ]) {
      const res = await owner.post("/api/grants", {
        resourceType: "station",
        resourceId: station,
        grantee,
        access: "read",
      });
      expect(res.status).toBe(200);
    }
    // A grant written before group deletes cleared them (a dangling row).
    await db.insert(schema.permissionGrants).values(
      new PermissionGrantModelFactory()
        .create("system")
        .update({
          organizationId: fx.orgId,
          principalType: "group",
          principalId: "deleted-group",
          effect: "allow",
          verb: "read",
          resourceType: "station",
          resourceId: station,
          condition: null,
        })
        .parse() as never
    );

    const list = await owner.get(
      `/api/grants?resourceType=station&resourceId=${station}`
    );
    expect(list.status).toBe(200);
    const byPrincipal = Object.fromEntries(
      (
        list.body.payload.grants as {
          principalType: string;
          principalId: string;
          principalLabel: string;
        }[]
      ).map((g) => [`${g.principalType}:${g.principalId}`, g.principalLabel])
    );
    expect(byPrincipal[`group:${fx.groupId}`]).toBe("Finance analysts");
    expect(byPrincipal[`role:${fx.roleId}`]).toBe("Finance lead");
    expect(byPrincipal[`role:sysrole:${fx.orgId}:member`]).toBe("The team");
    expect(byPrincipal["group:deleted-group"]).toBe("Removed group");
    expect(byPrincipal[`user:${fx.outsider.id}`]).toBeDefined();
  });

  /** Group and role authoring needs the custom-RBAC entitlement. */
  async function entitle(orgId: string) {
    const slug = `gr-tier-${generateId()}`;
    await db.insert(schema.tiers).values({
      id: generateId(),
      created: Date.now(),
      createdBy: "GR_TEST",
      slug,
      displayName: "GR Test Tier",
      customRbac: true,
    } as never);
    await db
      .update(schema.organizations)
      .set({ tier: slug })
      .where(eq(schema.organizations.id, orgId));
  }

  const grantsNaming = (orgId: string, principalId: string) =>
    db
      .select()
      .from(schema.permissionGrants)
      .where(
        and(
          eq(schema.permissionGrants.organizationId, orgId),
          eq(schema.permissionGrants.principalId, principalId)
        )
      );

  describe("deleting a group or role removes its shares", () => {
    it("a group delete clears its grants, so the share list no longer shows it", async () => {
      const fx = await seed();
      await entitle(fx.orgId);
      const station = await addStation(fx.orgId, fx.ownerId);
      const view = await addCuratedView(fx.orgId, fx.ownerId);
      for (const [type, id] of [
        ["station", station],
        ["curated_view", view],
      ]) {
        await owner.post("/api/grants", {
          resourceType: type,
          resourceId: id,
          grantee: { type: "group", groupId: fx.groupId },
          access: "read",
        });
      }
      expect(await grantsNaming(fx.orgId, fx.groupId)).toHaveLength(2);

      const del = await owner.delete(`/api/groups/${fx.groupId}`);
      expect(del.status).toBe(200);
      expect(await grantsNaming(fx.orgId, fx.groupId)).toHaveLength(0);
      const list = await owner.get(
        `/api/grants?resourceType=station&resourceId=${station}`
      );
      expect(list.body.payload.grants).toEqual([]);

      await new Promise((r) => setTimeout(r, 150)); // the audit is fail-open
      const [entry] = await db
        .select()
        .from(schema.auditLog)
        .where(
          and(
            eq(schema.auditLog.organizationId, fx.orgId),
            eq(schema.auditLog.action, "group.delete")
          )
        );
      expect(entry?.metadata).toMatchObject({ grantsRemoved: 2 });
    });

    it("a custom role delete clears its grants; the team's share stays", async () => {
      const fx = await seed();
      await entitle(fx.orgId);
      const station = await addStation(fx.orgId, fx.ownerId);
      await owner.post("/api/grants", {
        resourceType: "station",
        resourceId: station,
        grantee: { type: "role", roleId: fx.roleId },
        access: "read-write",
      });
      await owner.post("/api/grants", {
        resourceType: "station",
        resourceId: station,
        grantee: { type: "team" },
        access: "read",
      });

      const del = await owner.delete(`/api/roles/${fx.roleId}`);
      expect(del.status).toBe(200);
      expect(await grantsNaming(fx.orgId, fx.roleId)).toHaveLength(0);
      const list = await owner.get(
        `/api/grants?resourceType=station&resourceId=${station}`
      );
      expect(
        (list.body.payload.grants as { principalLabel: string }[]).map(
          (g) => g.principalLabel
        )
      ).toEqual(["The team"]);
    });

    it("a share waiting on a group's delete is refused once the delete commits", async () => {
      const fx = await seed();
      const station = await addStation(fx.orgId, fx.ownerId);
      // A second connection plays the delete: it holds the group's principal
      // lock, deletes the group, and commits only after the share has begun.
      const other = postgres(process.env.DATABASE_URL as string, { max: 1 });
      try {
        let release!: () => void;
        const held = new Promise<void>((r) => (release = r));
        let locked!: () => void;
        const isLocked = new Promise<void>((r) => (locked = r));
        const deleting = other.begin(async (tx) => {
          const key = entityLockKey(
            ["grant-principal", fx.orgId, "group", fx.groupId].join(":")
          );
          await tx`SELECT pg_advisory_xact_lock(${key.toString()}::bigint)`;
          await tx`UPDATE groups SET deleted = ${Date.now()} WHERE id = ${fx.groupId}`;
          locked();
          await held;
        });
        await isLocked;
        const sharing = owner.post("/api/grants", {
          resourceType: "station",
          resourceId: station,
          grantee: { type: "group", groupId: fx.groupId },
          access: "read",
        });
        const response = sharing.then((r) => r);
        await new Promise((r) => setTimeout(r, 300));
        release();
        await deleting;
        const res = await response;
        expect(res.status).toBe(404);
        expect(res.body.code).toBe(ApiCode.RBAC_GRANTEE_NOT_FOUND);
        expect(await grantsNaming(fx.orgId, fx.groupId)).toHaveLength(0);
      } finally {
        await other.end();
      }
    });
  });

  describe("member lists reveal only the groups and roles a caller can read", () => {
    async function hideFromMembers(
      orgId: string,
      resourceType: "group" | "role",
      resourceId: string
    ) {
      const policyId = generateId();
      await db.insert(schema.permissionPolicies).values({
        id: policyId,
        organizationId: orgId,
        name: `Hide ${resourceId}`,
        kind: "custom",
        description: null,
        sourcePortalId: null,
        ...base(SYSTEM),
      } as never);
      await db.insert(schema.permissionStatements).values({
        id: generateId(),
        organizationId: orgId,
        policyId,
        effect: "deny",
        verb: "read",
        resourceType,
        resourceId,
        condition: null,
        ...base(SYSTEM),
      } as never);
      await db.insert(schema.policyAttachments).values({
        id: generateId(),
        organizationId: orgId,
        policyId,
        principalType: "role",
        principalId: `sysrole:${orgId}:member`,
        ...base(SYSTEM),
      } as never);
    }

    it("by default a member reads a group's members and everyone's groups", async () => {
      const fx = await seed();
      const roster = await as(fx.outsider.sub).get(
        `/api/groups/${fx.groupId}/members`
      );
      expect(roster.status).toBe(200);
      const members = await as(fx.outsider.sub).get(
        "/api/organization/members"
      );
      const row = (
        members.body.payload.members as {
          userId: string;
          groupIds: string[];
          roleSlugs: string[];
        }[]
      ).find((m) => m.userId === fx.inGroup.id);
      expect(row?.groupIds).toEqual([fx.groupId]);
      const holder = (
        members.body.payload.members as {
          userId: string;
          roleSlugs: string[];
        }[]
      ).find((m) => m.userId === fx.withRole.id);
      expect(holder?.roleSlugs).toEqual(
        expect.arrayContaining(["finance-lead"])
      );
    });

    it("a denied group's members answer 404 and it leaves every member's groupIds", async () => {
      const fx = await seed();
      await hideFromMembers(fx.orgId, "group", fx.groupId);
      await hideFromMembers(fx.orgId, "role", fx.roleId);

      const roster = await as(fx.outsider.sub).get(
        `/api/groups/${fx.groupId}/members`
      );
      expect(roster.status).toBe(404);
      const missing = await as(fx.outsider.sub).get(`/api/groups/nope/members`);
      expect(roster.body.code).toBe(missing.body.code);

      const members = await as(fx.outsider.sub).get(
        "/api/organization/members"
      );
      const rows = members.body.payload.members as {
        userId: string;
        groupIds: string[];
        roleSlugs: string[];
      }[];
      expect(rows.find((m) => m.userId === fx.inGroup.id)?.groupIds).toEqual(
        []
      );
      const holder = rows.find((m) => m.userId === fx.withRole.id);
      expect(holder?.roleSlugs).not.toContain("finance-lead");

      // The owner still sees both.
      const ownerView = await owner.get("/api/organization/members");
      const ownerRow = (
        ownerView.body.payload.members as {
          userId: string;
          groupIds: string[];
        }[]
      ).find((m) => m.userId === fx.inGroup.id);
      expect(ownerRow?.groupIds).toEqual([fx.groupId]);
    });
  });

  describe("GET /api/grants/grantees", () => {
    type Option = { grantee: Record<string, string>; label: string };
    const search = async (sub: string, query = "") => {
      const res = await as(sub).get(`/api/grants/grantees${query}`);
      expect(res.status).toBe(200);
      return res.body.payload.options as Option[];
    };

    it("lists the team, then members, groups and roles, for any member", async () => {
      const fx = await seed();
      const options = await search(fx.outsider.sub);
      const kinds = options.map((o) => o.grantee.type);
      expect(kinds[0]).toBe("team");
      // Kinds come in order: team, users, groups, roles.
      const order = ["team", "user", "group", "role"];
      expect(
        [...kinds].sort((a, b) => order.indexOf(a) - order.indexOf(b))
      ).toEqual(kinds);
      expect(options).toEqual(
        expect.arrayContaining([
          { grantee: { type: "team" }, label: "The team" },
          {
            grantee: { type: "group", groupId: fx.groupId },
            label: "Finance analysts",
          },
          {
            grantee: { type: "role", roleId: fx.roleId },
            label: "Finance lead",
          },
          {
            grantee: { type: "user", userId: fx.inGroup.id },
            label: expect.any(String),
          },
        ])
      );
      // No built-in role is listed: the member role is the team, and owner
      // and admin already reach everything a share could grant.
      expect(
        options.filter(
          (o) =>
            o.grantee.type === "role" && o.grantee.roleId.startsWith("sysrole:")
        )
      ).toEqual([]);
    });

    it("searches by name, omits the team when it doesn't match, and caps", async () => {
      const fx = await seed();
      const fin = await search(fx.outsider.sub, "?q=finance");
      expect(fin.map((o) => o.label).sort()).toEqual([
        "Finance analysts",
        "Finance lead",
      ]);
      const team = await search(fx.outsider.sub, "?q=team");
      expect(team[0]).toEqual({ grantee: { type: "team" }, label: "The team" });
      // "admin" and "owner" match by name but are never offered.
      for (const q of ["admin", "owner", "member"]) {
        const opts = await search(fx.outsider.sub, `?q=${q}`);
        expect(opts.filter((o) => o.grantee.type === "role")).toEqual([]);
      }
      const capped = await search(fx.outsider.sub, "?limit=2");
      expect(capped).toHaveLength(2);
    });

    it("finds a member by email", async () => {
      const fx = await seed();
      await db
        .update(schema.users)
        .set({ email: "pat.finance@example.com" } as never)
        .where(eq(schema.users.id, fx.inGroup.id));
      const options = await search(fx.outsider.sub, "?q=pat.fin");
      expect(options).toEqual([
        {
          grantee: { type: "user", userId: fx.inGroup.id },
          label: "pat.finance@example.com",
        },
      ]);
    });

    it("omits a group or role a deny hides from the caller", async () => {
      const fx = await seed();
      for (const [type, id] of [
        ["group", fx.groupId],
        ["role", fx.roleId],
      ] as const) {
        const policyId = generateId();
        await db.insert(schema.permissionPolicies).values({
          id: policyId,
          organizationId: fx.orgId,
          name: `Hide ${id}`,
          kind: "custom",
          description: null,
          sourcePortalId: null,
          ...base(SYSTEM),
        } as never);
        await db.insert(schema.permissionStatements).values({
          id: generateId(),
          organizationId: fx.orgId,
          policyId,
          effect: "deny",
          verb: "read",
          resourceType: type,
          resourceId: id,
          condition: null,
          ...base(SYSTEM),
        } as never);
        await db.insert(schema.policyAttachments).values({
          id: generateId(),
          organizationId: fx.orgId,
          policyId,
          principalType: "role",
          principalId: `sysrole:${fx.orgId}:member`,
          ...base(SYSTEM),
        } as never);
      }
      const options = await search(fx.outsider.sub, "?q=finance");
      expect(options).toEqual([]);
      const ownerOptions = await search(OWNER_AUTH0, "?q=finance");
      expect(ownerOptions).toHaveLength(2);
    });

    it("refuses a malformed query", async () => {
      await seed();
      const res = await owner.get("/api/grants/grantees?limit=500");
      expect(res.status).toBe(400);
      expect(res.body.code).toBe(ApiCode.GRANT_INVALID_QUERY);
    });
  });

  describe("a group or role hidden from the editor (code review)", () => {
    /** Deny the owner read on one group or role; deny beats their `* *`. */
    async function hideFromOwner(
      orgId: string,
      resourceType: "group" | "role",
      resourceId: string
    ) {
      const policyId = generateId();
      await db.insert(schema.permissionPolicies).values({
        id: policyId,
        organizationId: orgId,
        name: `Hide ${resourceId}`,
        kind: "custom",
        description: null,
        sourcePortalId: null,
        ...base(SYSTEM),
      } as never);
      await db.insert(schema.permissionStatements).values({
        id: generateId(),
        organizationId: orgId,
        policyId,
        effect: "deny",
        verb: "read",
        resourceType,
        resourceId,
        condition: null,
        ...base(SYSTEM),
      } as never);
      await db.insert(schema.policyAttachments).values({
        id: generateId(),
        organizationId: orgId,
        policyId,
        principalType: "role",
        principalId: `sysrole:${orgId}:owner`,
        ...base(SYSTEM),
      } as never);
    }

    const liveGroupIds = async (userId: string) =>
      (
        await db
          .select({ groupId: schema.userGroup.groupId })
          .from(schema.userGroup)
          .where(
            and(
              eq(schema.userGroup.userId, userId),
              isNull(schema.userGroup.deleted)
            )
          )
      )
        .map((r) => r.groupId)
        .sort();

    const liveRoleIds = async (userId: string) =>
      (
        await db
          .select({ roleId: schema.userRole.roleId })
          .from(schema.userRole)
          .where(
            and(
              eq(schema.userRole.userId, userId),
              isNull(schema.userRole.deleted)
            )
          )
      ).map((r) => r.roleId);

    it("saving a member's groups keeps the ones the editor can't see", async () => {
      const fx = await seed();
      await entitle(fx.orgId);
      const other = generateId();
      await db.insert(schema.groups).values({
        id: other,
        organizationId: fx.orgId,
        name: "Ops",
        description: null,
        sourcePortalId: null,
        ...base(fx.ownerId),
      } as never);
      await hideFromOwner(fx.orgId, "group", fx.groupId);

      const res = await owner.put(
        `/api/organization/members/${fx.inGroup.id}/groups`,
        { groupIds: [other] }
      );
      expect(res.status).toBe(200);
      expect(await liveGroupIds(fx.inGroup.id)).toEqual(
        [fx.groupId, other].sort()
      );
    });

    it("saving a member's roles keeps the custom roles the editor can't see", async () => {
      const fx = await seed();
      await hideFromOwner(fx.orgId, "role", fx.roleId);

      const res = await owner.put(
        `/api/organization/members/${fx.withRole.id}/roles`,
        { roleSlugs: ["member"] }
      );
      expect(res.status).toBe(200);
      expect(await liveRoleIds(fx.withRole.id)).toContain(fx.roleId);

      // Naming the hidden role is refused like an unknown one.
      const named = await owner.put(
        `/api/organization/members/${fx.withRole.id}/roles`,
        { roleSlugs: ["member", "finance-lead"] }
      );
      expect(named.status).toBe(400);
    });

    it("the Access lists and routes treat a hidden group or role as absent", async () => {
      const fx = await seed();
      await entitle(fx.orgId);
      await hideFromOwner(fx.orgId, "group", fx.groupId);
      await hideFromOwner(fx.orgId, "role", fx.roleId);

      const groups = await owner.get("/api/groups");
      expect(groups.status).toBe(200);
      expect(
        (groups.body.payload.groups as { id: string }[]).map((g) => g.id)
      ).not.toContain(fx.groupId);
      const roles = await owner.get("/api/roles");
      expect(
        (roles.body.payload.roles as { id: string }[]).map((r) => r.id)
      ).not.toContain(fx.roleId);

      expect((await owner.get(`/api/groups/${fx.groupId}`)).status).toBe(404);
      expect((await owner.get(`/api/roles/${fx.roleId}`)).status).toBe(404);
      expect(
        (
          await owner.put(`/api/groups/${fx.groupId}/members`, {
            userIds: [fx.outsider.id],
          })
        ).status
      ).toBe(404);
      // The hidden group's members are untouched.
      expect(await liveGroupIds(fx.inGroup.id)).toEqual([fx.groupId]);
    });

    it("member lists keep everyone's system roles", async () => {
      const fx = await seed();
      const ownerRoleId = `sysrole:${fx.orgId}:owner`;
      // Even a deny on the owner role leaves owners visible as owners.
      await hideFromOwner(fx.orgId, "role", ownerRoleId);
      const res = await owner.get("/api/organization/members");
      const row = (
        res.body.payload.members as {
          userId: string;
          roles: string[];
          roleSlugs: string[];
        }[]
      ).find((m) => m.userId === fx.ownerId);
      expect(row?.roles).toContain("owner");
      expect(row?.roleSlugs).toContain("owner");
    });
  });

  it("concurrent unshares of group shares don't stall the pool (code review)", async () => {
    const fx = await seed();
    const ctx = {
      userId: fx.ownerId,
      organizationId: fx.orgId,
      roles: ["owner" as const],
    };
    const stations = [];
    for (let i = 0; i < 12; i++) {
      const id = await addStation(fx.orgId, fx.ownerId);
      await owner.post("/api/grants", {
        resourceType: "station",
        resourceId: id,
        grantee: { type: "group", groupId: fx.groupId },
        access: "read",
      });
      stations.push(id);
    }
    // More than the pool's 10 connections, all at once: each unshare holds
    // one for its transaction and must not need a second.
    const results = await Promise.all(
      stations.map((id) =>
        GrantService.unshare(
          ctx,
          {
            resourceType: "station",
            resourceId: id,
            grantee: { type: "group", groupId: fx.groupId },
          },
          { sourceIp: null, userAgent: null }
        )
      )
    );
    expect(results.map((r) => r.revoked?.principalLabel)).toEqual(
      Array(12).fill("Finance analysts")
    );
  }, 30_000);

  describe("an unusable group or role is refused like a missing one", () => {
    async function refusal(
      fx: Fixture,
      grantee:
        | { type: "group"; groupId: string }
        | { type: "role"; roleId: string }
    ) {
      const station = await addStation(fx.orgId, fx.ownerId);
      const res = await owner.post("/api/grants", {
        resourceType: "station",
        resourceId: station,
        grantee,
        access: "read",
      });
      const left = await db
        .select()
        .from(schema.permissionGrants)
        .where(eq(schema.permissionGrants.resourceId, station));
      expect(left).toHaveLength(0);
      return { status: res.status, body: res.body };
    }

    it("missing, deleted, another org's, and hidden all answer the same 404", async () => {
      const fx = await seed();
      const missing = await refusal(fx, { type: "group", groupId: "nope" });
      expect(missing.status).toBe(404);
      expect(missing.body.code).toBe(ApiCode.RBAC_GRANTEE_NOT_FOUND);

      const deletedId = generateId();
      await db.insert(schema.groups).values({
        id: deletedId,
        organizationId: fx.orgId,
        name: "Gone",
        description: null,
        sourcePortalId: null,
        ...base(fx.ownerId),
        deleted: Date.now(),
        deletedBy: fx.ownerId,
      } as never);
      const deleted = await refusal(fx, { type: "group", groupId: deletedId });

      const other = createUser(`auth0|gr-other-${generateId()}`);
      await db.insert(schema.users).values(other as never);
      const otherOrg = createOrganization(other.id);
      await db.insert(schema.organizations).values(otherOrg as never);
      const foreignRole = generateId();
      await db.insert(schema.roles).values({
        id: foreignRole,
        organizationId: otherOrg.id,
        name: "Foreign",
        slug: "foreign",
        kind: "custom",
        sourcePortalId: null,
        ...base(other.id),
      } as never);
      const foreign = await refusal(fx, { type: "role", roleId: foreignRole });

      for (const r of [deleted, foreign]) {
        expect(r.status).toBe(404);
        expect(r.body.code).toBe(missing.body.code);
        expect(r.body.message).toBe(missing.body.message);
      }
    });

    it("a member can't share with a group a deny hides from them", async () => {
      const fx = await seed();
      // The policy an admin authors: members may not read this group.
      const policyId = generateId();
      await db.insert(schema.permissionPolicies).values({
        id: policyId,
        organizationId: fx.orgId,
        name: "Hide finance",
        kind: "custom",
        description: null,
        sourcePortalId: null,
        ...base(SYSTEM),
      } as never);
      await db.insert(schema.permissionStatements).values({
        id: generateId(),
        organizationId: fx.orgId,
        policyId,
        effect: "deny",
        verb: "read",
        resourceType: "group",
        resourceId: fx.groupId,
        condition: null,
        ...base(SYSTEM),
      } as never);
      await db.insert(schema.policyAttachments).values({
        id: generateId(),
        organizationId: fx.orgId,
        policyId,
        principalType: "role",
        principalId: `sysrole:${fx.orgId}:member`,
        ...base(SYSTEM),
      } as never);

      const station = await addStation(fx.orgId, fx.outsider.id);
      const res = await as(fx.outsider.sub).post("/api/grants", {
        resourceType: "station",
        resourceId: station,
        grantee: { type: "group", groupId: fx.groupId },
        access: "read",
      });
      expect(res.status).toBe(404);
      expect(res.body.code).toBe(ApiCode.RBAC_GRANTEE_NOT_FOUND);
    });
  });
});
