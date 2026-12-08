/**
 * Integration tests for SeatService (#584, slice 2).
 *
 * Exercises invite/list/revoke/resend + the tier seat cap against the real DB:
 * the cap counts members + pending invites, is fail-closed, and — the point of
 * the per-org advisory lock — cannot be overshot by concurrent invites. Authz
 * (owner+admin invite, member denied) and audit emission are verified too.
 */

import {
  describe,
  it,
  expect,
  beforeEach,
  afterEach,
  jest,
} from "@jest/globals";
import { drizzle } from "drizzle-orm/postgres-js";
import { eq, and, like } from "drizzle-orm";
import postgres from "postgres";

import {
  GroupModelFactory,
  RoleModelFactory,
  UserGroupModelFactory,
  UserRoleModelFactory,
} from "@portalai/core/models";

import * as schema from "../../../db/schema/index.js";
import type { DbClient } from "../../../db/repositories/base.repository.js";
import { SeatService } from "../../../services/seat.service.js";
import { Auth0Service } from "../../../services/auth0.service.js";
import { DbService } from "../../../services/db.service.js";
import { ApiError } from "../../../services/http.service.js";
import { ApiCode } from "../../../constants/api-codes.constants.js";
import { environment } from "../../../environment.js";
import type { PermissionContext } from "../../../services/permission.service.js";
import {
  generateId,
  createUser,
  createOrganization,
  createOrganizationUser,
  teardownOrg,
  seedRbacForOrg,
} from "../utils/application.util.js";
import { atLeast, eventually } from "../utils/eventually.util.js";

const AUDIT = { sourceIp: "203.0.113.4", userAgent: "jest" };

describe("SeatService Integration Tests", () => {
  let connection!: ReturnType<typeof postgres>;
  let db!: DbClient;
  let orgId: string;
  let ownerId: string;
  let owner: PermissionContext;
  let tierSlug: string;

  const asDrizzle = () => db as ReturnType<typeof drizzle>;

  /** Point the org at a dedicated tier with the given seat cap (null = unlimited). */
  async function setSeatCap(maxSeats: number | null) {
    const client = asDrizzle();
    await client.insert(schema.tiers).values({
      id: generateId(),
      created: Date.now(),
      createdBy: "SYSTEM_TEST",
      slug: tierSlug,
      displayName: "Seat Test Tier",
      maxSeats,
    } as never);
    await client
      .update(schema.organizations)
      .set({ tier: tierSlug })
      .where(eq(schema.organizations.id, orgId));
  }

  beforeEach(async () => {
    if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL not set");
    connection = postgres(process.env.DATABASE_URL, { max: 6 });
    db = drizzle(connection, { schema });
    await teardownOrg(asDrizzle());

    const u = createUser(`auth0|${generateId()}`);
    await asDrizzle()
      .insert(schema.users)
      .values(u as never);
    ownerId = u.id;
    const org = createOrganization(u.id);
    await asDrizzle()
      .insert(schema.organizations)
      .values(org as never);
    orgId = org.id;
    await seedRbacForOrg(asDrizzle(), orgId);
    // The owner is a member (counts toward seats + appears in listMembers).
    await asDrizzle()
      .insert(schema.organizationUsers)
      .values(
        createOrganizationUser(orgId, ownerId, { role: "owner" }) as never
      );
    owner = { userId: ownerId, organizationId: orgId, roles: ["owner"] };
    tierSlug = `seat-cap-test-${generateId()}`;
  });

  afterEach(async () => {
    // Invite, revoke, accept and remove write their audit rows unawaited. Let
    // them land before teardown, or a late insert trips the audit_log →
    // organizations foreign key mid-delete.
    await new Promise((r) => setTimeout(r, 150));
    await teardownOrg(asDrizzle());
    // Test tiers are not covered by teardownOrg; remove ours (orgs already gone).
    await asDrizzle()
      .delete(schema.tiers)
      .where(like(schema.tiers.slug, "seat-cap-test-%"));
    await connection.end();
  });

  const auditRows = (action: string) =>
    asDrizzle()
      .select()
      .from(schema.auditLog)
      .where(
        and(
          eq(schema.auditLog.organizationId, orgId),
          eq(schema.auditLog.action, action as never)
        )
      );

  // ── invite + token handling ─────────────────────────────────────────

  it("invite creates a pending row + inviteUrl and stores only the token hash", async () => {
    await setSeatCap(null);
    const res = await SeatService.invite(
      owner,
      { email: "Invitee@Example.com", role: "member", sendEmail: false },
      AUDIT
    );

    expect(res.status).toBe("pending");
    expect(res.email).toBe("invitee@example.com"); // normalized
    expect(res.role).toBe("member");
    // On the configured web origin, not just any URL with a token (#889).
    const [linkBase, linkToken] = res.inviteUrl!.split("?token=");
    expect(linkBase).toBe(`${environment.WEB_APP_URL}/invitations/accept`);
    expect(linkToken).toMatch(/^[0-9a-f]{64}$/);
    expect((res as Record<string, unknown>).tokenHash).toBeUndefined();

    const [row] = await asDrizzle()
      .select()
      .from(schema.invitations)
      .where(eq(schema.invitations.id, res.id));
    expect(row.tokenHash).toBeDefined();
    // The stored hash is not the plaintext token from the URL.
    const token = res.inviteUrl!.split("token=")[1];
    expect(row.tokenHash).not.toBe(token);

    expect(
      await eventually(() => auditRows("member.invite"), atLeast(1))
    ).toHaveLength(1);
  });

  // ── seat cap ────────────────────────────────────────────────────────

  it("enforces the seat cap counting members + pending invites", async () => {
    await setSeatCap(2); // owner is member #1
    // One invite reserves the 2nd seat.
    await SeatService.invite(
      owner,
      { email: "a@x.com", role: "member", sendEmail: false },
      AUDIT
    );
    // The next exceeds the cap.
    await expect(
      SeatService.invite(
        owner,
        { email: "b@x.com", role: "member", sendEmail: false },
        AUDIT
      )
    ).rejects.toMatchObject({ code: ApiCode.SEAT_LIMIT_EXCEEDED });
  });

  it("maxSeats = null (unlimited) never denies", async () => {
    await setSeatCap(null);
    for (const email of ["a@x.com", "b@x.com", "c@x.com"]) {
      await expect(
        SeatService.invite(
          owner,
          { email, role: "member", sendEmail: false },
          AUDIT
        )
      ).resolves.toBeDefined();
    }
  });

  it("concurrent invites racing the last seat: exactly one wins", async () => {
    await setSeatCap(2); // owner + 1 free seat
    const results = await Promise.allSettled([
      SeatService.invite(
        owner,
        { email: "r1@x.com", role: "member", sendEmail: false },
        AUDIT
      ),
      SeatService.invite(
        owner,
        { email: "r2@x.com", role: "member", sendEmail: false },
        AUDIT
      ),
    ]);
    const fulfilled = results.filter((r) => r.status === "fulfilled");
    const rejected = results.filter((r) => r.status === "rejected");
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect((rejected[0] as PromiseRejectedResult).reason).toMatchObject({
      code: ApiCode.SEAT_LIMIT_EXCEEDED,
    });
  });

  it("revoke frees a reserved seat", async () => {
    await setSeatCap(2);
    const inv = await SeatService.invite(
      owner,
      { email: "a@x.com", role: "member", sendEmail: false },
      AUDIT
    );
    // Cap now reached.
    await expect(
      SeatService.invite(
        owner,
        { email: "b@x.com", role: "member", sendEmail: false },
        AUDIT
      )
    ).rejects.toMatchObject({ code: ApiCode.SEAT_LIMIT_EXCEEDED });
    // Revoke frees the seat.
    await SeatService.revoke(owner, inv.id, AUDIT);
    await expect(
      SeatService.invite(
        owner,
        { email: "b@x.com", role: "member", sendEmail: false },
        AUDIT
      )
    ).resolves.toBeDefined();
    expect(
      await eventually(() => auditRows("member.invite.revoke"), atLeast(1))
    ).toHaveLength(1);
  });

  // ── getPendingInvitation (#847) ─────────────────────────────────────

  it("getPendingInvitation returns a pending invitation without its token", async () => {
    await setSeatCap(null);
    const inv = await SeatService.invite(
      owner,
      { email: "a@x.com", role: "member", sendEmail: false },
      AUDIT
    );
    const got = await SeatService.getPendingInvitation(owner, inv.id);
    expect(got).toMatchObject({
      id: inv.id,
      email: "a@x.com",
      role: "member",
      status: "pending",
    });
    expect(got.inviteUrl).toBeUndefined();
    expect(got).not.toHaveProperty("tokenHash");
  });

  it("getPendingInvitation 404s a revoked invitation and another org's", async () => {
    await setSeatCap(null);
    const inv = await SeatService.invite(
      owner,
      { email: "a@x.com", role: "member", sendEmail: false },
      AUDIT
    );
    await SeatService.revoke(owner, inv.id, AUDIT);
    await expect(
      SeatService.getPendingInvitation(owner, inv.id)
    ).rejects.toMatchObject({ code: ApiCode.INVITATION_NOT_FOUND });

    const live = await SeatService.invite(
      owner,
      { email: "b@x.com", role: "member", sendEmail: false },
      AUDIT
    );
    // An owner of another org, who can invite there, can't read this org's.
    const u2 = createUser(`auth0|${generateId()}`);
    await asDrizzle()
      .insert(schema.users)
      .values(u2 as never);
    const org2 = createOrganization(u2.id);
    await asDrizzle()
      .insert(schema.organizations)
      .values(org2 as never);
    await seedRbacForOrg(asDrizzle(), org2.id);
    await asDrizzle()
      .insert(schema.organizationUsers)
      .values(
        createOrganizationUser(org2.id, u2.id, { role: "owner" }) as never
      );
    const otherOrg: PermissionContext = {
      userId: u2.id,
      organizationId: org2.id,
      roles: ["owner"],
    };
    await expect(
      SeatService.getPendingInvitation(otherOrg, live.id)
    ).rejects.toMatchObject({ code: ApiCode.INVITATION_NOT_FOUND });
  });

  it("getPendingInvitation needs member.invite", async () => {
    await setSeatCap(null);
    const inv = await SeatService.invite(
      owner,
      { email: "a@x.com", role: "member", sendEmail: false },
      AUDIT
    );
    const member: PermissionContext = {
      userId: "u-member",
      organizationId: orgId,
      roles: ["member"],
    };
    await expect(
      SeatService.getPendingInvitation(member, inv.id)
    ).rejects.toMatchObject({ status: 403 });
  });

  // ── resend ──────────────────────────────────────────────────────────

  it("resend rotates the token (old link no longer valid) and re-audits", async () => {
    await setSeatCap(null);
    const inv = await SeatService.invite(
      owner,
      { email: "a@x.com", role: "member", sendEmail: false },
      AUDIT
    );
    const oldToken = inv.inviteUrl!.split("token=")[1];
    const resent = await SeatService.resend(
      owner,
      inv.id,
      { sendEmail: false },
      AUDIT
    );
    const newToken = resent.inviteUrl!.split("token=")[1];
    expect(newToken).not.toBe(oldToken);

    const [row] = await asDrizzle()
      .select()
      .from(schema.invitations)
      .where(eq(schema.invitations.id, inv.id));
    // Stored hash now matches the NEW token, not the old one.
    expect(row.tokenHash).not.toBe(oldToken);
    expect(
      await eventually(() => auditRows("member.invite.resend"), atLeast(1))
    ).toHaveLength(1);
  });

  // ── no real web origin in production (#889) ─────────────────────────

  describe("in production with a loopback WEB_APP_URL", () => {
    const restores: (() => void)[] = [];
    const goProduction = () => {
      const node = jest.replaceProperty(environment, "NODE_ENV", "production");
      const web = jest.replaceProperty(
        environment,
        "WEB_APP_URL",
        "http://localhost:3000"
      );
      restores.push(
        () => node.restore(),
        () => web.restore()
      );
    };
    afterEach(() => {
      while (restores.length) restores.pop()!();
    });

    it("invite refuses with INVITATION_LINK_UNCONFIGURED and writes no row", async () => {
      await setSeatCap(null);
      goProduction();
      await expect(
        SeatService.invite(
          owner,
          { email: "b@x.com", role: "member", sendEmail: false },
          AUDIT
        )
      ).rejects.toMatchObject({
        status: 503,
        code: ApiCode.INVITATION_LINK_UNCONFIGURED,
      });
      const rows = await asDrizzle()
        .select()
        .from(schema.invitations)
        .where(eq(schema.invitations.organizationId, orgId));
      expect(rows).toHaveLength(0);
    });

    it("resend refuses and leaves the stored token as it was", async () => {
      await setSeatCap(null);
      const inv = await SeatService.invite(
        owner,
        { email: "c@x.com", role: "member", sendEmail: false },
        AUDIT
      );
      const [before] = await asDrizzle()
        .select()
        .from(schema.invitations)
        .where(eq(schema.invitations.id, inv.id));
      goProduction();
      await expect(
        SeatService.resend(owner, inv.id, { sendEmail: false }, AUDIT)
      ).rejects.toMatchObject({ code: ApiCode.INVITATION_LINK_UNCONFIGURED });
      const [after] = await asDrizzle()
        .select()
        .from(schema.invitations)
        .where(eq(schema.invitations.id, inv.id));
      expect(after.tokenHash).toBe(before.tokenHash);
      expect(after.expiresAt).toBe(before.expiresAt);
    });

    it("still lets an owner revoke, which builds no link", async () => {
      await setSeatCap(null);
      const inv = await SeatService.invite(
        owner,
        { email: "d@x.com", role: "member", sendEmail: false },
        AUDIT
      );
      goProduction();
      await SeatService.revoke(owner, inv.id, AUDIT);
      const [row] = await asDrizzle()
        .select()
        .from(schema.invitations)
        .where(eq(schema.invitations.id, inv.id));
      expect(row.status).toBe("revoked");
    });
  });

  // ── conflicts ───────────────────────────────────────────────────────

  it("rejects inviting an existing member (MEMBER_ALREADY_EXISTS)", async () => {
    await setSeatCap(null);
    const memberUser = createUser(`auth0|${generateId()}`, {
      email: "member@x.com",
    });
    await asDrizzle()
      .insert(schema.users)
      .values(memberUser as never);
    await asDrizzle()
      .insert(schema.organizationUsers)
      .values(
        createOrganizationUser(orgId, memberUser.id, {
          role: "member",
        }) as never
      );
    await expect(
      SeatService.invite(
        owner,
        { email: "member@x.com", role: "member", sendEmail: false },
        AUDIT
      )
    ).rejects.toMatchObject({ code: ApiCode.MEMBER_ALREADY_EXISTS });
  });

  it("rejects a duplicate pending invite (INVITATION_ALREADY_PENDING)", async () => {
    await setSeatCap(null);
    await SeatService.invite(
      owner,
      { email: "dup@x.com", role: "member", sendEmail: false },
      AUDIT
    );
    await expect(
      SeatService.invite(
        owner,
        { email: "dup@x.com", role: "member", sendEmail: false },
        AUDIT
      )
    ).rejects.toMatchObject({ code: ApiCode.INVITATION_ALREADY_PENDING });
  });

  // ── authz ───────────────────────────────────────────────────────────

  it("a member caller cannot invite; an admin can", async () => {
    await setSeatCap(null);
    const member: PermissionContext = {
      userId: "u-member",
      organizationId: orgId,
      roles: ["member"],
    };
    await expect(
      SeatService.invite(
        member,
        { email: "x@x.com", role: "member", sendEmail: false },
        AUDIT
      )
    ).rejects.toBeInstanceOf(ApiError);

    const admin: PermissionContext = {
      userId: ownerId,
      organizationId: orgId,
      roles: ["admin"],
    };
    await expect(
      SeatService.invite(
        admin,
        { email: "y@x.com", role: "member", sendEmail: false },
        AUDIT
      )
    ).resolves.toBeDefined();
  });

  it("a member caller CAN read the roster + seat usage (#621 Finding B)", async () => {
    await setSeatCap(null);
    const member: PermissionContext = {
      userId: "u-member",
      organizationId: orgId,
      roles: ["member"],
    };
    // Reading the members list requires only org membership — a member can see
    // who else is in the org (invite/remove/role changes stay gated above).
    const members = await SeatService.listMembers(member);
    expect(members.map((m) => m.userId)).toContain(ownerId);
    const usage = await SeatService.seatUsage(member);
    expect(usage.used).toBeGreaterThanOrEqual(1);
  });

  // ── listing ─────────────────────────────────────────────────────────

  it("listMembers returns the owner; listInvitations returns pending", async () => {
    await setSeatCap(null);
    await SeatService.invite(
      owner,
      { email: "p@x.com", role: "admin", sendEmail: false },
      AUDIT
    );

    const members = await SeatService.listMembers(owner);
    expect(members).toHaveLength(1);
    expect(members[0].userId).toBe(ownerId);
    expect(members[0].roles).toEqual(["owner"]);

    const invitations = await SeatService.listInvitations(owner);
    expect(invitations).toHaveLength(1);
    expect(invitations[0].email).toBe("p@x.com");
    expect(
      (invitations[0] as Record<string, unknown>).tokenHash
    ).toBeUndefined();
  });

  // ── getMember (#1100) ───────────────────────────────────────────────

  it("getMember returns the caller in listMembers' shape, without groups", async () => {
    const group = new GroupModelFactory()
      .create("system")
      .update({
        organizationId: orgId,
        name: `G ${generateId().slice(0, 6)}`,
        description: null,
      })
      .parse();
    await asDrizzle()
      .insert(schema.groups)
      .values(group as never);
    await asDrizzle()
      .insert(schema.userGroup)
      .values(
        new UserGroupModelFactory()
          .create("system")
          .update({ userId: ownerId, organizationId: orgId, groupId: group.id })
          .parse() as never
      );
    const [listed] = await SeatService.listMembers(owner);
    expect(listed.groupIds).toEqual([group.id]);
    const member = await SeatService.getMember(orgId, ownerId);
    // The portal prompt doesn't use groups, so getMember skips that query.
    expect(member).toEqual({ ...listed, groupIds: [] });
    expect(member?.roles).toEqual(["owner"]);
  });

  it("getMember includes an assigned custom role's slug", async () => {
    const role = new RoleModelFactory()
      .create("system")
      .update({
        organizationId: orgId,
        name: `Analyst ${generateId().slice(0, 6)}`,
        slug: `analyst-${generateId().slice(0, 6)}`,
        kind: "custom",
      })
      .parse();
    await asDrizzle()
      .insert(schema.roles)
      .values(role as never);
    await asDrizzle()
      .insert(schema.userRole)
      .values(
        new UserRoleModelFactory()
          .create("system")
          .update({ userId: ownerId, organizationId: orgId, roleId: role.id })
          .parse() as never
      );
    const member = await SeatService.getMember(orgId, ownerId);
    expect(member?.roleSlugs).toContain(role.slug);
  });

  it("getMember is null for a user of another organization", async () => {
    const other = createUser(`auth0|${generateId()}`);
    await asDrizzle()
      .insert(schema.users)
      .values(other as never);
    const otherOrg = createOrganization(other.id);
    await asDrizzle()
      .insert(schema.organizations)
      .values(otherOrg as never);
    await asDrizzle()
      .insert(schema.organizationUsers)
      .values(
        createOrganizationUser(otherOrg.id, other.id, {
          role: "owner",
        }) as never
      );
    expect(await SeatService.getMember(orgId, other.id)).toBeNull();
    // And this org's owner isn't a member there.
    expect(await SeatService.getMember(otherOrg.id, ownerId)).toBeNull();
  });

  it("getMember is null for a removed member", async () => {
    await asDrizzle()
      .update(schema.organizationUsers)
      .set({ deleted: Date.now(), deletedBy: "SYSTEM_TEST" } as never)
      .where(eq(schema.organizationUsers.userId, ownerId));
    expect(await SeatService.getMember(orgId, ownerId)).toBeNull();
  });

  // ── seat usage (#585) ───────────────────────────────────────────────

  it("seatUsage counts members + pending invites and reports the cap", async () => {
    await setSeatCap(5);
    await SeatService.invite(
      owner,
      { email: "u@x.com", role: "member", sendEmail: false },
      AUDIT
    );
    const usage = await SeatService.seatUsage(owner);
    expect(usage.used).toBe(2); // owner member + 1 pending invite
    expect(usage.max).toBe(5);
  });

  it("seatUsage max is null when the tier is uncapped", async () => {
    await setSeatCap(null);
    const usage = await SeatService.seatUsage(owner);
    expect(usage.max).toBeNull();
    expect(usage.used).toBe(1); // just the owner
  });

  // ── accept ──────────────────────────────────────────────────────────

  it("acceptByToken binds the invitee as a member and is idempotent", async () => {
    await setSeatCap(null);
    const inv = await SeatService.invite(
      owner,
      { email: "joiner@x.com", role: "member", sendEmail: false },
      AUDIT
    );
    const token = inv.inviteUrl!.split("token=")[1];
    const invitee = createUser(`auth0|${generateId()}`, {
      email: "joiner@x.com",
    });
    await asDrizzle()
      .insert(schema.users)
      .values(invitee as never);

    const res = await SeatService.acceptByToken(
      invitee.auth0Id,
      { authorization: "Bearer x", issuer: undefined },
      token,
      AUDIT
    );
    expect(res.organization.id).toBe(orgId);
    expect(res.role).toBe("member");

    const [membership] = await asDrizzle()
      .select()
      .from(schema.organizationUsers)
      .where(eq(schema.organizationUsers.userId, invitee.id));
    expect(membership.role).toBe("member");

    // Re-accepting the (now consumed) token fails.
    await expect(
      SeatService.acceptByToken(
        invitee.auth0Id,
        { authorization: "Bearer x", issuer: undefined },
        token,
        AUDIT
      )
    ).rejects.toMatchObject({ code: ApiCode.INVITATION_NOT_FOUND });

    // Exactly one: the refused repeat must not audit, so let a wrong second
    // row land before counting.
    await new Promise((r) => setTimeout(r, 60));
    expect(
      await eventually(() => auditRows("member.invite.accept"), atLeast(1))
    ).toHaveLength(1);
  });

  // #950: a brand-new invitee on an OIDC install is created from the profile
  // at their token's own issuer, not Auth0's.
  it("acceptByToken fetches a new invitee's profile from the token's issuer", async () => {
    await setSeatCap(null);
    const inv = await SeatService.invite(
      owner,
      { email: "oidc-joiner@x.com", role: "member", sendEmail: false },
      AUDIT
    );
    const token = inv.inviteUrl!.split("token=")[1];
    const sub = `kc|${generateId()}`;
    const iss = "http://auth.portalai.localhost/realms/portalai";
    const spy = jest
      .spyOn(Auth0Service, "getAuth0UserProfile")
      .mockResolvedValue({ sub, email: "oidc-joiner@x.com", name: "Joiner" });
    try {
      const res = await SeatService.acceptByToken(
        sub,
        { authorization: "Bearer kc-token", issuer: iss },
        token,
        AUDIT
      );
      expect(res.role).toBe("member");
      expect(spy).toHaveBeenCalledWith("kc-token", iss);
    } finally {
      spy.mockRestore();
    }
  });

  it("acceptByToken: 404 on unknown token, 410 on expired", async () => {
    await setSeatCap(null);
    const invitee = createUser(`auth0|${generateId()}`, { email: "e@x.com" });
    await asDrizzle()
      .insert(schema.users)
      .values(invitee as never);

    await expect(
      SeatService.acceptByToken(
        invitee.auth0Id,
        { authorization: "Bearer x", issuer: undefined },
        "bogus-token",
        AUDIT
      )
    ).rejects.toMatchObject({ code: ApiCode.INVITATION_NOT_FOUND });

    const inv = await SeatService.invite(
      owner,
      { email: "e@x.com", role: "member", sendEmail: false },
      AUDIT
    );
    const token = inv.inviteUrl!.split("token=")[1];
    await asDrizzle()
      .update(schema.invitations)
      .set({ expiresAt: Date.now() - 1 })
      .where(eq(schema.invitations.id, inv.id));
    await expect(
      SeatService.acceptByToken(
        invitee.auth0Id,
        { authorization: "Bearer x", issuer: undefined },
        token,
        AUDIT
      )
    ).rejects.toMatchObject({ code: ApiCode.INVITATION_EXPIRED });
  });

  // ── remove ──────────────────────────────────────────────────────────

  /** Add a second membership (a plain member) and return its user id. */
  async function addMember(role: "admin" | "member" = "member") {
    const u = createUser(`auth0|${generateId()}`);
    await asDrizzle()
      .insert(schema.users)
      .values(u as never);
    await asDrizzle()
      .insert(schema.organizationUsers)
      .values(createOrganizationUser(orgId, u.id, { role }) as never);
    return u.id;
  }

  it("removeMember soft-deletes the membership and audits", async () => {
    const memberId = await addMember("member");
    await SeatService.removeMember(owner, memberId, AUDIT);

    const live =
      await DbService.repository.organizationUsers.findByOrganizationAndUser(
        orgId,
        memberId
      );
    expect(live).toBeUndefined(); // soft-deleted → excluded from live reads
    expect(
      await eventually(() => auditRows("member.remove"), atLeast(1))
    ).toHaveLength(1);
  });

  it("removeMember revokes the member's object grants (#621)", async () => {
    const memberId = await addMember("member");
    await DbService.repository.permissionGrants.create({
      id: `pg-${Date.now()}`,
      created: Date.now(),
      createdBy: "system",
      updated: null,
      updatedBy: null,
      deleted: null,
      deletedBy: null,
      organizationId: orgId,
      principalType: "user",
      principalId: memberId,
      effect: "allow",
      verb: "read",
      resourceType: "station",
      resourceId: "st-shared",
      condition: null,
    } as never);

    await SeatService.removeMember(owner, memberId, AUDIT);

    expect(
      await DbService.repository.permissionGrants.findByPrincipals(
        [{ principalType: "user", principalId: memberId }],
        orgId
      )
    ).toHaveLength(0);
  });

  // #640: a policy attached to the member directly must not outlive their
  // membership — `loadSet` reads user-principal attachments without checking
  // membership, so a removed member (and any pin they define) would keep it.
  it("removeMember tombstones the member's direct policy attachments in this org only (#640)", async () => {
    const memberId = await addMember("member");
    const otherOrg = createOrganization(ownerId);
    await asDrizzle()
      .insert(schema.organizations)
      .values(otherOrg as never);
    const policy = async (organizationId: string) => {
      const id = generateId();
      await asDrizzle()
        .insert(schema.permissionPolicies)
        .values({
          id,
          created: Date.now(),
          createdBy: "SYSTEM_TEST",
          organizationId,
          name: `direct-${id}`,
          kind: "custom",
        } as never);
      await asDrizzle()
        .insert(schema.policyAttachments)
        .values({
          id: generateId(),
          created: Date.now(),
          createdBy: "SYSTEM_TEST",
          organizationId,
          policyId: id,
          principalType: "user",
          principalId: memberId,
        } as never);
    };
    await policy(orgId);
    await policy(otherOrg.id);

    await SeatService.removeMember(owner, memberId, AUDIT);

    const live = await DbService.repository.policyAttachments.findByPrincipals([
      { principalType: "user", principalId: memberId },
    ]);
    expect(live.map((a) => a.organizationId)).toEqual([otherOrg.id]);
  });

  it("refuses to remove the last owner (LAST_OWNER_REMOVAL)", async () => {
    await expect(
      SeatService.removeMember(owner, ownerId, AUDIT)
    ).rejects.toMatchObject({ code: ApiCode.LAST_OWNER_REMOVAL });
  });

  it("allows removing an owner when another owner remains (last-owner counts user_role, case 8)", async () => {
    const secondOwner = await addMember("member");
    // Promote to a second owner via the set-the-set engine (writes user_role,
    // the source of truth the last-owner guard now counts).
    await SeatService.setMemberRoles(owner, secondOwner, ["owner"], AUDIT);
    await expect(
      SeatService.removeMember(owner, ownerId, AUDIT)
    ).resolves.toBeUndefined();
    // The removed owner's role assignments are tombstoned too.
    expect(
      await DbService.repository.userRole.findByUserOrg(ownerId, orgId)
    ).toHaveLength(0);
  });

  it("404s removing a non-member; a member caller is denied", async () => {
    await expect(
      SeatService.removeMember(owner, "no-such-user", AUDIT)
    ).rejects.toMatchObject({ code: ApiCode.ORGANIZATION_MEMBER_NOT_FOUND });

    const member: PermissionContext = {
      userId: "u-m",
      organizationId: orgId,
      roles: ["member"],
    };
    await expect(
      SeatService.removeMember(member, ownerId, AUDIT)
    ).rejects.toBeInstanceOf(ApiError);
  });

  it("setMemberRoles rejects an empty desired set (MEMBER_MIN_ONE_ROLE, case 7)", async () => {
    const target = await addMember("member");
    await expect(
      SeatService.setMemberRoles(owner, target, [], AUDIT)
    ).rejects.toMatchObject({ code: ApiCode.MEMBER_MIN_ONE_ROLE });
  });

  it("setMemberRoles dedupes a repeated role — a role is never assigned twice", async () => {
    const target = await addMember("member");
    const result = await SeatService.setMemberRoles(
      owner,
      target,
      ["admin", "admin"],
      AUDIT
    );
    expect(result.roles).toEqual(["admin"]);
    const live = await DbService.repository.userRole.findByUserOrg(
      target,
      orgId
    );
    // Exactly one live row for admin (the unique index also enforces this).
    expect(live).toHaveLength(1);
  });
});
