import {
  InviteCreateRequestSchema,
  AcceptInvitationRequestSchema,
  InvitationResponseSchema,
  SeatUsageSchema,
  MemberListResponseSchema,
  InviteResendRequestSchema,
  InvitationListResponseSchema,
  EmailDeliverySchema,
} from "../../contracts/invitation.contract.js";

describe("InviteCreateRequestSchema", () => {
  it("accepts a member/admin invite with a valid email", () => {
    expect(
      InviteCreateRequestSchema.safeParse({
        email: "a@b.com",
        role: "member",
        sendEmail: true,
      }).success
    ).toBe(true);
    expect(
      InviteCreateRequestSchema.safeParse({
        email: "a@b.com",
        role: "admin",
        sendEmail: true,
      }).success
    ).toBe(true);
  });

  it("rejects inviting as owner", () => {
    expect(
      InviteCreateRequestSchema.safeParse({
        email: "a@b.com",
        role: "owner",
        sendEmail: true,
      }).success
    ).toBe(false);
  });

  it("rejects a malformed email", () => {
    expect(
      InviteCreateRequestSchema.safeParse({
        email: "nope",
        role: "member",
        sendEmail: true,
      }).success
    ).toBe(false);
  });

  // #1101: RFC 5321 caps an address at 254 characters (#801's rule).
  it("accepts a 254-character email", () => {
    // Every domain label within RFC 1035's 63, so only the total is at issue.
    const email =
      "a".repeat(64) +
      "@" +
      ["b".repeat(63), "c".repeat(63), "d".repeat(57)].join(".") +
      ".com";
    expect(email).toHaveLength(254);
    expect(
      InviteCreateRequestSchema.safeParse({
        email,
        role: "member",
        sendEmail: true,
      }).success
    ).toBe(true);
  });

  it("rejects an email over 254 characters, reporting its length first", () => {
    const r = InviteCreateRequestSchema.safeParse({
      email: "a".repeat(288) + "@example.com",
      role: "member",
      sendEmail: true,
    });
    expect(r.success).toBe(false);
    expect(r.error?.issues[0]).toMatchObject({
      path: ["email"],
      message: "Email must be 254 characters or fewer",
    });
  });

  it("trims surrounding whitespace", () => {
    const r = InviteCreateRequestSchema.safeParse({
      email: "  a@b.com ",
      role: "member",
      sendEmail: true,
    });
    expect(r.success && r.data.email).toBe("a@b.com");
  });
});

describe("AcceptInvitationRequestSchema", () => {
  it("requires a non-empty token", () => {
    expect(
      AcceptInvitationRequestSchema.safeParse({ token: "t" }).success
    ).toBe(true);
    expect(AcceptInvitationRequestSchema.safeParse({ token: "" }).success).toBe(
      false
    );
    expect(AcceptInvitationRequestSchema.safeParse({}).success).toBe(false);
  });
});

describe("InvitationResponseSchema", () => {
  it("never carries tokenHash", () => {
    expect(InvitationResponseSchema.shape).not.toHaveProperty("tokenHash");
  });

  it("allows a transient inviteUrl", () => {
    const row = {
      id: "inv-1",
      created: 1,
      createdBy: "u",
      updated: null,
      updatedBy: null,
      deleted: null,
      deletedBy: null,
      organizationId: "org-1",
      email: "a@b.com",
      role: "member" as const,
      status: "pending" as const,
      expiresAt: 10,
      invitedByUserId: "u",
      acceptedByUserId: null,
      acceptedAt: null,
      inviteUrl: "https://app/accept?token=abc",
      emailStatus: null,
    };
    expect(InvitationResponseSchema.safeParse(row).success).toBe(true);
  });
});

describe("SeatUsageSchema (#585)", () => {
  it("accepts used + a numeric or null cap", () => {
    expect(SeatUsageSchema.safeParse({ used: 2, max: 5 }).success).toBe(true);
    expect(SeatUsageSchema.safeParse({ used: 0, max: null }).success).toBe(
      true
    );
  });

  it("rejects a negative used count", () => {
    expect(SeatUsageSchema.safeParse({ used: -1, max: null }).success).toBe(
      false
    );
  });
});

describe("MemberListResponseSchema (#585)", () => {
  const member = {
    userId: "u-1",
    email: "a@b.com",
    name: "A",
    roles: ["member" as const],
    role: "member" as const,
    joinedAt: 1,
  };

  it("requires seatUsage alongside members", () => {
    expect(
      MemberListResponseSchema.safeParse({ members: [member] }).success
    ).toBe(false);
    expect(
      MemberListResponseSchema.safeParse({
        members: [member],
        seatUsage: { used: 1, max: 3 },
      }).success
    ).toBe(true);
  });

  it("requires roles[] on each member, and accepts multiple (#620)", () => {
    const { roles: _omit, ...withoutRoles } = member;
    expect(
      MemberListResponseSchema.safeParse({
        members: [withoutRoles],
        seatUsage: { used: 1, max: 3 },
      }).success
    ).toBe(false);
    expect(
      MemberListResponseSchema.safeParse({
        members: [{ ...member, roles: ["admin", "member"], role: "admin" }],
        seatUsage: { used: 1, max: 3 },
      }).success
    ).toBe(true);
  });
});

// #1184: emailing an invitation is the caller's explicit choice.
describe("invitation email contract (#1184)", () => {
  const row = {
    id: "inv-1",
    organizationId: "org-1",
    email: "a@b.com",
    role: "member" as const,
    status: "pending" as const,
    expiresAt: 1,
    invitedByUserId: "u-1",
    acceptedByUserId: null,
    acceptedAt: null,
    created: 1,
    createdBy: "u-1",
    updated: null,
    updatedBy: null,
    deleted: null,
    deletedBy: null,
  };

  it("requires sendEmail on create, as a boolean", () => {
    expect(
      InviteCreateRequestSchema.safeParse({ email: "a@b.com", role: "member" })
        .success
    ).toBe(false);
    expect(
      InviteCreateRequestSchema.safeParse({
        email: "a@b.com",
        role: "member",
        sendEmail: "yes",
      }).success
    ).toBe(false);
    expect(
      InviteCreateRequestSchema.safeParse({
        email: "a@b.com",
        role: "member",
        sendEmail: false,
      }).success
    ).toBe(true);
  });

  it("requires sendEmail on resend and refuses unknown keys", () => {
    expect(
      InviteResendRequestSchema.safeParse({ sendEmail: true }).success
    ).toBe(true);
    expect(InviteResendRequestSchema.safeParse({}).success).toBe(false);
    expect(
      InviteResendRequestSchema.safeParse({ sendEmail: true, message: "hi" })
        .success
    ).toBe(false);
  });

  it("refuses an unknown key on create, such as a message from the inviter", () => {
    expect(
      InviteCreateRequestSchema.safeParse({
        email: "a@b.com",
        role: "member",
        sendEmail: true,
        message: "Join us!",
      }).success
    ).toBe(false);
  });

  it("accepts each delivery status, and retryAfterSeconds only as a positive integer", () => {
    for (const status of ["sent", "failed", "rate_limited", "not_requested"]) {
      expect(EmailDeliverySchema.safeParse({ status }).success).toBe(true);
    }
    expect(EmailDeliverySchema.safeParse({ status: "bounced" }).success).toBe(
      false
    );
    expect(
      EmailDeliverySchema.safeParse({
        status: "rate_limited",
        retryAfterSeconds: 3600,
      }).success
    ).toBe(true);
    expect(
      EmailDeliverySchema.safeParse({
        status: "rate_limited",
        retryAfterSeconds: 0,
      }).success
    ).toBe(false);
  });

  it("carries the latest send's status on a response, null when never emailed", () => {
    expect(
      InvitationResponseSchema.safeParse({ ...row, emailStatus: null }).success
    ).toBe(true);
    expect(
      InvitationResponseSchema.safeParse({ ...row, emailStatus: "bounced" })
        .success
    ).toBe(true);
    expect(InvitationResponseSchema.safeParse(row).success).toBe(false);
  });

  it("says on the list whether this server can email", () => {
    expect(
      InvitationListResponseSchema.safeParse({
        invitations: [{ ...row, emailStatus: "sent" }],
        emailEnabled: true,
      }).success
    ).toBe(true);
    expect(
      InvitationListResponseSchema.safeParse({ invitations: [] }).success
    ).toBe(false);
  });
});
