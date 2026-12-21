import { jest } from "@jest/globals";
import userEvent from "@testing-library/user-event";

const { render, screen, waitFor, within, expectNoAxeViolations, pressEnter } =
  await import("./test-utils");
const { EditOrganizationTimezoneDialogUI } =
  await import("../components/EditOrganizationTimezoneDialog.component");

const defaultProps = {
  open: true,
  onClose: jest.fn(),
  currentTimeZone: "UTC",
  onSubmit: jest.fn(),
  isPending: false,
  serverError: null,
};

const zoneField = () => screen.getByRole("combobox", { name: /time zone/i });

/** Clears the field and picks `zone` from the filtered list. */
const pick = async (user: ReturnType<typeof userEvent.setup>, zone: string) => {
  // The dialog auto-focuses the field; let that land before typing.
  await waitFor(() => expect(zoneField()).toHaveFocus());
  await user.clear(zoneField());
  await user.type(zoneField(), zone);
  const listbox = await screen.findByRole("listbox");
  await user.click(
    within(listbox).getByRole("option", { name: new RegExp(`^${zone} \\(`) })
  );
};

describe("EditOrganizationTimezoneDialogUI (#1407)", () => {
  const user = userEvent.setup();

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("renders the title and the saved zone with its offset when open", () => {
    render(<EditOrganizationTimezoneDialogUI {...defaultProps} />);
    expect(screen.getByText("Change time zone")).toBeInTheDocument();
    expect(zoneField()).toHaveValue("UTC (GMT+00:00)");
  });

  it("does not render when closed", () => {
    render(<EditOrganizationTimezoneDialogUI {...defaultProps} open={false} />);
    expect(screen.queryByText("Change time zone")).not.toBeInTheDocument();
  });

  it("has no axe violations when open", async () => {
    render(<EditOrganizationTimezoneDialogUI {...defaultProps} />);
    await expectNoAxeViolations(await screen.findByRole("dialog"));
  });

  it("has no axe violations with a server error", async () => {
    render(
      <EditOrganizationTimezoneDialogUI
        {...defaultProps}
        serverError={{ message: "Something went wrong", code: "TEST_ERROR" }}
      />
    );
    await screen.findByText(/Something went wrong/);
    await expectNoAxeViolations(await screen.findByRole("dialog"));
  });

  it("marks the field required and auto-focuses it", async () => {
    render(<EditOrganizationTimezoneDialogUI {...defaultProps} />);
    expect(zoneField()).toBeRequired();
    await waitFor(() => expect(zoneField()).toHaveFocus());
  });

  it("submits the picked zone on Save", async () => {
    const onSubmit = jest.fn();
    render(
      <EditOrganizationTimezoneDialogUI {...defaultProps} onSubmit={onSubmit} />
    );
    await pick(user, "America/New_York");
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onSubmit).toHaveBeenCalledWith("America/New_York");
  });

  it("submits on Enter from the Save button", async () => {
    const onSubmit = jest.fn();
    render(
      <EditOrganizationTimezoneDialogUI {...defaultProps} onSubmit={onSubmit} />
    );
    await pick(user, "Europe/London");
    await pressEnter(screen.getByRole("button", { name: "Save" }));
    expect(onSubmit).toHaveBeenCalledWith("Europe/London");
  });

  it("closes without sending when the zone is unchanged", async () => {
    const onSubmit = jest.fn();
    const onClose = jest.fn();
    render(
      <EditOrganizationTimezoneDialogUI
        {...defaultProps}
        onSubmit={onSubmit}
        onClose={onClose}
      />
    );
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(onSubmit).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("refuses an empty field, marking it invalid", async () => {
    const onSubmit = jest.fn();
    render(
      <EditOrganizationTimezoneDialogUI {...defaultProps} onSubmit={onSubmit} />
    );
    await waitFor(() => expect(zoneField()).toHaveFocus());
    await user.clear(zoneField());
    await user.click(document.body);
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(onSubmit).not.toHaveBeenCalled();
    expect(
      await screen.findByText("Choose a time zone from the list")
    ).toBeInTheDocument();
    expect(zoneField()).toHaveAttribute("aria-invalid", "true");
  });

  it("Cancel calls onClose without flagging the field", async () => {
    const onClose = jest.fn();
    render(
      <EditOrganizationTimezoneDialogUI {...defaultProps} onClose={onClose} />
    );
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(
      screen.queryByText("Choose a time zone from the list")
    ).not.toBeInTheDocument();
  });

  it("shows Saving... and can't be closed while pending", async () => {
    const onClose = jest.fn();
    render(
      <EditOrganizationTimezoneDialogUI
        {...defaultProps}
        onClose={onClose}
        isPending
      />
    );
    expect(screen.getByRole("button", { name: /saving/i })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    await user.keyboard("{Escape}");
    expect(onClose).not.toHaveBeenCalled();
  });

  it("renders the server error, and nothing without one", () => {
    const { rerender } = render(
      <EditOrganizationTimezoneDialogUI {...defaultProps} />
    );
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    rerender(
      <EditOrganizationTimezoneDialogUI
        {...defaultProps}
        serverError={{
          message: "Choose a time zone from the list",
          code: "ORGANIZATION_INVALID_PAYLOAD",
        }}
      />
    );
    expect(screen.getByRole("alert")).toHaveTextContent(
      "ORGANIZATION_INVALID_PAYLOAD"
    );
  });
});
