/**
 * Route wiring for the seats endpoints (#584, slice 2). SeatService logic is
 * covered by its own integration suite; this asserts the HTTP surface —
 * status, payload shape, and role authz — through real requests.
 */

import {
  jest,
  describe,
  it,
  expect,
  beforeEach,
  afterEach,
} from "@jest/globals";
import crypto from "crypto";
import request from "supertest";
import { Request, Response, NextFunction } from "express";
import { drizzle } from "drizzle-orm/postgres-js";
import { eq, like } from "drizzle-orm";
import postgres from "postgres";

import * as schema from "../../../db/schema/index.js";
import type { DbClient } from "../../../db/repositories/base.repository.js";
import { ApiCode } from "../../../constants/api-codes.constants.js";
// The real class: `../utils/application.util.js` loads SeatService (and its
// Auth0Service) statically, before the module mock below registers, so the
// accept path calls this one and a test spies on it directly.
import { Auth0Service as RealAuth0Service } from "../../../services/auth0.service.js";
import {
  generateId,
  createUser,
  createOrganization,
  createOrganizationUser,
  teardownOrg,
  seedRbacForOrg,
} from "../utils/application.util.js";

const AUTH0_ID = "auth0|seats-caller";

jest.unstable_mockModule("../../../middleware/auth.middleware.js", () => ({
  // `x-test-sub` / `x-test-iss` stand in for another verified token (#950).
  jwtCheck: (req: Request, _res: Response, next: NextFunction) => {
    if (req.headers.authorization) {
      const sub = req.headers["x-test-sub"] ?? AUTH0_ID;
      const iss = req.headers["x-test-iss"];
      req.auth = { payload: { sub, iss } } as never;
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

// #1184: the SES webhook's SNS signature check; the topic check stays real.
jest.unstable_mockModule("sns-validator", () => ({
  default: class {
    validate(message: unknown, cb: (err: Error | null, m?: unknown) => void) {
      cb(null, message);
    }
  },
}));

const { app } = await import("../../../app.js");
const { environment } = await import("../../../environment.js");
const { MailerService } = await import("../../../services/mailer.service.js");

describe("Organization seats routes (#584)", () => {
  let connection!: ReturnType<typeof postgres>;
  let db!: DbClient;
  const asDrizzle = () => db as ReturnType<typeof drizzle>;
  const auth = (r: request.Test) => r.set("Authorization", "Bearer test");

  async function seed(role: "owner" | "admin" | "member") {
    const u = createUser(AUTH0_ID, { email: "caller@x.com" });
    await asDrizzle()
      .insert(schema.users)
      .values(u as never);
    const org = createOrganization(u.id);
    await asDrizzle()
      .insert(schema.organizations)
      .values(org as never);
    await seedRbacForOrg(asDrizzle(), org.id);
    await asDrizzle()
      .insert(schema.organizationUsers)
      .values(createOrganizationUser(org.id, u.id, { role }) as never);
    // Point the org at an unlimited test tier so seat resolution succeeds.
    const slug = `seat-route-test-${generateId()}`;
    await asDrizzle()
      .insert(schema.tiers)
      .values({
        id: generateId(),
        created: Date.now(),
        createdBy: "SYSTEM_TEST",
        slug,
        displayName: "Route Test Tier",
        maxSeats: null,
      } as never);
    await asDrizzle()
      .update(schema.organizations)
      .set({ tier: slug })
      .where(eq(schema.organizations.id, org.id));
  }

  /** A separate inviter org with a pending member invite for `email`. */
  async function pendingInvite(email: string) {
    const inviter = createUser(`auth0|${generateId()}`);
    await asDrizzle()
      .insert(schema.users)
      .values(inviter as never);
    const orgB = createOrganization(inviter.id);
    await asDrizzle()
      .insert(schema.organizations)
      .values(orgB as never);
    await seedRbacForOrg(asDrizzle(), orgB.id);
    await asDrizzle()
      .insert(schema.organizationUsers)
      .values(
        createOrganizationUser(orgB.id, inviter.id, { role: "owner" }) as never
      );
    const token = `tok-${generateId()}`;
    await asDrizzle()
      .insert(schema.invitations)
      .values({
        id: generateId(),
        created: Date.now(),
        createdBy: inviter.id,
        updated: null,
        updatedBy: null,
        deleted: null,
        deletedBy: null,
        organizationId: orgB.id,
        email,
        role: "member",
        tokenHash: crypto.createHash("sha256").update(token).digest("hex"),
        status: "pending",
        expiresAt: Date.now() + 3_600_000,
        invitedByUserId: inviter.id,
        acceptedByUserId: null,
        acceptedAt: null,
      } as never);

    return { orgId: orgB.id, token };
  }

  beforeEach(async () => {
    if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL not set");
    connection = postgres(process.env.DATABASE_URL, { max: 2 });
    db = drizzle(connection, { schema });
    await teardownOrg(asDrizzle());
  });

  afterEach(async () => {
    await teardownOrg(asDrizzle());
    await asDrizzle()
      .delete(schema.tiers)
      .where(like(schema.tiers.slug, "seat-route-test-%"));
    await connection.end();
  });

  it("owner: POST /invitations → 200 with inviteUrl, no tokenHash", async () => {
    await seed("owner");
    const res = await auth(
      request(app)
        .post("/api/organization/invitations")
        .send({ email: "new@x.com", role: "member", sendEmail: false })
    );
    expect(res.status).toBe(200);
    expect(res.body.payload.email).toBe("new@x.com");
    expect(res.body.payload.inviteUrl).toContain("token=");
    expect(res.body.payload.tokenHash).toBeUndefined();
  });

  it("owner: GET /invitations and GET /members return the expected shapes", async () => {
    await seed("owner");
    await auth(
      request(app)
        .post("/api/organization/invitations")
        .send({ email: "p@x.com", role: "member", sendEmail: false })
    );

    const list = await auth(request(app).get("/api/organization/invitations"));
    expect(list.status).toBe(200);
    expect(list.body.payload.invitations).toHaveLength(1);

    const members = await auth(request(app).get("/api/organization/members"));
    expect(members.status).toBe(200);
    expect(members.body.payload.members).toHaveLength(1);
    expect(members.body.payload.members[0].roles).toEqual(["owner"]);
    // #585: seatUsage rides on the members response — 1 owner + the 1 pending
    // invite created above; unlimited test tier → max null.
    expect(members.body.payload.seatUsage).toEqual({ used: 2, max: null });
  });

  it("owner: revoke a pending invitation → 200 revoked", async () => {
    await seed("owner");
    const created = await auth(
      request(app)
        .post("/api/organization/invitations")
        .send({ email: "r@x.com", role: "member", sendEmail: false })
    );
    const id = created.body.payload.id;
    const revoked = await auth(
      request(app).post(`/api/organization/invitations/${id}/revoke`)
    );
    expect(revoked.status).toBe(200);
    expect(revoked.body.payload.status).toBe("revoked");
  });

  it("member: POST /invitations → 403 PERMISSION_DENIED", async () => {
    await seed("member");
    const res = await auth(
      request(app)
        .post("/api/organization/invitations")
        .send({ email: "x@x.com", role: "member", sendEmail: false })
    );
    expect(res.status).toBe(403);
    expect(res.body.code).toBe(ApiCode.PERMISSION_DENIED);
  });

  it("rejects an invalid invite body → 400", async () => {
    await seed("owner");
    const res = await auth(
      request(app)
        .post("/api/organization/invitations")
        .send({ email: "not-an-email", role: "owner", sendEmail: false })
    );
    expect(res.status).toBe(400);
    expect(res.body.code).toBe(ApiCode.ORGANIZATION_INVALID_PAYLOAD);
    // #745: names the first failing field, and every issue is in details.
    expect(res.body.message).toMatch(/^Invalid invitation payload: email: /);
    expect(
      res.body.details.issues.map((i: { path: string[] }) => i.path[0])
    ).toEqual(["email", "role"]);
  });

  it("#1101: an email over 254 characters → 400 naming its length", async () => {
    await seed("owner");
    const res = await auth(
      request(app)
        .post("/api/organization/invitations")
        .send({
          email: "a".repeat(288) + "@example.com",
          role: "member",
          sendEmail: false,
        })
    );
    expect(res.status).toBe(400);
    expect(res.body.code).toBe(ApiCode.ORGANIZATION_INVALID_PAYLOAD);
    expect(res.body.message).toBe(
      "Invalid invitation payload: email: Email must be 254 characters or fewer"
    );
  });

  it("#745: accept with a malformed body → 400 naming token", async () => {
    await seed("owner");
    const res = await auth(
      request(app).post("/api/organization/invitations/accept").send({})
    );
    expect(res.status).toBe(400);
    expect(res.body.code).toBe(ApiCode.ORGANIZATION_INVALID_PAYLOAD);
    expect(res.body.message).toMatch(
      /^Invalid invitation accept payload: token: /
    );
  });

  it("accept: POST /invitations/accept binds the caller to the invited org", async () => {
    await seed("owner"); // AUTH0_ID is a member of org A (email caller@x.com)
    const { orgId: inviterOrgId, token } = await pendingInvite("caller@x.com");

    const res = await auth(
      request(app).post("/api/organization/invitations/accept").send({ token })
    );
    expect(res.status).toBe(200);
    expect(res.body.payload.organization.id).toBe(inviterOrgId);
    expect(res.body.payload.role).toBe("member");
  });

  // #950: a brand-new invitee on an OIDC install is created from the profile
  // at the token's own issuer; the route must pass it through.
  it("accept: a new invitee's profile is fetched from the token's issuer", async () => {
    const { orgId: inviterOrgId, token } = await pendingInvite("kc-new@x.com");
    const sub = `kc|${generateId()}`;
    const iss = "http://auth.portalai.localhost/realms/portalai";
    const spy = jest
      .spyOn(RealAuth0Service, "getAuth0UserProfile")
      .mockResolvedValue({ sub, email: "kc-new@x.com" });
    try {
      const res = await auth(
        request(app)
          .post("/api/organization/invitations/accept")
          .set("x-test-sub", sub)
          .set("x-test-iss", iss)
          .send({ token })
      );
      expect(res.status).toBe(200);
      expect(res.body.payload.organization.id).toBe(inviterOrgId);
      expect(spy).toHaveBeenCalledWith("test", iss);
    } finally {
      spy.mockRestore();
    }
  });

  it("accept: unknown token → 404", async () => {
    await seed("member");
    const res = await auth(
      request(app)
        .post("/api/organization/invitations/accept")
        .send({ token: "does-not-exist" })
    );
    expect(res.status).toBe(404);
  });

  it("owner: DELETE /members/:userId removes a member → 204", async () => {
    await seed("owner");
    const [callerMembership] = await asDrizzle()
      .select()
      .from(schema.organizationUsers)
      .where(eq(schema.organizationUsers.role, "owner"));
    // A second, removable member in the caller's org.
    const m = createUser(`auth0|${generateId()}`);
    await asDrizzle()
      .insert(schema.users)
      .values(m as never);
    await asDrizzle()
      .insert(schema.organizationUsers)
      .values(
        createOrganizationUser(callerMembership.organizationId, m.id, {
          role: "member",
        }) as never
      );

    const res = await auth(
      request(app).delete(`/api/organization/members/${m.id}`)
    );
    expect(res.status).toBe(204);
  });

  it("owner: DELETE the last owner → 409 LAST_OWNER_REMOVAL", async () => {
    await seed("owner");
    // The caller is the only owner; find their user id from the membership.
    const [callerMembership] = await asDrizzle()
      .select()
      .from(schema.organizationUsers)
      .where(eq(schema.organizationUsers.role, "owner"));
    const res = await auth(
      request(app).delete(
        `/api/organization/members/${callerMembership.userId}`
      )
    );
    expect(res.status).toBe(409);
    expect(res.body.code).toBe(ApiCode.LAST_OWNER_REMOVAL);
  });

  // ── #1184: invitation email ───────────────────────────────────────────

  describe("invitation email (#1184)", () => {
    const fakeTransport = () => ({
      provider: "ses" as const,
      send: jest.fn(async () => ({ messageId: `msg-${generateId()}` })),
    });

    afterEach(() => MailerService.setTransportForTests(undefined));

    it("emails the invitee when asked, and the list shows the send and that email is on", async () => {
      const transport = fakeTransport();
      MailerService.setTransportForTests(transport);
      await seed("owner");

      const created = await auth(
        request(app)
          .post("/api/organization/invitations")
          .send({ email: "sam@x.com", role: "member", sendEmail: true })
      );
      expect(created.status).toBe(200);
      expect(created.body.payload.emailDelivery).toEqual({ status: "sent" });
      expect(created.body.payload.inviteUrl).toMatch(/token=/);
      expect(transport.send).toHaveBeenCalledTimes(1);

      const listed = await auth(
        request(app).get("/api/organization/invitations")
      );
      expect(listed.body.payload.emailEnabled).toBe(true);
      expect(listed.body.payload.invitations[0]).toMatchObject({
        email: "sam@x.com",
        emailStatus: "sent",
      });
      expect(listed.body.payload.invitations[0].inviteUrl).toBeUndefined();
    });

    it("with email off: the list says so, and asking for an email is a 409 that writes nothing", async () => {
      MailerService.setTransportForTests(null);
      await seed("owner");

      const listed = await auth(
        request(app).get("/api/organization/invitations")
      );
      expect(listed.body.payload.emailEnabled).toBe(false);

      const res = await auth(
        request(app)
          .post("/api/organization/invitations")
          .send({ email: "sam@x.com", role: "member", sendEmail: true })
      );
      expect(res.status).toBe(409);
      expect(res.body.code).toBe(ApiCode.EMAIL_NOT_CONFIGURED);
      const after = await auth(
        request(app).get("/api/organization/invitations")
      );
      expect(after.body.payload.invitations).toHaveLength(0);
    });

    it("resend requires the email choice, and emails the new link when asked", async () => {
      const transport = fakeTransport();
      MailerService.setTransportForTests(transport);
      await seed("owner");
      const created = await auth(
        request(app)
          .post("/api/organization/invitations")
          .send({ email: "sam@x.com", role: "member", sendEmail: false })
      );
      const id = created.body.payload.id;

      const bad = await auth(
        request(app).post(`/api/organization/invitations/${id}/resend`).send({})
      );
      expect(bad.status).toBe(400);
      expect(bad.body.code).toBe(ApiCode.ORGANIZATION_INVALID_PAYLOAD);

      const resent = await auth(
        request(app)
          .post(`/api/organization/invitations/${id}/resend`)
          .send({ sendEmail: true })
      );
      expect(resent.status).toBe(200);
      expect(resent.body.payload.emailDelivery).toEqual({ status: "sent" });
      expect(resent.body.payload.inviteUrl).not.toBe(
        created.body.payload.inviteUrl
      );
      expect(transport.send).toHaveBeenCalledTimes(1);
    });

    it("a permanent bounce through the SES webhook shows in the list", async () => {
      const topic = "arn:aws:sns:us-east-1:123456789012:portalai-test-ses";
      const original = environment.SES_EVENTS_TOPIC_ARN;
      environment.SES_EVENTS_TOPIC_ARN = topic;
      try {
        MailerService.setTransportForTests({
          provider: "ses" as const,
          send: jest.fn(async () => ({ messageId: "ses-msg-bounce-1" })),
        });
        await seed("owner");
        await auth(
          request(app)
            .post("/api/organization/invitations")
            .send({ email: "gone@x.com", role: "member", sendEmail: true })
        );

        const hook = await request(app)
          .post("/api/webhooks/ses")
          .set("Content-Type", "text/plain")
          .send(
            JSON.stringify({
              Type: "Notification",
              MessageId: "sns-1",
              TopicArn: topic,
              Message: JSON.stringify({
                eventType: "Bounce",
                bounce: { bounceType: "Permanent" },
                mail: { messageId: "ses-msg-bounce-1" },
              }),
            })
          );
        expect(hook.status).toBe(200);
        expect(hook.body.updated).toBe(true);

        const listed = await auth(
          request(app).get("/api/organization/invitations")
        );
        expect(listed.body.payload.invitations[0]).toMatchObject({
          email: "gone@x.com",
          emailStatus: "bounced",
        });
      } finally {
        environment.SES_EVENTS_TOPIC_ARN = original;
      }
    });
  });
});
