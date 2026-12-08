import { jest } from "@jest/globals";

const {
  render,
  screen,
  fireEvent,
  waitFor,
  pressEnter,
  expectNoAxeViolations,
} = await import("./test-utils");
const { InviteMemberDialog } =
  await import("../components/InviteMemberDialog.component");

const defaultProps = {
  open: true,
  onClose: jest.fn(),
  onSubmit: jest.fn(),
  isPending: false,
  serverError: null,
  emailEnabled: false,
};

describe("InviteMemberDialog", () => {
  beforeEach(() => jest.clearAllMocks());

  it("renders title and content when open", () => {
    render(<InviteMemberDialog {...defaultProps} />);
    expect(screen.getByText("Invite a member")).toBeInTheDocument();
    expect(screen.getByLabelText(/Email/)).toBeInTheDocument();
  });

  it("has no axe violations when open (#793)", async () => {
    render(<InviteMemberDialog {...defaultProps} />);
    await expectNoAxeViolations(await screen.findByRole("dialog"));
  });

  it("has no axe violations with a server error (#793)", async () => {
    render(
      <InviteMemberDialog
        {...defaultProps}
        serverError={{ message: "Something went wrong", code: "TEST_ERROR" }}
      />
    );
    await screen.findByText(/Something went wrong/);
    await expectNoAxeViolations(await screen.findByRole("dialog"));
  });

  it("does not render when open is false", () => {
    render(<InviteMemberDialog {...defaultProps} open={false} />);
    expect(screen.queryByText("Invite a member")).not.toBeInTheDocument();
  });

  it("submits { email, role } with the default role (member)", async () => {
    const onSubmit = jest.fn();
    render(<InviteMemberDialog {...defaultProps} onSubmit={onSubmit} />);
    fireEvent.change(screen.getByLabelText(/Email/), {
      target: { value: "new@example.com" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Invite" }));
    await waitFor(() => {
      expect(onSubmit).toHaveBeenCalledWith({
        email: "new@example.com",
        role: "member",
        sendEmail: false,
      });
    });
  });

  it("submits on Enter key press", async () => {
    const onSubmit = jest.fn();
    render(<InviteMemberDialog {...defaultProps} onSubmit={onSubmit} />);
    fireEvent.change(screen.getByLabelText(/Email/), {
      target: { value: "enter@example.com" },
    });
    await pressEnter(screen.getByLabelText(/Email/));
    await waitFor(() => {
      expect(onSubmit).toHaveBeenCalledWith({
        email: "enter@example.com",
        role: "member",
        sendEmail: false,
      });
    });
  });

  it("calls onClose on Cancel", () => {
    const onClose = jest.fn();
    render(<InviteMemberDialog {...defaultProps} onClose={onClose} />);
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onClose).toHaveBeenCalled();
  });

  it("shows loading state when isPending", () => {
    render(<InviteMemberDialog {...defaultProps} isPending />);
    expect(screen.getByRole("button", { name: "Inviting..." })).toHaveAttribute(
      "aria-disabled",
      "true"
    );
    expect(screen.getByRole("button", { name: "Cancel" })).toHaveAttribute(
      "aria-disabled",
      "true"
    );
  });

  it("renders FormAlert (role=alert) when serverError is provided", () => {
    render(
      <InviteMemberDialog
        {...defaultProps}
        serverError={{
          message: "That email is already a member",
          code: "SEAT_ALREADY_MEMBER",
        }}
      />
    );
    expect(screen.getByRole("alert")).toBeInTheDocument();
    expect(
      screen.getByText(/That email is already a member/)
    ).toBeInTheDocument();
    expect(screen.getByText(/SEAT_ALREADY_MEMBER/)).toBeInTheDocument();
  });

  it("does not render FormAlert when serverError is null", () => {
    render(<InviteMemberDialog {...defaultProps} serverError={null} />);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("blocks submit and flags the field on an invalid email", async () => {
    const onSubmit = jest.fn();
    render(<InviteMemberDialog {...defaultProps} onSubmit={onSubmit} />);
    fireEvent.change(screen.getByLabelText(/Email/), {
      target: { value: "not-an-email" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Invite" }));
    await waitFor(() => {
      expect(screen.getByLabelText(/Email/)).toHaveAttribute(
        "aria-invalid",
        "true"
      );
    });
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("blocks submit and shows the length error on an email over 254 characters (#1101)", async () => {
    const onSubmit = jest.fn();
    render(<InviteMemberDialog {...defaultProps} onSubmit={onSubmit} />);
    fireEvent.change(screen.getByLabelText(/Email/), {
      target: { value: "a".repeat(288) + "@example.com" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Invite" }));
    expect(
      await screen.findByText("Email must be 254 characters or fewer")
    ).toBeInTheDocument();
    expect(screen.getByLabelText(/Email/)).toHaveAttribute(
      "aria-invalid",
      "true"
    );
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("marks the email field required", () => {
    render(<InviteMemberDialog {...defaultProps} />);
    expect(screen.getByLabelText(/Email/)).toBeRequired();
  });

  describe("emailing the invitation (#1184)", () => {
    it("offers the email ticked by default, and submits it", async () => {
      const onSubmit = jest.fn();
      render(
        <InviteMemberDialog
          {...defaultProps}
          emailEnabled
          onSubmit={onSubmit}
        />
      );
      const box = screen.getByRole("checkbox", {
        name: "Email the invitation",
      });
      expect(box).toBeChecked();
      fireEvent.change(
        screen.getByLabelText(/Email/, { selector: "input[type=email]" }),
        {
          target: { value: "sam@example.com" },
        }
      );
      fireEvent.click(screen.getByRole("button", { name: "Invite" }));
      await waitFor(() =>
        expect(onSubmit).toHaveBeenCalledWith({
          email: "sam@example.com",
          role: "member",
          sendEmail: true,
        })
      );
    });

    it("submits sendEmail: false when unticked", async () => {
      const onSubmit = jest.fn();
      render(
        <InviteMemberDialog
          {...defaultProps}
          emailEnabled
          onSubmit={onSubmit}
        />
      );
      fireEvent.click(
        screen.getByRole("checkbox", { name: "Email the invitation" })
      );
      fireEvent.change(
        screen.getByLabelText(/Email/, { selector: "input[type=email]" }),
        {
          target: { value: "sam@example.com" },
        }
      );
      fireEvent.click(screen.getByRole("button", { name: "Invite" }));
      await waitFor(() =>
        expect(onSubmit).toHaveBeenCalledWith(
          expect.objectContaining({ sendEmail: false })
        )
      );
    });

    it("with email off, offers no checkbox and says the link is the way", () => {
      render(<InviteMemberDialog {...defaultProps} />);
      expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
      expect(
        screen.getByText(/Email is off on this server/)
      ).toBeInTheDocument();
    });

    it("keeps what the user typed when email availability arrives late", async () => {
      // The list query settles after the dialog opens: emailEnabled flips
      // from false to true mid-typing, and the form must survive it.
      const onSubmit = jest.fn();
      const { rerender } = render(
        <InviteMemberDialog {...defaultProps} onSubmit={onSubmit} />
      );
      const field = screen.getByLabelText(/Email/, {
        selector: "input[type=email]",
      });
      fireEvent.change(field, { target: { value: "sam@example.com" } });
      rerender(
        <InviteMemberDialog
          {...defaultProps}
          emailEnabled
          onSubmit={onSubmit}
        />
      );
      expect(field).toHaveValue("sam@example.com");
      expect(
        screen.getByRole("checkbox", { name: "Email the invitation" })
      ).toBeChecked();
      fireEvent.click(screen.getByRole("button", { name: "Invite" }));
      await waitFor(() =>
        expect(onSubmit).toHaveBeenCalledWith({
          email: "sam@example.com",
          role: "member",
          sendEmail: true,
        })
      );
    });

    it("never asks for email while email is off, whatever the box held", async () => {
      const onSubmit = jest.fn();
      render(<InviteMemberDialog {...defaultProps} onSubmit={onSubmit} />);
      fireEvent.change(
        screen.getByLabelText(/Email/, { selector: "input[type=email]" }),
        { target: { value: "sam@example.com" } }
      );
      fireEvent.click(screen.getByRole("button", { name: "Invite" }));
      await waitFor(() =>
        expect(onSubmit).toHaveBeenCalledWith(
          expect.objectContaining({ sendEmail: false })
        )
      );
    });

    it("has no axe violations with the checkbox showing", async () => {
      render(<InviteMemberDialog {...defaultProps} emailEnabled />);
      await expectNoAxeViolations(await screen.findByRole("dialog"));
    });
  });

  it("offers member and admin roles but never owner", () => {
    render(<InviteMemberDialog {...defaultProps} />);
    // The MUI select renders its options into a listbox on open.
    fireEvent.mouseDown(screen.getByLabelText(/Role/));
    const options = screen.getAllByRole("option").map((o) => o.textContent);
    expect(options).toEqual(expect.arrayContaining(["member", "admin"]));
    expect(options).not.toContain("owner");
  });
});
