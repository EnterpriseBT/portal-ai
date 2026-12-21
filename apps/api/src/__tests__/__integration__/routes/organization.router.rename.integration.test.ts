import {
  jest,
  describe,
  it,
  expect,
  beforeAll,
  afterAll,
  beforeEach,
  afterEach,
} from "@jest/globals";
import request from "supertest";
import { Request, Response, NextFunction } from "express";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { and, eq, sql } from "drizzle-orm";

import * as schema from "../../../db/schema/index.js";
import { ApiCode } from "../../../constants/api-codes.constants.js";
import { StripeService } from "../../../services/stripe.service.js";
import {
  allowForUser,
  createOrganizationUser,
  createUser,
  generateId,
  seedTenancyFixture,
  teardownOrg,
  type TenancyFixture,
} from "../utils/application.util.js";
import { atLeast, eventually } from "../utils/eventually.util.js";

/**
 * #907: renaming an organization through `PATCH /api/organization/:id`. A
 * rename needs `org.write`, the body is strict (#1114: `defaultStationId` is
 * gone and is a 400 listing it in its issues), a real rename is audited as `org.update` and
 * copied to the Stripe customer best effort, and concurrent renames each
 * record the name they replaced.
 */

const OWNER_SUB = "auth0|rename-owner";
const ADMIN_SUB = "auth0|rename-admin";
const MEMBER_SUB = "auth0|rename-member";
const OTHER_SUB = "auth0|rename-other-owner";
let currentSub = OWNER_SUB;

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

const ORIGINAL = "Acme";

describe("PATCH /api/organization/:id — rename (#907)", () => {
  let connection: ReturnType<typeof postgres>;
  let db: ReturnType<typeof drizzle>;
  let fx: TenancyFixture;
  let adminId: string;
  let stationId: string;

  beforeAll(() => {
    if (!process.env.DATABASE_URL) {
      throw new Error("DATABASE_URL not set - setup.ts should have set this");
    }
    connection = postgres(process.env.DATABASE_URL, { max: 4 });
    db = drizzle(connection, { schema });
  });

  afterAll(async () => {
    await teardownOrg(db);
    await connection.end();
  });

  beforeEach(async () => {
    await teardownOrg(db);
    fx = await seedTenancyFixture(db, {
      owner: OWNER_SUB,
      member: MEMBER_SUB,
      otherOwner: OTHER_SUB,
    });
    const admin = createUser(ADMIN_SUB);
    await db.insert(schema.users).values(admin as never);
    await db
      .insert(schema.organizationUsers)
      .values(
        createOrganizationUser(fx.orgId, admin.id, { role: "admin" }) as never
      );
    adminId = admin.id;

    stationId = generateId();
    await db.insert(schema.stations).values({
      id: stationId,
      organizationId: fx.orgId,
      name: "Default station",
      description: null,
      created: Date.now(),
      createdBy: fx.ownerId,
      updated: null,
      updatedBy: null,
      deleted: null,
      deletedBy: null,
    } as never);
    await db
      .update(schema.organizations)
      .set({ name: ORIGINAL })
      .where(eq(schema.organizations.id, fx.orgId));
    currentSub = OWNER_SUB;
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    // #935: rename and default-station audits write after the response. Let
    // them land before the next test's teardown deletes the org, or a late
    // insert trips the audit_log → organizations foreign key mid-teardown.
    let last = -1;
    for (let i = 0; i < 40; i++) {
      const [{ n }] = await db
        .select({ n: sql<number>`count(*)::int` })
        .from(schema.auditLog)
        .where(eq(schema.auditLog.organizationId, fx.orgId));
      if (n === last) break;
      last = n;
      await new Promise((r) => setTimeout(r, 75));
    }
  });

  const patch = (body: unknown, orgId = fx.orgId) =>
    request(app)
      .patch(`/api/organization/${orgId}`)
      .send(body as object);

  const orgRow = async () => {
    const [row] = await db
      .select()
      .from(schema.organizations)
      .where(eq(schema.organizations.id, fx.orgId));
    return row;
  };

  const auditRows = () =>
    db
      .select()
      .from(schema.auditLog)
      .where(
        and(
          eq(schema.auditLog.organizationId, fx.orgId),
          eq(schema.auditLog.action, "org.update")
        )
      );

  // ── Permission ──────────────────────────────────────────────────────

  it.each([
    ["owner", OWNER_SUB],
    ["admin", ADMIN_SUB],
  ])(
    "an %s renames, and the response carries no defaultStationId (#1114)",
    async (_role, sub) => {
      currentSub = sub;
      const res = await patch({ name: "Acme Corp" });
      expect(res.status).toBe(200);
      expect(res.body.payload.organization.name).toBe("Acme Corp");
      expect(res.body.payload.organization).not.toHaveProperty(
        "defaultStationId"
      );
      expect((await orgRow()).name).toBe("Acme Corp");
    }
  );

  it("a member is refused with PERMISSION_DENIED and the row is unchanged", async () => {
    currentSub = MEMBER_SUB;
    const res = await patch({ name: "Hijacked" });
    expect(res.status).toBe(403);
    expect(res.body.code).toBe(ApiCode.PERMISSION_DENIED);
    expect(res.body.message).toBe(
      "You don't have permission to edit the organization."
    );
    expect((await orgRow()).name).toBe(ORIGINAL);
  });

  it("a member granted write org by a custom policy may rename", async () => {
    await allowForUser(db, {
      organizationId: fx.orgId,
      userId: fx.memberId,
      verb: "write",
      resourceType: "org",
    });
    currentSub = MEMBER_SUB;
    const res = await patch({ name: "Acme Corp" });
    expect(res.status).toBe(200);
    expect((await orgRow()).name).toBe("Acme Corp");
  });

  // ── Validation ──────────────────────────────────────────────────────

  it.each([
    ["an empty body", {}],
    ["an unknown key", { name: "Acme Corp", locale: "en-GB" }],
    // #1114: the default station is gone.
    ["a defaultStationId", { defaultStationId: null }],
    [
      "a name with a defaultStationId",
      { name: "Acme Corp", defaultStationId: "st-1" },
    ],
    ["a blank name", { name: "   " }],
    ["a 121-character name", { name: "a".repeat(121) }],
    ["a name with a line break", { name: "Acme\nCorp" }],
  ])("%s is 400 ORGANIZATION_INVALID_PAYLOAD", async (_label, body) => {
    const res = await patch(body);
    expect(res.status).toBe(400);
    expect(res.body.code).toBe(ApiCode.ORGANIZATION_INVALID_PAYLOAD);
    expect((await orgRow()).name).toBe(ORIGINAL);
  });

  // #1114: the message names the first failing field; since #1407 made the
  // name optional, that is the retired key itself. The issues name it too.
  it.each([
    [{ defaultStationId: "st-1" }, /defaultStationId/],
    [{ name: "Acme Corp", defaultStationId: "st-1" }, /defaultStationId/],
  ])("%j lists defaultStationId in details.issues", async (body, message) => {
    const res = await patch(body);
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(message);
    const issues = res.body.details.issues as { keys?: string[] }[];
    expect(issues.some((i) => i.keys?.includes("defaultStationId"))).toBe(true);
  });

  it("another org's id is 404 before the body is validated", async () => {
    const res = await patch({ bogus: true }, fx.otherOrgId);
    expect(res.status).toBe(404);
    expect(res.body.code).toBe(ApiCode.ORGANIZATION_NOT_FOUND);
  });

  it("two orgs may share a name", async () => {
    await db
      .update(schema.organizations)
      .set({ name: "Shared" })
      .where(eq(schema.organizations.id, fx.otherOrgId));
    const res = await patch({ name: "Shared" });
    expect(res.status).toBe(200);
  });

  // ── Audit ───────────────────────────────────────────────────────────

  it("a rename records one org.update entry with from, to and the actor", async () => {
    currentSub = ADMIN_SUB;
    expect((await patch({ name: "Acme Corp" })).status).toBe(200);
    const rows = await eventually(auditRows, atLeast(1));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      userId: adminId,
      targetType: "organization",
      targetId: fx.orgId,
      outcome: "success",
      metadata: { field: "name", from: ORIGINAL, to: "Acme Corp" },
    });
  });

  it("an unchanged name records nothing", async () => {
    expect((await patch({ name: ` ${ORIGINAL} ` })).status).toBe(200);
    // The audit write would run after the response; give it time to land.
    await new Promise((r) => setTimeout(r, 300));
    expect(await auditRows()).toHaveLength(0);
  });

  // ── Time zone (#1407) ───────────────────────────────────────────────

  describe("time zone", () => {
    beforeEach(async () => {
      await db
        .update(schema.organizations)
        .set({ timezone: "UTC" })
        .where(eq(schema.organizations.id, fx.orgId));
    });

    it("changes the zone, persists it and records one org.update entry", async () => {
      currentSub = ADMIN_SUB;
      const res = await patch({ timezone: "America/New_York" });
      expect(res.status).toBe(200);
      expect(res.body.payload.organization.timezone).toBe("America/New_York");
      expect(await orgRow()).toMatchObject({
        timezone: "America/New_York",
        name: ORIGINAL,
      });
      const rows = await eventually(auditRows, atLeast(1));
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        userId: adminId,
        targetId: fx.orgId,
        metadata: { field: "timezone", from: "UTC", to: "America/New_York" },
      });
    });

    it("stores a zone by its canonical name", async () => {
      currentSub = ADMIN_SUB;
      const res = await patch({ timezone: "US/Pacific-New" });
      expect(res.status).toBe(200);
      expect(res.body.payload.organization.timezone).toBe(
        "America/Los_Angeles"
      );
      expect((await orgRow()).timezone).toBe("America/Los_Angeles");
    });

    it("refuses a zone that isn't one, naming the field", async () => {
      const res = await patch({ timezone: "Mars/Olympus" });
      expect(res.status).toBe(400);
      expect(res.body.code).toBe(ApiCode.ORGANIZATION_INVALID_PAYLOAD);
      expect(res.body.message).toMatch(/time zone/i);
      expect((await orgRow()).timezone).toBe("UTC");
    });

    it("refuses an empty body as nothing to update", async () => {
      const res = await patch({});
      expect(res.status).toBe(400);
      expect(res.body.code).toBe(ApiCode.ORGANIZATION_INVALID_PAYLOAD);
    });

    it("refuses a member without org.write, leaving the zone", async () => {
      currentSub = MEMBER_SUB;
      const res = await patch({ timezone: "America/New_York" });
      expect(res.status).toBe(403);
      expect(res.body.code).toBe(ApiCode.PERMISSION_DENIED);
      expect((await orgRow()).timezone).toBe("UTC");
    });

    it("is 404 for another org's id", async () => {
      const res = await patch({ timezone: "America/New_York" }, fx.otherOrgId);
      expect(res.status).toBe(404);
      expect(res.body.code).toBe(ApiCode.ORGANIZATION_NOT_FOUND);
    });

    it("records one entry per changed field for a name and zone together", async () => {
      expect(
        (await patch({ name: "Acme Corp", timezone: "Europe/London" })).status
      ).toBe(200);
      const rows = await eventually(auditRows, atLeast(2));
      expect(
        rows
          .map((r) => r.metadata)
          .sort((a, b) =>
            String((a as { field: string }).field).localeCompare(
              String((b as { field: string }).field)
            )
          )
      ).toEqual([
        { field: "name", from: ORIGINAL, to: "Acme Corp" },
        { field: "timezone", from: "UTC", to: "Europe/London" },
      ]);
    });

    it("records nothing for the zone it already has", async () => {
      expect((await patch({ timezone: "UTC" })).status).toBe(200);
      await new Promise((r) => setTimeout(r, 300));
      expect(await auditRows()).toHaveLength(0);
    });
  });

  // ── Stripe ──────────────────────────────────────────────────────────

  describe("with a Stripe customer", () => {
    beforeEach(async () => {
      await db
        .update(schema.organizations)
        .set({ stripeCustomerId: `cus_${generateId()}` })
        .where(eq(schema.organizations.id, fx.orgId));
      jest.spyOn(StripeService, "isConfigured").mockReturnValue(true);
    });

    it("copies the new name to the customer once", async () => {
      const update = jest
        .spyOn(StripeService, "updateCustomerName")
        .mockResolvedValue(undefined);
      expect((await patch({ name: "Acme Corp" })).status).toBe(200);
      await eventually(() => update.mock.calls.length > 0, Boolean);
      const { stripeCustomerId } = await orgRow();
      expect(update).toHaveBeenCalledTimes(1);
      expect(update).toHaveBeenCalledWith(stripeCustomerId, "Acme Corp");
    });

    it("leaves the customer alone when only the zone changes (#1407)", async () => {
      const update = jest
        .spyOn(StripeService, "updateCustomerName")
        .mockResolvedValue(undefined);
      expect((await patch({ timezone: "Asia/Kolkata" })).status).toBe(200);
      await new Promise((r) => setTimeout(r, 300));
      expect(update).not.toHaveBeenCalled();
    });

    it("still renames when Stripe fails", async () => {
      const update = jest
        .spyOn(StripeService, "updateCustomerName")
        .mockRejectedValue(new Error("stripe down"));
      const res = await patch({ name: "Acme Corp" });
      expect(res.status).toBe(200);
      await eventually(() => update.mock.calls.length > 0, Boolean);
      expect((await orgRow()).name).toBe("Acme Corp");
    });
  });

  // ── Concurrency ─────────────────────────────────────────────────────

  it("concurrent renames each record the name they replaced; the last writer wins", async () => {
    const [a, b] = await Promise.all([
      patch({ name: "Name A" }),
      patch({ name: "Name B" }),
    ]);
    expect(a.status).toBe(200);
    expect(b.status).toBe(200);

    const rows = await eventually(auditRows, atLeast(2));
    expect(rows).toHaveLength(2);
    const changes = rows.map((r) => r.metadata as { from: string; to: string });
    // The writes serialized: one replaced the original, the other replaced
    // the first one's result, and the row holds the second one's name.
    const first = changes.find((c) => c.from === ORIGINAL)!;
    const second = changes.find((c) => c.from !== ORIGINAL)!;
    expect(first).toBeDefined();
    expect(second.from).toBe(first.to);
    expect((await orgRow()).name).toBe(second.to);
  });
});
