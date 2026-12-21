import { jest } from "@jest/globals";
import { expectNoAxeViolations, render, screen } from "./test-utils";
import { PendingInvitationListUI } from "../components/PendingInvitationList.component";
import type { InvitationResponse } from "@portalai/core/contracts";
import type { DisplayZone } from "@portalai/core/utils";

// #1407: a fixed viewer zone, so times render the same on any runner.
const NY: DisplayZone = { timeZone: "America/New_York", fallback: false };

const NOW = 1_784_000_000_000;

const invite = (
  over: Partial<InvitationResponse> = {}
): InvitationResponse => ({
  id: "inv-1",
  organizationId: "org-1",
  email: "pending@example.com",
  role: "member",
  status: "pending",
  expiresAt: NOW + 86_400_000,
  invitedByUserId: "u-owner",
  acceptedByUserId: null,
  acceptedAt: null,
  created: NOW,
  createdBy: "u-owner",
  updated: null,
  updatedBy: null,
  deleted: null,
  deletedBy: null,
  emailStatus: null,
  ...over,
});

describe("PendingInvitationListUI", () => {
  it("renders a row per pending invitation", () => {
    render(
      <PendingInvitationListUI
        zone={NY}
        invitations={[
          invite(),
          invite({ id: "inv-2", email: "b@example.com" }),
        ]}
        onResend={jest.fn()}
        onRevoke={jest.fn()}
        now={NOW}
      />
    );
    expect(screen.getByText("pending@example.com")).toBeInTheDocument();
    expect(screen.getByText("b@example.com")).toBeInTheDocument();
  });

  it("shows an empty message when there are no invitations", () => {
    render(
      <PendingInvitationListUI
        zone={NY}
        invitations={[]}
        onResend={jest.fn()}
        onRevoke={jest.fn()}
        now={NOW}
      />
    );
    expect(screen.getByText("No pending invitations.")).toBeInTheDocument();
  });

  it("calls onResend / onRevoke with the row's invitation", () => {
    const onResend = jest.fn();
    const onRevoke = jest.fn();
    const row = invite();
    render(
      <PendingInvitationListUI
        zone={NY}
        invitations={[row]}
        onResend={onResend}
        onRevoke={onRevoke}
        now={NOW}
      />
    );
    screen.getByLabelText("Resend invitation to pending@example.com").click();
    expect(onResend).toHaveBeenCalledWith(row);
    screen.getByLabelText("Revoke invitation to pending@example.com").click();
    expect(onRevoke).toHaveBeenCalledWith(row);
  });

  it("flags an invitation past its expiry", () => {
    render(
      <PendingInvitationListUI
        zone={NY}
        invitations={[invite({ expiresAt: NOW - 1 })]}
        onResend={jest.fn()}
        onRevoke={jest.fn()}
        now={NOW}
      />
    );
    expect(screen.getByText("Expired")).toBeInTheDocument();
  });
});

describe("PendingInvitationListUI delivery (#1184)", () => {
  const renderWith = (rows: InvitationResponse[], showDelivery = true) =>
    render(
      <PendingInvitationListUI
        zone={NY}
        invitations={rows}
        onResend={jest.fn()}
        onRevoke={jest.fn()}
        now={NOW}
        showDelivery={showDelivery}
      />
    );

  it.each([
    ["sent", "Emailed"],
    ["failed", "Not delivered"],
    ["bounced", "Bounced"],
    ["complained", "Marked as spam"],
  ] as const)("shows %s as %s, in text", (emailStatus, label) => {
    renderWith([invite({ emailStatus })]);
    expect(
      screen.getByRole("columnheader", { name: "Delivery" })
    ).toBeInTheDocument();
    expect(screen.getByText(label)).toBeInTheDocument();
  });

  it("shows a dash for an invitation never emailed", () => {
    renderWith([invite({ emailStatus: null })]);
    const row = screen.getByText("pending@example.com").closest("tr")!;
    expect(row).toHaveTextContent("—");
  });

  it("has no Delivery column with email off", () => {
    renderWith([invite({ emailStatus: "sent" })], false);
    expect(
      screen.queryByRole("columnheader", { name: "Delivery" })
    ).not.toBeInTheDocument();
    expect(screen.queryByText("Emailed")).not.toBeInTheDocument();
  });

  it("has no axe violations with the Delivery column", async () => {
    const { container } = renderWith([
      invite({ emailStatus: "sent" }),
      invite({ id: "inv-2", email: "b@example.com", emailStatus: "bounced" }),
    ]);
    await expectNoAxeViolations(container);
  });
});

describe("PendingInvitationListUI accessibility", () => {
  it("has no axe violations with an active and an expired invitation", async () => {
    const { container } = render(
      <PendingInvitationListUI
        zone={NY}
        invitations={[
          invite(),
          invite({
            id: "inv-2",
            email: "late@example.com",
            expiresAt: NOW - 1000,
          }),
        ]}
        onResend={jest.fn()}
        onRevoke={jest.fn()}
        now={NOW}
      />
    );
    await expectNoAxeViolations(container);
  });
});
