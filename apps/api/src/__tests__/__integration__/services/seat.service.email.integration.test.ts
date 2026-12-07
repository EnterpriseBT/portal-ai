/**
 * SeatService invitation email (#1184), against the real DB with a fake mail
 * transport: the explicit `sendEmail` choice, the refusal when email is off,
 * the send record, the failure fallback, the per-org limit (including under
 * concurrent invites, which the seat lock serialises), and resend's rotation.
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
import { and, eq } from "drizzle-orm";
import postgres from "postgres";

import * as schema from "../../../db/schema/index.js";
import type { DbClient } from "../../../db/repositories/base.repository.js";
import { SeatService } from "../../../services/seat.service.js";
import { MailerService } from "../../../services/mailer.service.js";
import type {
  MailTransport,
  OutboundEmail,
} from "../../../services/mailer.service.js";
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

const AUDIT = { sourceIp: "203.0.113.4", userAgent: "jest" };
const HOUR = 60 * 60 * 1000;

type FakeTransport = MailTransport & { sent: OutboundEmail[] };

function fakeTransport(
  impl?: (msg: OutboundEmail) => Promise<{ messageId: string | null }>
): FakeTransport {
  const sent: OutboundEmail[] = [];
  let n = 0;
  return {
    provider: "ses",
    sent,
    send: jest.fn(async (msg: OutboundEmail) => {
      sent.push(msg);
      if (impl) return impl(msg);
      n += 1;
      return { messageId: `msg-${generateId()}-${n}` };
    }),
  } as FakeTransport;
}

describe("SeatService invitation email (#1184)", () => {
  let connection!: ReturnType<typeof postgres>;
  let db!: DbClient;
  let orgId: string;
  let owner: PermissionContext;
  let transport: FakeTransport;
  const originalLimit = environment.INVITATION_EMAIL_DAILY_LIMIT;

  const asDrizzle = () => db as ReturnType<typeof drizzle>;

  const sendRows = () =>
    asDrizzle()
      .select()
      .from(schema.invitationEmails)
      .where(eq(schema.invitationEmails.organizationId, orgId));

  beforeEach(async () => {
    if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL not set");
    connection = postgres(process.env.DATABASE_URL, { max: 8 });
    db = drizzle(connection, { schema });
    await teardownOrg(asDrizzle());

    const u = createUser(`auth0|${generateId()}`, { name: "Alex Kim" });
    await asDrizzle()
      .insert(schema.users)
      .values(u as never);
    const org = createOrganization(u.id);
    await asDrizzle()
      .insert(schema.organizations)
      .values({ ...org, name: "Acme Logistics" } as never);
    orgId = org.id;
    await seedRbacForOrg(asDrizzle(), orgId);
    await asDrizzle()
      .insert(schema.organizationUsers)
      .values(createOrganizationUser(orgId, u.id, { role: "owner" }) as never);
    owner = { userId: u.id, organizationId: orgId, roles: ["owner"] };

    transport = fakeTransport();
    MailerService.setTransportForTests(transport);
  });

  afterEach(async () => {
    MailerService.setTransportForTests(undefined);
    environment.INVITATION_EMAIL_DAILY_LIMIT = originalLimit;
    await new Promise((r) => setTimeout(r, 150));
    await teardownOrg(asDrizzle());
    await connection.end();
  });

  it("sends nothing and records nothing when sendEmail is false", async () => {
    const res = await SeatService.invite(
      owner,
      { email: "sam@example.com", role: "member", sendEmail: false },
      AUDIT
    );

    expect(res.emailDelivery).toEqual({ status: "not_requested" });
    expect(res.emailStatus).toBeNull();
    expect(res.inviteUrl).toMatch(/token=[0-9a-f]{64}$/);
    expect(transport.sent).toHaveLength(0);
    expect(await sendRows()).toHaveLength(0);
  });

  it("refuses sendEmail on a server with email off, before writing anything", async () => {
    MailerService.setTransportForTests(null);

    const err = await SeatService.invite(
      owner,
      { email: "sam@example.com", role: "member", sendEmail: true },
      AUDIT
    ).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).status).toBe(409);
    expect((err as ApiError).code).toBe(ApiCode.EMAIL_NOT_CONFIGURED);
    const invitations = await asDrizzle()
      .select()
      .from(schema.invitations)
      .where(eq(schema.invitations.organizationId, orgId));
    expect(invitations).toHaveLength(0);
  });

  it("emails the invitee their link, naming the org and the inviter, and records the send", async () => {
    const res = await SeatService.invite(
      owner,
      { email: "Sam@Example.com", role: "admin", sendEmail: true },
      AUDIT
    );

    expect(res.emailDelivery).toEqual({ status: "sent" });
    expect(res.emailStatus).toBe("sent");
    expect(transport.sent).toHaveLength(1);
    const msg = transport.sent[0];
    expect(msg.to).toBe("sam@example.com");
    expect(msg.subject).toBe(
      "Alex Kim invited you to Acme Logistics on Portals AI"
    );
    expect(msg.text).toContain(res.inviteUrl!);
    expect(msg.text).toContain("as an admin");

    const [row] = await sendRows();
    expect(row).toMatchObject({
      invitationId: res.id,
      provider: "ses",
      status: "sent",
      errorCode: null,
    });
    expect(row.providerMessageId).toMatch(/^msg-/);

    await new Promise((r) => setTimeout(r, 150));
    const [audit] = await asDrizzle()
      .select()
      .from(schema.auditLog)
      .where(
        and(
          eq(schema.auditLog.organizationId, orgId),
          eq(schema.auditLog.action, "member.invite" as never)
        )
      );
    expect(audit.metadata).toEqual({ role: "admin", emailed: true });
    expect(JSON.stringify(audit)).not.toContain("token=");
  });

  it("still creates the invitation and returns its link when the send fails", async () => {
    MailerService.setTransportForTests(
      fakeTransport(async () => {
        const e = new Error("554 rejected");
        e.name = "MessageRejected";
        throw e;
      })
    );

    const res = await SeatService.invite(
      owner,
      { email: "sam@example.com", role: "member", sendEmail: true },
      AUDIT
    );

    expect(res.emailDelivery).toEqual({ status: "failed" });
    expect(res.emailStatus).toBe("failed");
    expect(res.inviteUrl).toMatch(/token=/);
    expect(res.status).toBe("pending");
    const [row] = await sendRows();
    expect(row).toMatchObject({ status: "failed", errorCode: "rejected" });
  });

  it("past the org's daily limit, creates the invitation but sends nothing and says when it can send again", async () => {
    environment.INVITATION_EMAIL_DAILY_LIMIT = "2";
    await SeatService.invite(
      owner,
      { email: "a@example.com", role: "member", sendEmail: true },
      AUDIT
    );
    await SeatService.invite(
      owner,
      { email: "b@example.com", role: "member", sendEmail: true },
      AUDIT
    );

    const res = await SeatService.invite(
      owner,
      { email: "c@example.com", role: "member", sendEmail: true },
      AUDIT
    );

    expect(res.emailDelivery?.status).toBe("rate_limited");
    expect(res.emailDelivery?.retryAfterSeconds).toBeGreaterThan(23 * 3600);
    expect(res.emailDelivery?.retryAfterSeconds).toBeLessThanOrEqual(24 * 3600);
    expect(res.inviteUrl).toMatch(/token=/);
    expect(res.emailStatus).toBeNull();
    expect(transport.sent).toHaveLength(2);
    expect(await sendRows()).toHaveLength(2);
  });

  it("counts sends from the last 24 hours only", async () => {
    environment.INVITATION_EMAIL_DAILY_LIMIT = "1";
    const old = await SeatService.invite(
      owner,
      { email: "a@example.com", role: "member", sendEmail: true },
      AUDIT
    );
    // Age the one send past the window.
    await asDrizzle()
      .update(schema.invitationEmails)
      .set({ created: Date.now() - 25 * HOUR })
      .where(eq(schema.invitationEmails.invitationId, old.id));

    const res = await SeatService.invite(
      owner,
      { email: "b@example.com", role: "member", sendEmail: true },
      AUDIT
    );
    expect(res.emailDelivery?.status).toBe("sent");
  });

  it("holds the limit under concurrent invites", async () => {
    environment.INVITATION_EMAIL_DAILY_LIMIT = "3";
    const results = await Promise.all(
      [1, 2, 3, 4, 5].map((i) =>
        SeatService.invite(
          owner,
          { email: `racer${i}@example.com`, role: "member", sendEmail: true },
          AUDIT
        )
      )
    );

    const statuses = results.map((r) => r.emailDelivery?.status).sort();
    expect(statuses).toEqual([
      "rate_limited",
      "rate_limited",
      "sent",
      "sent",
      "sent",
    ]);
    expect(transport.sent).toHaveLength(3);
    expect(await sendRows()).toHaveLength(3);
  });

  it("resend emails the new link, and the list only reports sends of the current link", async () => {
    const inv = await SeatService.invite(
      owner,
      { email: "sam@example.com", role: "member", sendEmail: true },
      AUDIT
    );
    expect((await SeatService.listInvitations(owner))[0].emailStatus).toBe(
      "sent"
    );

    const resent = await SeatService.resend(
      owner,
      inv.id,
      { sendEmail: true },
      AUDIT
    );
    expect(resent.emailDelivery).toEqual({ status: "sent" });
    expect(resent.inviteUrl).not.toBe(inv.inviteUrl);
    expect(transport.sent[1].text).toContain(resent.inviteUrl!);
    expect(transport.sent[1].text).not.toContain(inv.inviteUrl!);

    // A resend without email rotates the link: the earlier send no longer
    // describes the link that works.
    await new Promise((r) => setTimeout(r, 5));
    await SeatService.resend(owner, inv.id, { sendEmail: false }, AUDIT);
    const [listed] = await SeatService.listInvitations(owner);
    expect(listed.emailStatus).toBeNull();
    expect(listed).not.toHaveProperty("inviteUrl");
    expect(SeatService.emailEnabled()).toBe(true);
  });

  it("a resend that loses a race to a revoke issues and emails nothing", async () => {
    const inv = await SeatService.invite(
      owner,
      { email: "sam@example.com", role: "member", sendEmail: false },
      AUDIT
    );
    // The revoke lands after the resend has read the invitation as pending.
    const seat = SeatService as unknown as {
      requirePending: (...args: unknown[]) => Promise<unknown>;
    };
    const original = seat.requirePending.bind(SeatService);
    const spy = jest
      .spyOn(seat, "requirePending")
      .mockImplementationOnce(async (...args: unknown[]) => {
        const read = await original(...args);
        await SeatService.revoke(owner, inv.id, AUDIT);
        return read;
      });

    try {
      await expect(
        SeatService.resend(owner, inv.id, { sendEmail: true }, AUDIT)
      ).rejects.toMatchObject({ code: ApiCode.INVITATION_NOT_FOUND });
    } finally {
      spy.mockRestore();
    }

    expect(transport.sent).toHaveLength(0);
    expect(await sendRows()).toHaveLength(0);
  });
});
