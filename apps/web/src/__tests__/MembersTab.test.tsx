import { jest } from "@jest/globals";
import {
  expectNoAxeViolations,
  render,
  screen,
  fireEvent,
  within,
} from "./test-utils";
import { MembersTabUI } from "../components/MembersTab.component";
import type { Member, SeatUsage } from "@portalai/core/contracts";
import type { DisplayZone } from "@portalai/core/utils";

// #1407: a fixed viewer zone, so times render the same on any runner.
const NY: DisplayZone = { timeZone: "America/New_York", fallback: false };

const owner: Member = {
  userId: "u-owner",
  email: "owner@x.com",
  name: "Owner",
  roles: ["owner"],
  roleSlugs: ["owner"],
  groupIds: [],
  joinedAt: 1_784_000_000_000,
};

const base = {
  members: [owner],
  invitations: [],
  canManageRoles: true,
  callerUserId: "u-owner",
  assignableRoles: [
    { slug: "owner", name: "owner", kind: "system" as const },
    { slug: "admin", name: "admin", kind: "system" as const },
    { slug: "member", name: "member", kind: "system" as const },
  ],
  onSetRoles: jest.fn(),
  onRemoveClick: jest.fn(),
  onInviteClick: jest.fn(),
  onResend: jest.fn(),
  onRevoke: jest.fn(),
  inviteGate: { kind: "allow" } as const,
  canRemove: true,
  lastInvite: null,
  onCopyLink: jest.fn(),
  onDismissLink: jest.fn(),
};

describe("MembersTabUI seat-usage indicator", () => {
  it("shows 'N / M seats used' when a cap is set", () => {
    const seatUsage: SeatUsage = { used: 2, max: 5 };
    render(<MembersTabUI zone={NY} {...base} seatUsage={seatUsage} />);
    expect(screen.getByText("2 / 5 seats used")).toBeInTheDocument();
  });

  it("shows a plain member count when the cap is unlimited (max null)", () => {
    const seatUsage: SeatUsage = { used: 1, max: null };
    render(<MembersTabUI zone={NY} {...base} seatUsage={seatUsage} />);
    expect(screen.getByText("1 member")).toBeInTheDocument();
  });

  it("renders the member list", () => {
    render(
      <MembersTabUI zone={NY} {...base} seatUsage={{ used: 1, max: null }} />
    );
    expect(screen.getByText("owner@x.com")).toBeInTheDocument();
  });

  it("surfaces a load error inline", () => {
    render(
      <MembersTabUI
        zone={NY}
        {...base}
        seatUsage={{ used: 0, max: null }}
        error={new Error("boom")}
      />
    );
    // StatusMessage renders the error; the list is not shown.
    expect(screen.queryByText("owner@x.com")).not.toBeInTheDocument();
  });
});

describe("MembersTabUI invite + pending (#585)", () => {
  it("invokes onInviteClick from the Invite button", () => {
    const onInviteClick = jest.fn();
    render(
      <MembersTabUI
        zone={NY}
        {...base}
        seatUsage={{ used: 1, max: 5 }}
        onInviteClick={onInviteClick}
      />
    );
    screen.getByRole("button", { name: "Invite member" }).click();
    expect(onInviteClick).toHaveBeenCalled();
  });

  it("#691: at the seat cap, Invite is an upsell with the seat-limit reason", async () => {
    const onUpgrade = jest.fn();
    const onInviteClick = jest.fn();
    const reason =
      "Seat limit reached (5 / 5). Remove a member or upgrade to invite more.";
    render(
      <MembersTabUI
        zone={NY}
        {...base}
        onInviteClick={onInviteClick}
        seatUsage={{ used: 5, max: 5 }}
        inviteGate={{ kind: "upsell", reason, onUpgrade }}
      />
    );
    const invite = screen.getByRole("button", { name: /Invite member/ });
    expect(invite).toBeEnabled();
    fireEvent.click(invite);
    expect(onUpgrade).toHaveBeenCalledTimes(1);
    expect(onInviteClick).not.toHaveBeenCalled();
    fireEvent.mouseOver(invite);
    expect(await screen.findByText(reason)).toBeInTheDocument();
  });

  it("shows the one-time invite link with a Copy control", () => {
    const onCopyLink = jest.fn();
    render(
      <MembersTabUI
        zone={NY}
        {...base}
        seatUsage={{ used: 2, max: 5 }}
        lastInvite={{
          url: "https://app.local/accept?token=abc",
          email: "sam@x.com",
          delivery: "not_requested",
        }}
        onCopyLink={onCopyLink}
      />
    );
    expect(screen.getByLabelText("Invite link")).toHaveValue(
      "https://app.local/accept?token=abc"
    );
    screen.getByRole("button", { name: "Copy" }).click();
    expect(onCopyLink).toHaveBeenCalledWith(
      "https://app.local/accept?token=abc"
    );
  });

  it("renders pending invitations", () => {
    render(
      <MembersTabUI
        zone={NY}
        {...base}
        seatUsage={{ used: 2, max: 5 }}
        invitations={[
          {
            id: "inv-1",
            organizationId: "org-1",
            email: "pending@example.com",
            role: "member",
            status: "pending",
            expiresAt: 1_784_100_000_000,
            invitedByUserId: "u-owner",
            acceptedByUserId: null,
            acceptedAt: null,
            created: 1_784_000_000_000,
            createdBy: "u-owner",
            updated: null,
            updatedBy: null,
            deleted: null,
            deletedBy: null,
            emailStatus: null,
          },
        ]}
      />
    );
    expect(screen.getByText("Pending invitations")).toBeInTheDocument();
    expect(screen.getByText("pending@example.com")).toBeInTheDocument();
  });
});

describe("MembersTabUI invitation email (#1184)", () => {
  const last = (
    delivery: "sent" | "failed" | "rate_limited" | "not_requested"
  ) => ({
    url: "https://app.local/accept?token=abc",
    email: "sam@x.com",
    delivery,
  });

  it("after an emailed invite, says so and keeps the link behind Copy link instead", () => {
    render(
      <MembersTabUI
        zone={NY}
        {...base}
        seatUsage={{ used: 2, max: 5 }}
        lastInvite={last("sent")}
      />
    );
    expect(
      screen.getByText("Invitation emailed to sam@x.com.")
    ).toBeInTheDocument();
    expect(screen.queryByLabelText("Invite link")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Copy link instead" }));
    expect(screen.getByLabelText("Invite link")).toHaveValue(
      "https://app.local/accept?token=abc"
    );
  });

  it.each(["failed", "rate_limited"] as const)(
    "when the email %s, shows the link at once as a warning",
    (delivery) => {
      render(
        <MembersTabUI
          zone={NY}
          {...base}
          seatUsage={{ used: 2, max: 5 }}
          lastInvite={last(delivery)}
        />
      );
      expect(screen.getByLabelText("Invite link")).toHaveValue(
        "https://app.local/accept?token=abc"
      );
      expect(
        screen.getByLabelText("Invite link").closest(".MuiAlert-root")
      ).toHaveClass("MuiAlert-colorWarning");
    }
  );

  it("shows the Delivery column only when email is on", () => {
    const { rerender } = render(
      <MembersTabUI zone={NY} {...base} seatUsage={{ used: 2, max: 5 }} />
    );
    expect(
      screen.queryByRole("columnheader", { name: "Delivery" })
    ).not.toBeInTheDocument();
    rerender(
      <MembersTabUI
        zone={NY}
        {...base}
        seatUsage={{ used: 2, max: 5 }}
        emailEnabled
      />
    );
    expect(
      screen.getByRole("columnheader", { name: "Delivery" })
    ).toBeInTheDocument();
  });
});

describe("MembersTabUI accessibility", () => {
  it("has no axe violations with members, an invite link and a pending invitation", async () => {
    const member: Member = {
      ...owner,
      userId: "u-member",
      email: "member@x.com",
      name: "Member",
      roles: ["member"],
      roleSlugs: ["member"],
    };
    const { container } = render(
      <MembersTabUI
        zone={NY}
        {...base}
        members={[owner, member]}
        seatUsage={{ used: 3, max: 5 }}
        lastInvite={{
          url: "https://app.local/accept?token=abc",
          email: "sam@x.com",
          delivery: "not_requested",
        }}
        invitations={[
          {
            id: "inv-1",
            organizationId: "org-1",
            email: "pending@example.com",
            role: "member",
            status: "pending",
            expiresAt: 1_784_100_000_000,
            invitedByUserId: "u-owner",
            acceptedByUserId: null,
            acceptedAt: null,
            created: 1_784_000_000_000,
            createdBy: "u-owner",
            updated: null,
            updatedBy: null,
            deleted: null,
            deletedBy: null,
            emailStatus: null,
          },
        ]}
      />
    );
    await expectNoAxeViolations(container);
  });
});

describe("MembersTabUI bulk actions (#1304)", () => {
  const alice: Member = {
    userId: "u-alice",
    email: "alice@x.com",
    name: "Alice",
    roles: ["member"],
    roleSlugs: ["member"],
    groupIds: [],
    joinedAt: 1_784_000_000_000,
  };
  const invitation = {
    id: "inv-1",
    email: "new@x.com",
    role: "member",
    status: "pending",
    expiresAt: 4_102_444_800_000,
    created: 1_784_000_000_000,
  } as never;
  const bulk = (over: Record<string, unknown> = {}) => ({
    ...base,
    members: [owner, alice],
    invitations: [invitation],
    seatUsage: { used: 2, max: null },
    onBulkAction: jest.fn(async () => ({ jobId: "j", expectedRows: 1 })),
    isBulkStarting: false,
    bulkServerError: null,
    onBulkDialogChange: jest.fn(),
    ...over,
  });

  it("offers no member selection without a member permission", () => {
    render(
      <MembersTabUI
        zone={NY}
        {...bulk({ canManageRoles: false, canRemove: false })}
      />
    );
    expect(
      screen.queryByRole("checkbox", { name: "Select alice@x.com" })
    ).toBeNull();
    // Invitations stay selectable: the tab itself needs member.invite.
    expect(
      screen.getByRole("checkbox", {
        name: "Select the invitation to new@x.com",
      })
    ).toBeInTheDocument();
  });

  it("removes the selected members after confirming", async () => {
    const props = bulk();
    render(<MembersTabUI zone={NY} {...props} />);
    fireEvent.click(
      screen.getByRole("checkbox", { name: "Select alice@x.com" })
    );
    fireEvent.click(screen.getByRole("button", { name: "Remove" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Remove 1 member" })
    );
    expect(props.onBulkAction).toHaveBeenCalledWith({
      actionId: "member.remove",
      ids: ["u-alice"],
      input: {},
    });
  });

  it("hides the role actions without member.role.assign", () => {
    render(<MembersTabUI zone={NY} {...bulk({ canManageRoles: false })} />);
    fireEvent.click(
      screen.getByRole("checkbox", { name: "Select alice@x.com" })
    );
    expect(screen.queryByRole("button", { name: "Add role" })).toBeNull();
    expect(screen.getByRole("button", { name: "Remove" })).toBeInTheDocument();
  });

  it("resends the selected invitations, emailing the links when email is on", async () => {
    const props = bulk({ emailEnabled: true });
    render(<MembersTabUI zone={NY} {...props} />);
    fireEvent.click(
      screen.getByRole("checkbox", {
        name: "Select the invitation to new@x.com",
      })
    );
    fireEvent.click(screen.getByRole("button", { name: "Resend" }));
    const dialog = await screen.findByRole("dialog");
    expect(
      within(dialog).getByRole("checkbox", { name: "Email the new links" })
    ).toBeChecked();
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Resend 1 invitation" })
    );
    expect(props.onBulkAction).toHaveBeenCalledWith({
      actionId: "invitation.resend",
      ids: ["inv-1"],
      input: { sendEmail: true },
    });
  });

  it("revokes the selected invitations", async () => {
    const props = bulk();
    render(<MembersTabUI zone={NY} {...props} />);
    fireEvent.click(
      screen.getByRole("checkbox", {
        name: "Select the invitation to new@x.com",
      })
    );
    fireEvent.click(screen.getByRole("button", { name: "Revoke" }));
    fireEvent.click(
      within(await screen.findByRole("dialog")).getByRole("button", {
        name: "Revoke 1 invitation",
      })
    );
    expect(props.onBulkAction).toHaveBeenCalledWith({
      actionId: "invitation.revoke",
      ids: ["inv-1"],
      input: {},
    });
  });

  it("has no axe violations with rows selected", async () => {
    const { container } = render(<MembersTabUI zone={NY} {...bulk()} />);
    fireEvent.click(
      screen.getByRole("checkbox", { name: "Select alice@x.com" })
    );
    await expectNoAxeViolations(container);
  });
});
