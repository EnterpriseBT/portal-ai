import {
  jest,
  describe,
  it,
  expect,
  beforeEach,
  afterEach,
} from "@jest/globals";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { Request, Response, NextFunction } from "express";
import { drizzle } from "drizzle-orm/postgres-js";
import { and, eq, isNull } from "drizzle-orm";
import postgres from "postgres";

import * as schema from "../../../db/schema/index.js";
import {
  generateId,
  seedTenancyFixture,
  teardownOrg,
  type TenancyFixture,
} from "../utils/application.util.js";

/**
 * #845: an open portal-events stream re-authorizes on each heartbeat, with
 * freshly resolved roles, so it stops delivering once the caller loses read
 * (here, by leaving the group whose policy let them read the portal). An
 * infra error while re-checking keeps the stream: availability only.
 */

const OWNER_SUB = "auth0|reauth-owner";
const MEMBER_SUB = "auth0|reauth-member";
const OTHER_SUB = "auth0|reauth-other";
let currentSub = MEMBER_SUB;

jest.unstable_mockModule("../../../middleware/auth.middleware.js", () => ({
  jwtCheck: (req: Request, _res: Response, next: NextFunction) => {
    req.auth = { payload: { sub: currentSub } } as never;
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
const { PORTAL_EVENTS_TIMING } =
  await import("../../../routes/portal-events.router.js");
const { DbService } = await import("../../../services/db.service.js");
const { PortalAccessService } =
  await import("../../../services/portal-access.service.js");

const now = Date.now();
const base = (createdBy: string) => ({
  created: now,
  createdBy,
  updated: null,
  updatedBy: null,
  deleted: null,
  deletedBy: null,
});
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("portal-events stream re-authorization (#845)", () => {
  let connection: ReturnType<typeof postgres>;
  let db: ReturnType<typeof drizzle>;
  let fx: TenancyFixture;
  let server: http.Server;
  let port: number;
  const saved = { ...PORTAL_EVENTS_TIMING };

  /** The owner's portal, readable by the member through a group's policy. */
  async function portalReadThroughGroup() {
    const stationId = generateId();
    await db.insert(schema.stations).values({
      id: stationId,
      organizationId: fx.orgId,
      name: "Station",
      description: null,
      ...base(fx.ownerId),
    } as never);
    const portalId = generateId();
    await db.insert(schema.portals).values({
      id: portalId,
      organizationId: fx.orgId,
      stationId,
      name: "Portal",
      ...base(fx.ownerId),
    } as never);
    const groupId = generateId();
    await db.insert(schema.groups).values({
      id: groupId,
      organizationId: fx.orgId,
      name: "Readers",
      description: null,
      sourcePortalId: null,
      ...base(fx.ownerId),
    } as never);
    const policyId = generateId();
    await db.insert(schema.permissionPolicies).values({
      id: policyId,
      organizationId: fx.orgId,
      name: "Read the portal",
      kind: "custom",
      description: null,
      sourcePortalId: null,
      ...base(fx.ownerId),
    } as never);
    await db.insert(schema.permissionStatements).values({
      id: generateId(),
      organizationId: fx.orgId,
      policyId,
      effect: "allow",
      verb: "read",
      resourceType: "portal",
      resourceId: portalId,
      condition: null,
      ...base(fx.ownerId),
    } as never);
    await db.insert(schema.policyAttachments).values({
      id: generateId(),
      organizationId: fx.orgId,
      policyId,
      principalType: "group",
      principalId: groupId,
      ...base(fx.ownerId),
    } as never);
    await db.insert(schema.userGroup).values({
      id: generateId(),
      organizationId: fx.orgId,
      groupId,
      userId: fx.memberId,
      ...base(fx.ownerId),
    } as never);
    return { portalId, groupId };
  }

  /** Open the stream; resolves once headers arrive, collecting the body. */
  function open(portalId: string) {
    return new Promise<{
      status: number;
      body: () => string;
      ended: () => boolean;
      close: () => void;
    }>((resolve, reject) => {
      let text = "";
      let done = false;
      const req = http.get(
        `http://127.0.0.1:${port}/api/sse/portals/${portalId}/events?token=x`,
        (res) => {
          res.setEncoding("utf8");
          res.on("data", (chunk: string) => (text += chunk));
          res.on("end", () => (done = true));
          res.on("close", () => (done = true));
          resolve({
            status: res.statusCode ?? 0,
            body: () => text,
            ended: () => done,
            close: () => req.destroy(),
          });
        }
      );
      req.on("error", (err) => (done ? undefined : reject(err)));
    });
  }

  async function until(check: () => boolean, ms = 3_000) {
    const start = Date.now();
    while (!check()) {
      if (Date.now() - start > ms) throw new Error("timed out");
      await sleep(20);
    }
  }

  beforeEach(async () => {
    connection = postgres(process.env.DATABASE_URL as string, { max: 1 });
    db = drizzle(connection, { schema });
    await teardownOrg(db);
    fx = await seedTenancyFixture(db, {
      owner: OWNER_SUB,
      member: MEMBER_SUB,
      otherOwner: OTHER_SUB,
    });
    currentSub = MEMBER_SUB;
    PORTAL_EVENTS_TIMING.heartbeatMs = 60;
    PORTAL_EVENTS_TIMING.reauthEveryBeats = 1;
    server = app.listen(0);
    port = (server.address() as AddressInfo).port;
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    Object.assign(PORTAL_EVENTS_TIMING, saved);
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
    await connection.end();
  });

  it("leaving the group ends the stream with access-revoked", async () => {
    const { portalId, groupId } = await portalReadThroughGroup();
    const stream = await open(portalId);
    expect(stream.status).toBe(200);
    await until(() => stream.body().includes(": heartbeat"));
    expect(stream.ended()).toBe(false);

    await db
      .update(schema.userGroup)
      .set({ deleted: Date.now(), deletedBy: fx.ownerId } as never)
      .where(
        and(
          eq(schema.userGroup.groupId, groupId),
          eq(schema.userGroup.userId, fx.memberId),
          isNull(schema.userGroup.deleted)
        )
      );

    await until(stream.ended);
    expect(stream.body()).toContain("event: access-revoked\ndata: {}\n\n");
  });

  it("an infra error while re-checking keeps the stream open", async () => {
    const { portalId } = await portalReadThroughGroup();
    const stream = await open(portalId);
    expect(stream.status).toBe(200);

    jest
      .spyOn(DbService.repository.userRole, "findEffectiveRoleNames")
      .mockRejectedValue(new Error("connection reset"));
    const beats = () => stream.body().split(": heartbeat").length - 1;
    const before = beats();
    await until(() => beats() >= before + 3);
    expect(stream.ended()).toBe(false);
    expect(stream.body()).not.toContain("access-revoked");
    stream.close();
  });

  it("re-checks every few beats, not every beat (code review)", async () => {
    PORTAL_EVENTS_TIMING.reauthEveryBeats = 4;
    const { portalId } = await portalReadThroughGroup();
    const stream = await open(portalId);
    const roles = jest.spyOn(
      DbService.repository.userRole,
      "findEffectiveRoleNames"
    );
    const beats = () => stream.body().split(": heartbeat").length - 1;
    await until(() => beats() >= 12);
    // At most one check per 4 beats (the first may land on any beat).
    expect(roles.mock.calls.length).toBeLessThanOrEqual(4);
    expect(roles.mock.calls.length).toBeGreaterThanOrEqual(2);
    stream.close();
  });

  it("a client gone during setup leaves no timer re-checking access (code review)", async () => {
    const { portalId } = await portalReadThroughGroup();
    const realLoad = PortalAccessService.load.bind(PortalAccessService);
    jest
      .spyOn(PortalAccessService, "load")
      .mockImplementationOnce(async (...args) => {
        await sleep(200); // the client leaves while this is pending
        return realLoad(...args);
      });
    const req = http.get(
      `http://127.0.0.1:${port}/api/sse/portals/${portalId}/events?token=x`
    );
    req.on("error", () => {});
    await sleep(80);
    req.destroy();
    await sleep(250); // setup finishes after the close
    const roles = jest.spyOn(
      DbService.repository.userRole,
      "findEffectiveRoleNames"
    );
    await sleep(400); // several heartbeats' worth
    expect(roles).not.toHaveBeenCalled();
  });
});
