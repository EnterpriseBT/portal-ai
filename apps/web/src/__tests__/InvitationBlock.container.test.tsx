import { jest } from "@jest/globals";
import userEvent from "@testing-library/user-event";
import type { InvitationBlockContent } from "@portalai/core/contracts";

// #847: the container behind the invitation block. "Get invite link" goes
// through the resend endpoint Settings uses, and the fresh link lives only in
// the dialog it opens.

type MutateOptions = {
  invalidate?: unknown[];
  toast?: { error?: string; success?: unknown };
  onSuccess?: (r: {
    inviteUrl?: string;
    expiresAt: number;
    emailDelivery?: { status: string };
  }) => void;
};
const mutate =
  jest.fn<
    (vars: { id: string; sendEmail: boolean }, options: MutateOptions) => void
  >();
// #1184: the org's pending invitations, as Settings → Members lists them.
type Listed = {
  data?: {
    invitations: Array<{ id: string; emailStatus: string | null }>;
    emailEnabled: boolean;
  };
};
let listed: Listed = {};
const list = jest.fn((_options?: { enabled?: boolean }) => listed);
jest.unstable_mockModule("../api/sdk", () => ({
  sdk: {
    invitations: {
      list,
      resend: () => ({
        mutate,
        isPending: false,
        error: null,
        reset: () => {},
      }),
    },
  },
}));
jest.unstable_mockModule("../utils/use-capabilities.util", () => ({
  useCapabilities: () => ({ can: () => true }),
}));

const { render, screen, waitFor } = await import("./test-utils");
const { InvitationBlock } =
  await import("../components/InvitationBlock.component");
const { queryKeys } = await import("../api/keys");

const content: InvitationBlockContent = {
  type: "invitation",
  invitationId: "inv-1",
  email: "alice@example.com",
  role: "member",
  status: "pending",
  expiresAt: Date.UTC(2026, 11, 1),
};
const URL = "https://app.example/invitations/accept?token=fresh";

describe("InvitationBlock (container, #847)", () => {
  const user = userEvent.setup();

  beforeEach(() => {
    mutate.mockReset();
    list.mockClear();
    listed = {};
  });

  it("resends this invitation and opens the fresh link in a dialog", async () => {
    mutate.mockImplementation((_vars, options) =>
      options.onSuccess?.({ inviteUrl: URL, expiresAt: Date.UTC(2027, 0, 15) })
    );
    render(<InvitationBlock content={content} />);
    const before = screen.getByTestId("invitation-block").textContent;

    await user.click(screen.getByRole("button", { name: "Get invite link" }));

    expect(mutate).toHaveBeenCalledWith(
      { id: "inv-1", sendEmail: false },
      expect.objectContaining({
        invalidate: [queryKeys.invitations.root],
        toast: { error: "Couldn't generate a link" },
      })
    );
    expect(await screen.findByRole("dialog")).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Invite link" })).toHaveValue(
      URL
    );
    // The resend extended the expiry; the block shows the new date.
    expect(screen.getByTestId("invitation-block").textContent).not.toBe(before);
    expect(screen.getByTestId("invitation-block")).toHaveTextContent("2027");
  });

  it("drops the link when the dialog closes", async () => {
    mutate.mockImplementation((_vars, options) =>
      options.onSuccess?.({ inviteUrl: URL, expiresAt: content.expiresAt })
    );
    render(<InvitationBlock content={content} />);
    await user.click(screen.getByRole("button", { name: "Get invite link" }));
    await user.click(await screen.findByRole("button", { name: "Done" }));

    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
    );
    expect(screen.queryByDisplayValue(URL)).not.toBeInTheDocument();
  });

  // #1184: the tool emailed the invitation, so a new link would stop the one
  // in the invitee's inbox. The button asks first, as Members' Resend does.
  const emailed: InvitationBlockContent = {
    ...content,
    emailDelivery: { status: "sent" },
  };

  it("asks before replacing an emailed link, and doesn't resend on Cancel", async () => {
    render(<InvitationBlock content={emailed} />);
    await user.click(screen.getByRole("button", { name: "Get invite link" }));

    const dialog = await screen.findByRole("dialog", {
      name: "Resend invitation",
    });
    expect(dialog).toHaveTextContent("The current link stops working");
    expect(
      screen.getByRole("checkbox", { name: "Email the new link" })
    ).toBeChecked();
    expect(mutate).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
    );
    expect(mutate).not.toHaveBeenCalled();
  });

  it("emails the new link when confirmed, then shows it", async () => {
    mutate.mockImplementation((_vars, options) =>
      options.onSuccess?.({
        inviteUrl: URL,
        expiresAt: content.expiresAt,
        emailDelivery: { status: "sent" },
      })
    );
    render(<InvitationBlock content={emailed} />);
    await user.click(screen.getByRole("button", { name: "Get invite link" }));
    await user.click(await screen.findByRole("button", { name: "Resend" }));

    expect(mutate).toHaveBeenCalledWith(
      { id: "inv-1", sendEmail: true },
      expect.objectContaining({ invalidate: [queryKeys.invitations.root] })
    );
    expect(
      await screen.findByRole("textbox", { name: "Invite link" })
    ).toHaveValue(URL);
    expect(screen.getByTestId("invitation-block")).toHaveTextContent(
      "Emailed to alice@example.com"
    );
  });

  it("unticked, gets a link without email and stops saying it was emailed", async () => {
    mutate.mockImplementation((_vars, options) =>
      options.onSuccess?.({
        inviteUrl: URL,
        expiresAt: content.expiresAt,
        emailDelivery: { status: "not_requested" },
      })
    );
    render(<InvitationBlock content={emailed} />);
    await user.click(screen.getByRole("button", { name: "Get invite link" }));
    await user.click(
      await screen.findByRole("checkbox", { name: "Email the new link" })
    );
    await user.click(screen.getByRole("button", { name: "Resend" }));

    expect(mutate).toHaveBeenCalledWith(
      { id: "inv-1", sendEmail: false },
      expect.anything()
    );
    expect(
      await screen.findByRole("textbox", { name: "Invite link" })
    ).toHaveValue(URL);
    expect(screen.getByTestId("invitation-block")).not.toHaveTextContent(
      "Emailed to"
    );
  });

  it("with email off (not_requested), gets the link at once", async () => {
    render(
      <InvitationBlock
        content={{ ...content, emailDelivery: { status: "not_requested" } }}
      />
    );
    await user.click(screen.getByRole("button", { name: "Get invite link" }));
    expect(mutate).toHaveBeenCalledWith(
      { id: "inv-1", sendEmail: false },
      expect.anything()
    );
  });

  // #1184 smoke walk: after a reload, a block whose link had been replaced
  // without an email still said "Emailed to". The list reports the current
  // link's sends, so the block reads its delivery from there.
  it("says it was emailed only when the current link was, per the invitations list", async () => {
    listed = {
      data: {
        invitations: [{ id: "inv-1", emailStatus: null }],
        emailEnabled: true,
      },
    };
    render(<InvitationBlock content={emailed} />);
    expect(screen.getByTestId("invitation-block")).not.toHaveTextContent(
      "Emailed to"
    );
    expect(list).toHaveBeenCalledWith(
      expect.objectContaining({ enabled: true })
    );
  });

  it("shows a later email of the current link the stored result didn't have", async () => {
    listed = {
      data: {
        invitations: [{ id: "inv-1", emailStatus: "sent" }],
        emailEnabled: true,
      },
    };
    render(
      <InvitationBlock
        content={{ ...content, emailDelivery: { status: "not_requested" } }}
      />
    );
    expect(screen.getByTestId("invitation-block")).toHaveTextContent(
      "Emailed to alice@example.com"
    );
  });

  it("asks whether to email the new link when the server can send, whatever the stored result", async () => {
    listed = {
      data: {
        invitations: [{ id: "inv-1", emailStatus: null }],
        emailEnabled: true,
      },
    };
    render(<InvitationBlock content={content} />);
    await user.click(screen.getByRole("button", { name: "Get invite link" }));
    expect(
      await screen.findByRole("dialog", { name: "Resend invitation" })
    ).toBeInTheDocument();
    expect(mutate).not.toHaveBeenCalled();
  });

  it("opens no dialog when the resend fails (its toast reports it)", async () => {
    mutate.mockImplementation(() => undefined);
    render(<InvitationBlock content={content} />);
    await user.click(screen.getByRole("button", { name: "Get invite link" }));
    expect(mutate).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });
});
