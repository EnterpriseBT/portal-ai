import { jest } from "@jest/globals";

import type { ResolvedColumn } from "@portalai/core/contracts";
import type { DisplayZone } from "@portalai/core/utils";

// #1407: a fixed viewer zone, so times render the same on any runner.
const NY: DisplayZone = { timeZone: "America/New_York", fallback: false };

// Mock react-markdown and remark-gfm so jsdom doesn't choke on ESM
jest.unstable_mockModule("react-markdown", () => ({
  default: ({ children }: { children: string }) => <span>{children}</span>,
}));
jest.unstable_mockModule("remark-gfm", () => ({ default: () => {} }));

const {
  render,
  screen,
  within,
  fireEvent,
  pressEnter,
  waitFor,
  expectNoAxeViolations,
} = await import("./test-utils");
const userEvent = (await import("@testing-library/user-event")).default;
const { CreateEntityRecordDialog } =
  await import("../components/CreateEntityRecordDialog.component");

// ── Fixtures ─────────────────────────────────────────────────────────

const columns: ResolvedColumn[] = [
  {
    key: "name",
    normalizedKey: "name",
    label: "Name",
    type: "string",
    required: true,
    enumValues: null,
    defaultValue: null,
    validationPattern: null,
    canonicalFormat: null,
    format: null,
  },
  {
    key: "age",
    normalizedKey: "age",
    label: "Age",
    type: "number",
    required: false,
    enumValues: null,
    defaultValue: null,
    validationPattern: null,
    canonicalFormat: null,
    format: null,
  },
  {
    key: "active",
    normalizedKey: "active",
    label: "Active",
    type: "boolean",
    required: false,
    enumValues: null,
    defaultValue: null,
    validationPattern: null,
    canonicalFormat: null,
    format: null,
  },
  {
    key: "metadata",
    normalizedKey: "metadata",
    label: "Metadata",
    type: "json",
    required: false,
    enumValues: null,
    defaultValue: null,
    validationPattern: null,
    canonicalFormat: null,
    format: null,
  },
  {
    key: "location",
    normalizedKey: "location",
    label: "Location",
    type: "geometry",
    required: false,
    enumValues: null,
    defaultValue: null,
    validationPattern: null,
    canonicalFormat: null,
    format: null,
  },
];

const defaultProps = {
  open: true,
  onClose: jest.fn(),
  onSubmit: jest.fn(),
  columns,
  isPending: false,
  serverError: null,
};

beforeEach(() => {
  jest.clearAllMocks();
});

// ── Rendering ────────────────────────────────────────────────────────

describe("CreateEntityRecordDialog — rendering", () => {
  it("renders dialog title and fields when open={true}", () => {
    render(<CreateEntityRecordDialog zone={NY} {...defaultProps} />);
    expect(screen.getByText("New Record")).toBeInTheDocument();
    expect(screen.getByLabelText(/Name/)).toBeInTheDocument();
    expect(screen.getByLabelText("Age")).toBeInTheDocument();
    expect(screen.getByRole("checkbox")).toBeInTheDocument();
    expect(screen.getByLabelText("Metadata")).toBeInTheDocument();
  });

  it("has no axe violations when open (#793)", async () => {
    render(<CreateEntityRecordDialog zone={NY} {...defaultProps} />);
    await expectNoAxeViolations(await screen.findByRole("dialog"));
  });

  it("has no axe violations with a server error (#793)", async () => {
    render(
      <CreateEntityRecordDialog
        zone={NY}
        {...defaultProps}
        serverError={{ message: "Something went wrong", code: "TEST_ERROR" }}
      />
    );
    await screen.findByText(/Something went wrong/);
    await expectNoAxeViolations(await screen.findByRole("dialog"));
  });

  it("does not render when open={false}", () => {
    render(
      <CreateEntityRecordDialog zone={NY} {...defaultProps} open={false} />
    );
    expect(screen.queryByText("New Record")).not.toBeInTheDocument();
  });

  it("renders type-appropriate inputs for each column", () => {
    render(<CreateEntityRecordDialog zone={NY} {...defaultProps} />);
    // string → text
    expect(screen.getByLabelText(/Name/)).toHaveAttribute("type", "text");
    // number → type=number
    expect(screen.getByLabelText("Age")).toHaveAttribute(
      "inputmode",
      "decimal"
    );
    // boolean → checkbox
    expect(screen.getByRole("checkbox")).toBeInTheDocument();
    // json → textarea
    expect(screen.getByLabelText("Metadata").tagName).toBe("TEXTAREA");
  });

  it("pre-fills default values from columns", () => {
    const columnsWithDefault: ResolvedColumn[] = [
      {
        key: "name",
        normalizedKey: "name",
        label: "Name",
        type: "string",
        required: false,
        enumValues: null,
        defaultValue: "Default Name",
        validationPattern: null,
        canonicalFormat: null,
        format: null,
      },
    ];
    render(
      <CreateEntityRecordDialog
        zone={NY}
        {...defaultProps}
        columns={columnsWithDefault}
      />
    );
    expect(screen.getByLabelText("Name")).toHaveValue("Default Name");
  });
});

// ── Submission ───────────────────────────────────────────────────────

describe("CreateEntityRecordDialog — submission", () => {
  it("calls onSubmit with serialized normalizedData on Create click", async () => {
    render(<CreateEntityRecordDialog zone={NY} {...defaultProps} />);
    await userEvent.type(screen.getByLabelText(/Name/), "Alice");
    await userEvent.click(screen.getByText("Create"));
    expect(defaultProps.onSubmit).toHaveBeenCalledWith({
      normalizedData: expect.objectContaining({ name: "Alice" }),
    });
  });

  it("calls onSubmit on Enter key (form submit)", async () => {
    render(<CreateEntityRecordDialog zone={NY} {...defaultProps} />);
    await userEvent.type(screen.getByLabelText(/Name/), "Bob");
    await pressEnter(screen.getByLabelText(/Name/));
    expect(defaultProps.onSubmit).toHaveBeenCalled();
  });

  it("does not call onSubmit when required field is empty", async () => {
    render(<CreateEntityRecordDialog zone={NY} {...defaultProps} />);
    await userEvent.click(screen.getByText("Create"));
    expect(defaultProps.onSubmit).not.toHaveBeenCalled();
    expect(screen.getByText("Name is required")).toBeInTheDocument();
  });

  it("does not call onSubmit when JSON field is invalid", async () => {
    render(<CreateEntityRecordDialog zone={NY} {...defaultProps} />);
    await userEvent.type(screen.getByLabelText(/Name/), "Alice");
    fireEvent.change(screen.getByLabelText("Metadata"), {
      target: { value: "{bad" },
    });
    await userEvent.click(screen.getByText("Create"));
    expect(defaultProps.onSubmit).not.toHaveBeenCalled();
  });

  // #757: an empty Geometry used to submit "", which the API saved as a
  // record no read could find.
  it("submits an empty Geometry as null", async () => {
    render(<CreateEntityRecordDialog zone={NY} {...defaultProps} />);
    await userEvent.type(screen.getByLabelText(/Name/), "Alice");
    await userEvent.click(screen.getByText("Create"));
    expect(defaultProps.onSubmit).toHaveBeenCalledWith({
      normalizedData: expect.objectContaining({ location: null }),
    });
  });

  it("submits typed GeoJSON as an object", async () => {
    render(<CreateEntityRecordDialog zone={NY} {...defaultProps} />);
    await userEvent.type(screen.getByLabelText(/Name/), "Alice");
    fireEvent.change(screen.getByLabelText("Location"), {
      target: { value: '{"type":"Point","coordinates":[-122.4,37.8]}' },
    });
    await userEvent.click(screen.getByText("Create"));
    expect(defaultProps.onSubmit).toHaveBeenCalledWith({
      normalizedData: expect.objectContaining({
        location: { type: "Point", coordinates: [-122.4, 37.8] },
      }),
    });
  });

  it("does not call onSubmit when Geometry isn't GeoJSON", async () => {
    render(<CreateEntityRecordDialog zone={NY} {...defaultProps} />);
    await userEvent.type(screen.getByLabelText(/Name/), "Alice");
    fireEvent.change(screen.getByLabelText("Location"), {
      target: { value: "not json" },
    });
    await userEvent.click(screen.getByText("Create"));
    expect(defaultProps.onSubmit).not.toHaveBeenCalled();
    expect(screen.getByText(/Invalid GeoJSON:/)).toBeInTheDocument();
  });

  it("serializes boolean false correctly (not null)", async () => {
    render(<CreateEntityRecordDialog zone={NY} {...defaultProps} />);
    await userEvent.type(screen.getByLabelText(/Name/), "Alice");
    // Checkbox starts unchecked (false) — don't click it
    await userEvent.click(screen.getByText("Create"));
    expect(defaultProps.onSubmit).toHaveBeenCalledWith({
      normalizedData: expect.objectContaining({ active: false }),
    });
  });
});

// ── Cancel / Close ───────────────────────────────────────────────────

describe("CreateEntityRecordDialog — cancel", () => {
  it("calls onClose on Cancel click", async () => {
    render(<CreateEntityRecordDialog zone={NY} {...defaultProps} />);
    await userEvent.click(screen.getByText("Cancel"));
    expect(defaultProps.onClose).toHaveBeenCalledTimes(1);
  });
});

// ── Loading state ────────────────────────────────────────────────────

describe("CreateEntityRecordDialog — loading", () => {
  it("shows Creating... and disables buttons when isPending", () => {
    render(
      <CreateEntityRecordDialog zone={NY} {...defaultProps} isPending={true} />
    );
    expect(screen.getByText("Creating...")).toBeInTheDocument();
    expect(screen.getByText("Creating...")).toHaveAttribute(
      "aria-disabled",
      "true"
    );
    expect(screen.getByText("Cancel")).toHaveAttribute("aria-disabled", "true");
  });
});

// ── Server errors ────────────────────────────────────────────────────

describe("CreateEntityRecordDialog — server errors", () => {
  it("renders FormAlert when serverError is provided", () => {
    render(
      <CreateEntityRecordDialog
        zone={NY}
        {...defaultProps}
        serverError={{
          message: "Server exploded",
          code: "ENTITY_RECORD_CREATE_FAILED",
        }}
      />
    );
    expect(screen.getByRole("alert")).toBeInTheDocument();
    expect(screen.getByText(/Server exploded/)).toBeInTheDocument();
  });

  it("does not render FormAlert when serverError is null", () => {
    render(
      <CreateEntityRecordDialog
        zone={NY}
        {...defaultProps}
        serverError={null}
      />
    );
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
});

// ── Field validation ─────────────────────────────────────────────────

describe("CreateEntityRecordDialog — field validation", () => {
  it("shows required error for empty required field on submit", async () => {
    render(<CreateEntityRecordDialog zone={NY} {...defaultProps} />);
    await userEvent.click(screen.getByText("Create"));
    expect(screen.getByText("Name is required")).toBeInTheDocument();
  });

  it("shows JSON parse error for invalid JSON on submit", async () => {
    render(<CreateEntityRecordDialog zone={NY} {...defaultProps} />);
    await userEvent.type(screen.getByLabelText(/Name/), "Alice");
    fireEvent.change(screen.getByLabelText("Metadata"), {
      target: { value: "{bad" },
    });
    await userEvent.click(screen.getByText("Create"));
    expect(screen.getByText(/Invalid JSON:/)).toBeInTheDocument();
  });

  it("sets aria-invalid=true on invalid fields", async () => {
    render(<CreateEntityRecordDialog zone={NY} {...defaultProps} />);
    await userEvent.click(screen.getByText("Create"));
    expect(screen.getByLabelText(/Name/)).toHaveAttribute(
      "aria-invalid",
      "true"
    );
  });

  // #789 smoke §9.4: the focus waits for the render that sets aria-invalid.
  // Each waits for the open's auto-focus on Name first, so that can't pass it.
  it("focuses the first invalid field after a click on Create", async () => {
    render(<CreateEntityRecordDialog zone={NY} {...defaultProps} />);
    await waitFor(() => expect(screen.getByLabelText(/Name/)).toHaveFocus());
    await userEvent.click(screen.getByText("Create"));
    await waitFor(() => expect(screen.getByLabelText(/Name/)).toHaveFocus());
  });

  it("focuses the first invalid field after Enter in another field", async () => {
    render(<CreateEntityRecordDialog zone={NY} {...defaultProps} />);
    await waitFor(() => expect(screen.getByLabelText(/Name/)).toHaveFocus());
    await userEvent.type(screen.getByLabelText("Age"), "3{Enter}");
    expect(defaultProps.onSubmit).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.getByLabelText(/Name/)).toHaveFocus());
  });

  it("sets required attribute on required fields", () => {
    render(<CreateEntityRecordDialog zone={NY} {...defaultProps} />);
    expect(screen.getByLabelText(/Name/)).toBeRequired();
  });

  it("does not show errors before submit or blur", () => {
    render(<CreateEntityRecordDialog zone={NY} {...defaultProps} />);
    expect(screen.queryByText("Name is required")).not.toBeInTheDocument();
  });
});

// ── Date fields (#1398) ──────────────────────────────────────────────

describe("CreateEntityRecordDialog — date fields (#1398)", () => {
  const dateColumns = [
    {
      key: "due",
      normalizedKey: "due",
      label: "Due",
      type: "date" as const,
      required: false,
      enumValues: null,
      defaultValue: null,
      validationPattern: null,
      canonicalFormat: null,
      format: null,
    },
    {
      key: "seen",
      normalizedKey: "seen",
      label: "Seen",
      type: "datetime" as const,
      required: false,
      enumValues: null,
      defaultValue: null,
      validationPattern: null,
      canonicalFormat: null,
      format: null,
    },
  ];

  it("refuses an incomplete date, shows why and focuses it", async () => {
    render(
      <CreateEntityRecordDialog
        zone={NY}
        {...defaultProps}
        columns={dateColumns}
      />
    );
    await userEvent.click(
      screen.getAllByRole("spinbutton", { name: "Day" })[0]
    );
    await userEvent.keyboard("15");
    await userEvent.click(screen.getByText("Create"));
    expect(defaultProps.onSubmit).not.toHaveBeenCalled();
    expect(screen.getByText("Enter a date")).toBeInTheDocument();
    await waitFor(() =>
      expect(
        screen.getAllByRole("spinbutton", { name: "Day" })[0]
      ).toHaveFocus()
    );
  });

  // #1407: a date and time is entered in the viewer's zone and sent with
  // its offset, so the stored instant never depends on a zoneless read.
  it("submits a date and time with the viewer's offset", async () => {
    render(
      <CreateEntityRecordDialog
        zone={NY}
        {...defaultProps}
        columns={dateColumns}
      />
    );
    const seen = screen.getByRole("group", { name: /Seen/ });
    await userEvent.click(
      within(seen).getByRole("spinbutton", { name: "Day" })
    );
    await userEvent.keyboard("21Dec20261430");
    await userEvent.click(screen.getByText("Create"));
    expect(defaultProps.onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({
        normalizedData: expect.objectContaining({
          seen: "2026-12-21T14:30:00-05:00",
        }),
      })
    );
  });

  it("closes only the calendar on Escape, never the dialog", async () => {
    render(
      <CreateEntityRecordDialog
        zone={NY}
        {...defaultProps}
        columns={dateColumns}
      />
    );
    await userEvent.click(
      screen.getAllByRole("button", { name: /Choose date/ })[0]
    );
    await screen.findByRole("grid");
    await userEvent.keyboard("{Escape}");
    await waitFor(() =>
      expect(screen.queryByRole("grid")).not.toBeInTheDocument()
    );
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(defaultProps.onClose).not.toHaveBeenCalled();
  });
});
