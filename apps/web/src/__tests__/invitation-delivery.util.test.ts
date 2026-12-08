import type { InvitationResponse } from "@portalai/core/contracts";

import {
  invitationOutcomeMessage,
  invitationOutcomeSeverity,
  wasEmailed,
} from "../utils/invitation-delivery.util";

const inv = (
  emailDelivery?: InvitationResponse["emailDelivery"]
): InvitationResponse => ({
  id: "inv-1",
  organizationId: "org-1",
  email: "sam@example.com",
  role: "member",
  status: "pending",
  expiresAt: 0,
  invitedByUserId: "u-1",
  acceptedByUserId: null,
  acceptedAt: null,
  created: 0,
  createdBy: "u-1",
  updated: null,
  updatedBy: null,
  deleted: null,
  deletedBy: null,
  emailStatus: null,
  emailDelivery,
});

describe("invitation delivery copy (#1184)", () => {
  it("says it was emailed, and succeeds", () => {
    const sent = inv({ status: "sent" });
    expect(invitationOutcomeMessage(sent)).toBe(
      "Invitation emailed to sam@example.com."
    );
    expect(invitationOutcomeSeverity(sent)).toBe("success");
    expect(wasEmailed(sent)).toBe(true);
  });

  it("warns, pointing at the link, when the send failed or hit the limit", () => {
    const failed = inv({ status: "failed" });
    expect(invitationOutcomeMessage(failed)).toBe(
      "We couldn't email sam@example.com. Copy the link below and send it yourself."
    );
    expect(invitationOutcomeSeverity(failed)).toBe("warning");
    expect(wasEmailed(failed)).toBe(false);

    const limited = inv({ status: "rate_limited", retryAfterSeconds: 60 });
    expect(invitationOutcomeMessage(limited)).toMatch(
      /reached today's invitation email limit/
    );
    expect(invitationOutcomeSeverity(limited)).toBe("warning");
  });

  it("keeps today's copy when no email was asked for", () => {
    expect(invitationOutcomeMessage(inv({ status: "not_requested" }))).toBe(
      "Invitation created"
    );
    expect(invitationOutcomeMessage(inv(), true)).toBe(
      "New invite link generated"
    );
    expect(invitationOutcomeSeverity(inv())).toBe("success");
  });
});
