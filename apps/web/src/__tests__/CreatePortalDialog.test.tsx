import { jest } from "@jest/globals";

const { render, screen, fireEvent, pressEnter, expectNoAxeViolations } =
  await import("./test-utils");
const userEvent = (await import("@testing-library/user-event")).default;

// Mock the sdk modules to avoid real API calls in the dialog
jest.unstable_mockModule("../api/sdk", () => ({
  sdk: {
    stations: {
      list: () => ({
        data: {
          stations: [
            {
              id: "station-1",
              organizationId: "org-1",
              name: "Sales Station",
              toolPacks: ["data_query"],
              created: 1710000000000,
              createdBy: "user-1",
              updated: null,
              updatedBy: null,
              deleted: null,
              deletedBy: null,
            },
            {
              id: "station-2",
              organizationId: "org-1",
              name: "Other Station",
              toolPacks: ["data_query"],
              created: 1710000000000,
              createdBy: "user-1",
              updated: null,
              updatedBy: null,
              deleted: null,
              deletedBy: null,
            },
          ],
          total: 2,
          limit: 100,
          offset: 0,
        },
        error: null,
        isLoading: false,
        isError: false,
        isSuccess: true,
      }),
    },
  },
  queryKeys: {
    portals: { root: ["portals"] },
    stations: { root: ["stations"] },
    organizations: { root: ["organizations"] },
  },
}));

// Re-import after mocking
const { CreatePortalDialog: MockedCreatePortalDialog } =
  await import("../components/CreatePortalDialog.component");

const defaultProps = {
  open: true,
  onClose: jest.fn(),
  onSubmit: jest.fn(),
  isPending: false,
  serverError: null,
};

describe("CreatePortalDialog", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("should render 'Launch Portal' title", () => {
    render(<MockedCreatePortalDialog {...defaultProps} />);
    expect(
      screen.getByRole("dialog", { name: "Launch Portal" })
    ).toBeInTheDocument();
  });

  it("has no axe violations when open (#793)", async () => {
    render(<MockedCreatePortalDialog {...defaultProps} />);
    await expectNoAxeViolations(await screen.findByRole("dialog"));
  });

  it("has no axe violations with a server error (#793)", async () => {
    render(
      <MockedCreatePortalDialog
        {...defaultProps}
        serverError={{ message: "Something went wrong", code: "TEST_ERROR" }}
      />
    );
    await screen.findByText(/Something went wrong/);
    await expectNoAxeViolations(await screen.findByRole("dialog"));
  });

  it("should render station select field", () => {
    render(<MockedCreatePortalDialog {...defaultProps} />);
    expect(screen.getByLabelText(/Station/)).toBeInTheDocument();
  });

  it("should show 'Launching…' and disable buttons when pending", () => {
    render(<MockedCreatePortalDialog {...defaultProps} isPending={true} />);
    expect(screen.getByRole("button", { name: "Launching…" })).toHaveAttribute(
      "aria-disabled",
      "true"
    );
    expect(screen.getByRole("button", { name: "Cancel" })).toHaveAttribute(
      "aria-disabled",
      "true"
    );
  });

  it("should display server error message and code", () => {
    render(
      <MockedCreatePortalDialog
        {...defaultProps}
        serverError={{
          message: "Failed to create portal",
          code: "PORTAL_CREATE_FAILED",
        }}
      />
    );
    expect(screen.getByText(/Failed to create portal/)).toBeInTheDocument();
    expect(screen.getByText(/PORTAL_CREATE_FAILED/)).toBeInTheDocument();
  });

  it("should call onClose when Cancel is clicked", () => {
    const onClose = jest.fn();
    render(<MockedCreatePortalDialog {...defaultProps} onClose={onClose} />);
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onClose).toHaveBeenCalled();
  });

  it("should not render content when open is false", () => {
    render(<MockedCreatePortalDialog {...defaultProps} open={false} />);
    expect(screen.queryByText("Launch Portal")).not.toBeInTheDocument();
  });

  // #1114: there's no org default to fall back on, so nothing is preselected.
  it("opens with no station selected", async () => {
    render(<MockedCreatePortalDialog {...defaultProps} />);
    const field = await screen.findByLabelText(/Station/);
    expect(field).toHaveValue("");
  });

  it("won't create without a station, and says why", async () => {
    const user = userEvent.setup();
    const onSubmit = jest.fn();
    render(<MockedCreatePortalDialog {...defaultProps} onSubmit={onSubmit} />);
    await user.click(screen.getByRole("button", { name: "Launch Portal" }));
    expect(onSubmit).not.toHaveBeenCalled();
    expect(await screen.findByText("Station is required")).toBeInTheDocument();
    expect(screen.getByLabelText(/Station/)).toHaveAttribute(
      "aria-invalid",
      "true"
    );
  });

  // #789: Enter in the station field creates, exactly like Create.
  it("creates the picked station on a real Enter in the station field", async () => {
    const user = userEvent.setup();
    const onSubmit = jest.fn();
    render(<MockedCreatePortalDialog {...defaultProps} onSubmit={onSubmit} />);
    const field = await screen.findByLabelText(/Station/);
    await user.click(field);
    await user.click(
      await screen.findByRole("option", { name: "Other Station" })
    );
    await pressEnter(screen.getByLabelText(/Station/));
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onSubmit).toHaveBeenCalledWith({ stationId: "station-2" });
  });
});
