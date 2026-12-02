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
import { and, eq } from "drizzle-orm";
import { PermissionGrantModelFactory } from "@portalai/core/models";
import * as schema from "../../../db/schema/index.js";
import { ApiCode } from "../../../constants/api-codes.constants.js";
import {
  createUser,
  createOrganization,
  createOrganizationUser,
  generateId,
  teardownOrg,
  seedRbacForOrg,
} from "../utils/application.util.js";

const CALLER_AUTH0 = "auth0|grant-caller";

jest.unstable_mockModule("../../../middleware/auth.middleware.js", () => ({
  jwtCheck: (req: Request, _res: Response, next: NextFunction) => {
    if (req.headers.authorization) {
      req.auth = { payload: { sub: CALLER_AUTH0 } } as never;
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
const { users, organizations, organizationUsers, stations, permissionGrants } =
  schema;

describe("POST/GET/DELETE /api/grants (#621)", () => {
  let connection: ReturnType<typeof postgres>;
  let db: ReturnType<typeof drizzle>;

  beforeAll(() => {
    connection = postgres(process.env.DATABASE_URL as string, { max: 1 });
    db = drizzle(connection, { schema });
  });
  afterEach(async () => {
    await new Promise((r) => setTimeout(r, 150)); // let fail-open audits land
    await teardownOrg(db);
  });
  afterAll(async () => {
    await connection.end();
  });

  /** Seed an org owned by the caller (role `callerRole`); returns the org id. */
  async function seedOrg(callerRole: "owner" | "admin" | "member") {
    const caller = createUser(CALLER_AUTH0);
    await db.insert(users).values(caller as never);
    let ownerId = caller.id;
    if (callerRole !== "owner") {
      const owner = createUser(`auth0|owner-${generateId()}`);
      await db.insert(users).values(owner as never);
      ownerId = owner.id;
    }
    const org = createOrganization(ownerId);
    await db.insert(organizations).values(org as never);
    await seedRbacForOrg(db as never, org.id);
    await db.insert(organizationUsers).values(
      createOrganizationUser(org.id, caller.id, {
        role: callerRole,
        lastLogin: Date.now(),
      }) as never
    );
    if (callerRole !== "owner") {
      await db.insert(organizationUsers).values(
        createOrganizationUser(org.id, ownerId, {
          role: "owner",
          lastLogin: 0,
        }) as never
      );
    }
    return { orgId: org.id, callerId: caller.id, ownerId };
  }

  async function addMember(orgId: string, email?: string) {
    const u = createUser(`auth0|m-${generateId()}`);
    if (email) (u as { email?: string }).email = email;
    await db.insert(users).values(u as never);
    await db.insert(organizationUsers).values(
      createOrganizationUser(orgId, u.id, {
        role: "member",
        lastLogin: 0,
      }) as never
    );
    return u.id;
  }

  async function addStation(orgId: string, createdBy: string) {
    const id = generateId();
    await db.insert(stations).values({
      id,
      organizationId: orgId,
      name: `st-${id.slice(0, 6)}`,
      description: null,
      created: Date.now(),
      createdBy,
      updated: null,
      updatedBy: null,
      deleted: null,
      deletedBy: null,
    } as never);
    return id;
  }

  async function addCuratedView(orgId: string, createdBy: string) {
    const base = {
      created: Date.now(),
      createdBy,
      updated: null,
      updatedBy: null,
      deleted: null,
      deletedBy: null,
    };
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
      iconUrl: null,
      ...base,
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
      ...base,
    } as never);
    const entityId = generateId();
    await db.insert(schema.connectorEntities).values({
      id: entityId,
      organizationId: orgId,
      connectorInstanceId: instId,
      key: `e-${entityId.slice(0, 6)}`,
      label: "E",
      ...base,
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
      ...base,
    } as never);
    return viewId;
  }

  /** Every grant a principal holds in the org. #829: a view share is one. */
  const grantsOf = (orgId: string, principalId: string) =>
    db
      .select()
      .from(permissionGrants)
      .where(
        and(
          eq(permissionGrants.organizationId, orgId),
          eq(permissionGrants.principalId, principalId)
        )
      );

  const liveGrants = (orgId: string, resourceId: string) =>
    db
      .select()
      .from(permissionGrants)
      .where(
        and(
          eq(permissionGrants.organizationId, orgId),
          eq(permissionGrants.resourceId, resourceId)
        )
      );

  const share = (body: Record<string, unknown>) =>
    request(app)
      .post("/api/grants")
      .set("Authorization", "Bearer t")
      .send(body);

  it("owner shares a station read with a member → one grant row", async () => {
    const { orgId, callerId } = await seedOrg("owner");
    const station = await addStation(orgId, callerId);
    const member = await addMember(orgId);

    const res = await share({
      resourceType: "station",
      resourceId: station,
      grantee: { type: "user", userId: member },
      access: "read",
    });

    expect(res.status).toBe(200);
    expect(res.body.payload.grant.access).toBe("read");
    const rows = await liveGrants(orgId, station);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      principalType: "user",
      principalId: member,
      verb: "read",
      effect: "allow",
    });
  });

  it("read-write shares two rows; re-sharing read replaces them", async () => {
    const { orgId, callerId } = await seedOrg("owner");
    const station = await addStation(orgId, callerId);
    const member = await addMember(orgId);

    await share({
      resourceType: "station",
      resourceId: station,
      grantee: { type: "user", userId: member },
      access: "read-write",
    });
    expect(
      (await liveGrants(orgId, station)).map((r) => r.verb).sort()
    ).toEqual(["read", "write"]);

    const res = await share({
      resourceType: "station",
      resourceId: station,
      grantee: { type: "user", userId: member },
      access: "read",
    });
    expect(res.status).toBe(200);
    expect((await liveGrants(orgId, station)).map((r) => r.verb)).toEqual([
      "read",
    ]);
  });

  // #1161: a share replaces the principal's earlier share, and the response
  // says what it replaced, so an undo can put it back.
  describe("the share response reports what it replaced (#1161)", () => {
    it("a first share replaced nothing", async () => {
      const { orgId, callerId } = await seedOrg("owner");
      const station = await addStation(orgId, callerId);
      const member = await addMember(orgId);

      const res = await share({
        resourceType: "station",
        resourceId: station,
        grantee: { type: "user", userId: member },
        access: "read",
      });

      expect(res.status).toBe(200);
      expect(res.body.payload.replaced).toBeNull();
    });

    it("re-sharing at read-write over read reports read, and leaves read-write", async () => {
      const { orgId, callerId } = await seedOrg("owner");
      const station = await addStation(orgId, callerId);
      const member = await addMember(orgId);
      const grantee = { type: "user" as const, userId: member };
      await share({
        resourceType: "station",
        resourceId: station,
        grantee,
        access: "read",
      });

      const res = await share({
        resourceType: "station",
        resourceId: station,
        grantee,
        access: "read-write",
      });

      expect(res.status).toBe(200);
      expect(res.body.payload.replaced).toEqual({ access: "read" });
      expect(res.body.payload.grant.access).toBe("read-write");
      expect(
        (await liveGrants(orgId, station)).map((r) => r.verb).sort()
      ).toEqual(["read", "write"]);
    });

    // #1161 review: only an unconditioned allow is a share. A deny row read
    // as "read" would make an undo grant access the principal never had.
    it("doesn't report a deny row as a replaced share", async () => {
      const { orgId, callerId } = await seedOrg("owner");
      const station = await addStation(orgId, callerId);
      const member = await addMember(orgId);
      await db.insert(schema.permissionGrants).values(
        new PermissionGrantModelFactory()
          .create("system")
          .update({
            organizationId: orgId,
            principalType: "user",
            principalId: member,
            effect: "deny",
            verb: "read",
            resourceType: "station",
            resourceId: station,
            condition: null,
          })
          .parse() as never
      );

      const res = await share({
        resourceType: "station",
        resourceId: station,
        grantee: { type: "user", userId: member },
        access: "read",
      });

      expect(res.status).toBe(200);
      expect(res.body.payload.replaced).toBeNull();
    });

    // #1161 review: two shares to one principal at once used to both read
    // the same old rows and both insert. They now run one after the other.
    it("serialises simultaneous shares: one share remains, each reports what it replaced", async () => {
      const { orgId, callerId } = await seedOrg("owner");
      const station = await addStation(orgId, callerId);
      const member = await addMember(orgId);
      const grantee = { type: "user" as const, userId: member };

      const [rw, r] = await Promise.all([
        share({
          resourceType: "station",
          resourceId: station,
          grantee,
          access: "read-write",
        }),
        share({
          resourceType: "station",
          resourceId: station,
          grantee,
          access: "read",
        }),
      ]);
      expect(rw.status).toBe(200);
      expect(r.status).toBe(200);

      // Whichever ran second replaced the first; the first replaced nothing.
      const replaced = [rw.body.payload.replaced, r.body.payload.replaced];
      const firstWasRw = r.body.payload.replaced !== null;
      expect(replaced).toEqual(
        firstWasRw
          ? [null, { access: "read-write" }]
          : [{ access: "read" }, null]
      );
      // And exactly the second share's rows are live: no duplicate set.
      expect(
        (await liveGrants(orgId, station)).map((g) => g.verb).sort()
      ).toEqual(firstWasRw ? ["read"] : ["read", "write"]);
    });

    // #1171: a share that read the station before a concurrent delete
    // committed used to insert grants naming the deleted station. The share
    // now locks the row in its transaction, so it waits out the delete and
    // finds the station gone.
    it("a share racing a station delete waits for it and writes nothing", async () => {
      const { orgId, callerId } = await seedOrg("owner");
      const station = await addStation(orgId, callerId);
      const member = await addMember(orgId);

      // The delete, on its own connection: lock the row, soft-delete it, and
      // hold the transaction open while the share starts.
      const deleter = postgres(process.env.DATABASE_URL as string, { max: 1 });
      try {
        let commit!: () => void;
        const committed = new Promise<void>((r) => (commit = r));
        let locked!: () => void;
        const isLocked = new Promise<void>((r) => (locked = r));
        const deletion = deleter.begin(async (tx) => {
          await tx`SELECT id FROM stations WHERE id = ${station} FOR UPDATE`;
          await tx`UPDATE stations SET deleted = ${Date.now()}, deleted_by = ${callerId} WHERE id = ${station}`;
          locked();
          await committed;
        });
        await isLocked;

        let settled = false;
        const sharing = share({
          resourceType: "station",
          resourceId: station,
          grantee: { type: "user", userId: member },
          access: "read-write",
        }).then((res) => {
          settled = true;
          return res;
        });
        // The share has read the (still live) station and is waiting on its
        // row lock, not answering.
        await new Promise((r) => setTimeout(r, 500));
        expect(settled).toBe(false);

        commit();
        await deletion;
        const res = await sharing;

        expect(res.status).toBe(404);
        expect(res.body.code).toBe(ApiCode.STATION_NOT_FOUND);
        expect(await liveGrants(orgId, station)).toHaveLength(0);
      } finally {
        await deleter.end();
      }
    });

    it("records the replaced access in the share's audit entry", async () => {
      const { orgId, callerId } = await seedOrg("owner");
      const station = await addStation(orgId, callerId);
      const member = await addMember(orgId);
      const grantee = { type: "user" as const, userId: member };
      await share({
        resourceType: "station",
        resourceId: station,
        grantee,
        access: "read",
      });
      await share({
        resourceType: "station",
        resourceId: station,
        grantee,
        access: "read-write",
      });

      // The audit write is fire-and-forget; wait for both entries to land.
      let entries: { metadata: Record<string, unknown> | null }[] = [];
      for (let i = 0; i < 40 && entries.length < 2; i++) {
        entries = await db
          .select({ metadata: schema.auditLog.metadata })
          .from(schema.auditLog)
          .where(
            and(
              eq(schema.auditLog.organizationId, orgId),
              eq(schema.auditLog.action, "grant.create"),
              eq(schema.auditLog.targetId, station)
            )
          );
        if (entries.length < 2) await new Promise((r) => setTimeout(r, 75));
      }
      expect(entries.map((e) => e.metadata?.replacedAccess).sort()).toEqual(
        ["read", null].sort()
      );
    });
  });

  it("shares to the team as a role:member principal", async () => {
    const { orgId, callerId } = await seedOrg("owner");
    const station = await addStation(orgId, callerId);
    const res = await share({
      resourceType: "station",
      resourceId: station,
      grantee: { type: "team" },
      access: "read",
    });
    expect(res.status).toBe(200);
    const [row] = await liveGrants(orgId, station);
    expect(row.principalType).toBe("role");
    expect(row.principalId).toBe(`sysrole:${orgId}:member`);
  });

  it("rejects a grantee who is not an org member (400)", async () => {
    const { orgId, callerId } = await seedOrg("owner");
    const station = await addStation(orgId, callerId);
    const res = await share({
      resourceType: "station",
      resourceId: station,
      grantee: { type: "user", userId: "not-a-member" },
      access: "read",
    });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe(ApiCode.RBAC_GRANTEE_NOT_MEMBER);
  });

  it("#745: a malformed body or query is a 400 naming the field", async () => {
    await seedOrg("owner");
    const body = await share({ resourceType: "planet", resourceId: "x" });
    expect(body.status).toBe(400);
    expect(body.body.code).toBe(ApiCode.ORGANIZATION_INVALID_PAYLOAD);
    expect(body.body.message).toMatch(/^Invalid grant payload: resourceType: /);
    expect(body.body.details.issues.length).toBeGreaterThan(0);

    const badType = await request(app)
      .get("/api/grants?resourceType=planet&resourceId=x")
      .set("authorization", "Bearer x");
    expect(badType.status).toBe(400);
    expect(badType.body.code).toBe(ApiCode.GRANT_INVALID_QUERY);
    expect(badType.body.message).toMatch(
      /^Invalid grant query: resourceType: /
    );
    expect(badType.body.details.issues.length).toBeGreaterThan(0);

    const noId = await request(app)
      .get("/api/grants?resourceType=station")
      .set("authorization", "Bearer x");
    expect(noId.status).toBe(400);
    expect(noId.body.code).toBe(ApiCode.GRANT_INVALID_QUERY);
    expect(noId.body.message).toMatch(/^Invalid grant query: resourceId: /);
    expect(noId.body.details.issues[0].path).toEqual(["resourceId"]);
  });

  it("a member can't share a station they don't own (403 share-authority)", async () => {
    const { orgId, ownerId, callerId } = await seedOrg("member");
    const station = await addStation(orgId, ownerId); // owner's station
    // The member can read it (it's been shared with them), but read isn't
    // share-authority.
    await db.insert(permissionGrants).values({
      id: generateId(),
      organizationId: orgId,
      principalType: "user",
      principalId: callerId,
      effect: "allow",
      verb: "read",
      resourceType: "station",
      resourceId: station,
      condition: null,
      conditionParam: null,
      created: Date.now(),
      createdBy: "SYSTEM_TEST",
      updated: null,
      updatedBy: null,
      deleted: null,
      deletedBy: null,
    } as never);
    const member = await addMember(orgId);
    const res = await share({
      resourceType: "station",
      resourceId: station,
      grantee: { type: "user", userId: member },
      access: "read",
    });
    expect(res.status).toBe(403);
  });

  it("a member gets 404 sharing a station they can't read (#692: unreadable == absent)", async () => {
    const { orgId, ownerId } = await seedOrg("member");
    const station = await addStation(orgId, ownerId); // owner's, unshared
    const member = await addMember(orgId);
    const res = await share({
      resourceType: "station",
      resourceId: station,
      grantee: { type: "user", userId: member },
      access: "read",
    });
    expect(res.status).toBe(404);
    expect(res.body.code).toBe(ApiCode.STATION_NOT_FOUND);
  });

  it("rejects a grant beyond the granter's boundary (403)", async () => {
    const { orgId, callerId, ownerId } = await seedOrg("member");
    const station = await addStation(orgId, ownerId); // not the caller's
    const member = await addMember(orgId);
    // Give the caller share + read (but NOT write) on that station directly.
    for (const verb of ["share", "read"] as const) {
      await db.insert(permissionGrants).values(
        new PermissionGrantModelFactory()
          .create("system")
          .update({
            organizationId: orgId,
            principalType: "user",
            principalId: callerId,
            effect: "allow",
            verb,
            resourceType: "station",
            resourceId: station,
            condition: null,
          })
          .parse() as never
      );
    }
    // read-write exceeds boundary (no write); read is within it.
    const bad = await share({
      resourceType: "station",
      resourceId: station,
      grantee: { type: "user", userId: member },
      access: "read-write",
    });
    expect(bad.status).toBe(403);
    expect(bad.body.code).toBe(ApiCode.RBAC_GRANT_EXCEEDS_BOUNDARY);

    const ok = await share({
      resourceType: "station",
      resourceId: station,
      grantee: { type: "user", userId: member },
      access: "read",
    });
    expect(ok.status).toBe(200);
  });

  it("GET lists shares grouped per principal; DELETE revokes them", async () => {
    const { orgId, callerId } = await seedOrg("owner");
    const station = await addStation(orgId, callerId);
    const m1 = await addMember(orgId, "m1@x.io");
    const m2 = await addMember(orgId, "m2@x.io");
    await share({
      resourceType: "station",
      resourceId: station,
      grantee: { type: "user", userId: m1 },
      access: "read-write",
    });
    await share({
      resourceType: "station",
      resourceId: station,
      grantee: { type: "user", userId: m2 },
      access: "read",
    });

    const list = await request(app)
      .get(`/api/grants?resourceType=station&resourceId=${station}`)
      .set("Authorization", "Bearer t");
    expect(list.status).toBe(200);
    expect(list.body.payload.grants).toHaveLength(2);
    const m1View = list.body.payload.grants.find(
      (g: { principalId: string }) => g.principalId === m1
    );
    expect(m1View.access).toBe("read-write");

    const del = await request(app)
      .delete(`/api/grants/${m1View.id}`)
      .set("Authorization", "Bearer t");
    expect(del.status).toBe(200);
    // m1's two rows gone; m2's one remains.
    const remaining = await liveGrants(orgId, station);
    expect(remaining.every((r) => r.principalId === m2)).toBe(true);
  });

  // #829: sharing a curated view grants read on the view, which conveys its
  // projection; no field grant is composed.
  it("sharing a curated_view writes one read grant on the view, nothing more (#829)", async () => {
    const { orgId, callerId } = await seedOrg("owner");
    const member = await addMember(orgId);
    const viewId = await addCuratedView(orgId, callerId);

    const res = await share({
      resourceType: "curated_view",
      resourceId: viewId,
      grantee: { type: "user", userId: member },
      access: "read",
    });
    expect(res.status).toBe(200);

    const viewGrants = await liveGrants(orgId, viewId);
    expect(viewGrants).toHaveLength(1);
    expect(viewGrants[0].verb).toBe("read");
    expect(viewGrants[0].resourceType).toBe("curated_view");

    // #829: the view conveys its projection; no field grant is composed.
    expect(await grantsOf(orgId, member)).toHaveLength(1);
  });

  it("sharing a curated_view to the team grants the member role", async () => {
    const { orgId, callerId } = await seedOrg("owner");
    const viewId = await addCuratedView(orgId, callerId);
    const res = await share({
      resourceType: "curated_view",
      resourceId: viewId,
      grantee: { type: "team" },
      access: "read",
    });
    expect(res.status).toBe(200);
    const viewGrants = await liveGrants(orgId, viewId);
    expect(viewGrants[0].principalType).toBe("role");
    expect(viewGrants[0].principalId).toBe(`sysrole:${orgId}:member`);
    expect(viewGrants).toHaveLength(1);
  });

  it("revoking a curated_view share drops the view grant", async () => {
    const { orgId, callerId } = await seedOrg("owner");
    const member = await addMember(orgId);
    const viewId = await addCuratedView(orgId, callerId);
    const shared = await share({
      resourceType: "curated_view",
      resourceId: viewId,
      grantee: { type: "user", userId: member },
      access: "read",
    });
    const grantId = shared.body.payload.grant.id as string;

    const del = await request(app)
      .delete(`/api/grants/${grantId}`)
      .set("Authorization", "Bearer t");
    expect(del.status).toBe(200);

    expect(await liveGrants(orgId, viewId)).toHaveLength(0);
    expect(await grantsOf(orgId, member)).toHaveLength(0);
  });

  // #1173: an undo is conditional. A share carrying expectedAccess is refused
  // with 409 GRANT_SHARE_CHANGED, writing and auditing nothing, when the
  // principal's access isn't what the caller expects; without it, a share
  // behaves as it always has.
  describe("a conditional share (expectedAccess, #1173)", () => {
    // Audit writes are fire-and-forget: poll until at least `atLeast`
    // entries have landed, to a deadline, rather than sleeping a fixed time.
    const grantCreates = async (
      orgId: string,
      station: string,
      atLeast = 0
    ) => {
      const read = () =>
        db
          .select()
          .from(schema.auditLog)
          .where(
            and(
              eq(schema.auditLog.organizationId, orgId),
              eq(schema.auditLog.action, "grant.create"),
              eq(schema.auditLog.targetId, station)
            )
          );
      let rows = await read();
      for (let i = 0; i < 40 && rows.length < atLeast; i++) {
        await new Promise((r) => setTimeout(r, 75));
        rows = await read();
      }
      return rows;
    };
    const verbs = async (orgId: string, station: string) =>
      (await liveGrants(orgId, station)).map((g) => g.verb).sort();

    async function seeded(start: "read" | "read-write" | null) {
      const { orgId, callerId } = await seedOrg("owner");
      const station = await addStation(orgId, callerId);
      const member = await addMember(orgId, "undo@x.io");
      const grantee = { type: "user" as const, userId: member };
      if (start) {
        await share({
          resourceType: "station",
          resourceId: station,
          grantee,
          access: start,
        }).expect(200);
      }
      const body = (
        access: "read" | "read-write",
        expectedAccess?: string
      ) => ({
        resourceType: "station",
        resourceId: station,
        grantee,
        access,
        ...(expectedAccess ? { expectedAccess } : {}),
      });
      return { orgId, station, member, body };
    }

    it("shares when the access is what the caller expects", async () => {
      const { orgId, station, body } = await seeded("read-write");

      const res = await share(body("read", "read-write"));

      expect(res.status).toBe(200);
      expect(res.body.payload.replaced).toEqual({ access: "read-write" });
      expect(await verbs(orgId, station)).toEqual(["read"]);
    });

    it("refuses an undo whose share was revoked since, writing nothing", async () => {
      const { orgId, station, body } = await seeded(null);

      const res = await share(body("read", "read-write"));

      expect(res.status).toBe(409);
      expect(res.body.code).toBe(ApiCode.GRANT_SHARE_CHANGED);
      expect(res.body.details).toEqual({ currentAccess: "none" });
      expect(res.body.message).toBe(
        "undo@x.io's access changed since: they now have no access, not read-write access. Nothing was changed."
      );
      expect(await verbs(orgId, station)).toEqual([]);
      // Nothing audited: a later share's entry is the only one that lands.
      // Waiting for it bounds the wait, and an entry from the refusal would
      // make the count two.
      await share(body("read")).expect(200);
      expect(await grantCreates(orgId, station, 1)).toHaveLength(1);
    });

    it("refuses an undo whose share was downgraded since, leaving it", async () => {
      const { orgId, station, body } = await seeded("read");

      const res = await share(body("read-write", "read-write"));

      expect(res.status).toBe(409);
      expect(res.body.details).toEqual({ currentAccess: "read" });
      expect(await verbs(orgId, station)).toEqual(["read"]);
    });

    it("names the team in a team share's refusal", async () => {
      const { orgId, callerId } = await seedOrg("owner");
      const station = await addStation(orgId, callerId);

      const res = await share({
        resourceType: "station",
        resourceId: station,
        grantee: { type: "team" },
        access: "read",
        expectedAccess: "read-write",
      });

      expect(res.status).toBe(409);
      expect(res.body.message).toBe(
        "The team's access changed since: they now have no access, not read-write access. Nothing was changed."
      );
    });

    it('treats "none" as expecting no share', async () => {
      const { orgId, station, body } = await seeded(null);
      // No share yet: the expectation holds.
      expect((await share(body("read", "none"))).status).toBe(200);

      // Now there is one, so expecting none is refused.
      const res = await share(body("read-write", "none"));
      expect(res.status).toBe(409);
      expect(res.body.details).toEqual({ currentAccess: "read" });
      expect(await verbs(orgId, station)).toEqual(["read"]);
    });

    it("lets exactly one of two racing undos through", async () => {
      const { orgId, station, body } = await seeded("read-write");

      const results = await Promise.all([
        share(body("read", "read-write")),
        share(body("read", "read-write")),
      ]);

      expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
      const refused = results.find((r) => r.status === 409)!;
      // The loser sees the winner's write, not the state it expected.
      expect(refused.body.details).toEqual({ currentAccess: "read" });
      expect(await verbs(orgId, station)).toEqual(["read"]);
    });

    it("documents expectedAccess as an optional enum", async () => {
      const res = await request(app).get("/api/docs/spec");
      const schema = res.body.components.schemas.ShareGrantRequest;
      expect(schema.properties.expectedAccess.enum).toEqual([
        "read",
        "read-write",
        "none",
      ]);
      expect(schema.required).not.toContain("expectedAccess");
    });
  });
});
