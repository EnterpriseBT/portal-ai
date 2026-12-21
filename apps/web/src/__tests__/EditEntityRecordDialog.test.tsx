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
  fireEvent,
  pressEnter,
  waitFor,
  within,
  expectNoAxeViolations,
} = await import("./test-utils");
const userEvent = (await import("@testing-library/user-event")).default;
const { EditEntityRecordDialog } =
  await import("../components/EditEntityRecordDialog.component");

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
];

const normalizedData = {
  name: "Alice",
  age: 25,
  active: true,
  metadata: { key: "val" },
};

const defaultProps = {
  open: true,
  onClose: jest.fn(),
  onSubmit: jest.fn(),
  columns,
  normalizedData,
  isPending: false,
  serverError: null,
};

beforeEach(() => {
  jest.clearAllMocks();
});

// ── Rendering ────────────────────────────────────────────────────────

describe("EditEntityRecordDialog — rendering", () => {
  it("renders dialog title and fields when open={true}", () => {
    render(<EditEntityRecordDialog zone={NY} {...defaultProps} />);
    expect(screen.getByText("Edit Record")).toBeInTheDocument();
    expect(screen.getByLabelText(/Name/)).toBeInTheDocument();
    expect(screen.getByLabelText("Age")).toBeInTheDocument();
    expect(screen.getByRole("checkbox")).toBeInTheDocument();
    expect(screen.getByLabelText("Metadata")).toBeInTheDocument();
  });

  it("has no axe violations when open (#793)", async () => {
    render(<EditEntityRecordDialog zone={NY} {...defaultProps} />);
    await expectNoAxeViolations(await screen.findByRole("dialog"));
  });

  it("has no axe violations with a server error (#793)", async () => {
    render(
      <EditEntityRecordDialog
        zone={NY}
        {...defaultProps}
        serverError={{ message: "Something went wrong", code: "TEST_ERROR" }}
      />
    );
    await screen.findByText(/Something went wrong/);
    await expectNoAxeViolations(await screen.findByRole("dialog"));
  });

  it("does not render when open={false}", () => {
    render(<EditEntityRecordDialog zone={NY} {...defaultProps} open={false} />);
    expect(screen.queryByText("Edit Record")).not.toBeInTheDocument();
  });

  it("renders type-appropriate inputs", () => {
    render(<EditEntityRecordDialog zone={NY} {...defaultProps} />);
    // boolean → checkbox
    expect(screen.getByRole("checkbox")).toBeInTheDocument();
    // number → type=number
    expect(screen.getByLabelText("Age")).toHaveAttribute(
      "inputmode",
      "decimal"
    );
    // json → textarea
    expect(screen.getByLabelText("Metadata").tagName).toBe("TEXTAREA");
  });

  it("deserializes existing json to pretty-printed string", () => {
    render(<EditEntityRecordDialog zone={NY} {...defaultProps} />);
    expect(screen.getByLabelText("Metadata")).toHaveValue(
      '{\n  "key": "val"\n}'
    );
  });

  it("deserializes existing number to string", () => {
    render(<EditEntityRecordDialog zone={NY} {...defaultProps} />);
    expect(screen.getByLabelText("Age")).toHaveValue("25");
  });
});

// ── Submission ───────────────────────────────────────────────────────

describe("EditEntityRecordDialog — submission", () => {
  it("calls onSubmit with updated normalizedData on Save click", async () => {
    render(<EditEntityRecordDialog zone={NY} {...defaultProps} />);
    const nameField = screen.getByLabelText(/Name/);
    await userEvent.clear(nameField);
    await userEvent.type(nameField, "Bob");
    await userEvent.click(screen.getByText("Save"));
    expect(defaultProps.onSubmit).toHaveBeenCalledWith({
      normalizedData: { name: "Bob" },
    });
  });

  it("calls onSubmit on Enter key (form submit)", async () => {
    render(<EditEntityRecordDialog zone={NY} {...defaultProps} />);
    const nameField = screen.getByLabelText(/Name/);
    await userEvent.clear(nameField);
    await userEvent.type(nameField, "Charlie");
    await pressEnter(nameField);
    expect(defaultProps.onSubmit).toHaveBeenCalled();
  });

  it("calls onClose without onSubmit when no changes made", async () => {
    render(<EditEntityRecordDialog zone={NY} {...defaultProps} />);
    await userEvent.click(screen.getByText("Save"));
    expect(defaultProps.onSubmit).not.toHaveBeenCalled();
    expect(defaultProps.onClose).toHaveBeenCalled();
  });

  it("does not call onSubmit when JSON field is invalid", async () => {
    render(<EditEntityRecordDialog zone={NY} {...defaultProps} />);
    const metaField = screen.getByLabelText("Metadata");
    await userEvent.clear(metaField);
    fireEvent.change(metaField, { target: { value: "{bad" } });
    await userEvent.click(screen.getByText("Save"));
    expect(defaultProps.onSubmit).not.toHaveBeenCalled();
  });
});

describe("EditEntityRecordDialog — sends only changed fields (#1408)", () => {
  const typedColumn = (
    key: string,
    type: ResolvedColumn["type"]
  ): ResolvedColumn => ({
    key,
    normalizedKey: key,
    label: key,
    type,
    required: false,
    enumValues: null,
    defaultValue: null,
    validationPattern: null,
    canonicalFormat: null,
    format: null,
  });
  // The dialog focuses its first field after opening; wait for that before
  // typing elsewhere, or the focus lands mid-typing.
  const settled = async () => {
    const first = screen.getAllByRole("textbox")[0];
    await waitFor(() => expect(first).toHaveFocus());
  };
  // A record whose stored due / seen_at / amount couldn't be read as their
  // types: the normalized values are null, the raw ones live in `data`.
  const unreadableColumns = [
    typedColumn("notes", "string"),
    typedColumn("due", "date"),
    typedColumn("seen_at", "datetime"),
    typedColumn("amount", "number"),
  ];
  const unreadable = { notes: "", due: null, seen_at: null, amount: null };

  it("leaves unreadable fields out of the patch when another field changes", async () => {
    render(
      <EditEntityRecordDialog
        zone={NY}
        {...defaultProps}
        columns={unreadableColumns}
        normalizedData={unreadable}
      />
    );
    await settled();
    await userEvent.type(screen.getByLabelText("notes"), "adv probe");
    await userEvent.click(screen.getByText("Save"));
    expect(defaultProps.onSubmit).toHaveBeenCalledWith({
      normalizedData: { notes: "adv probe" },
    });
  });

  it("sends a cleared field as null", async () => {
    render(<EditEntityRecordDialog zone={NY} {...defaultProps} />);
    await settled();
    await userEvent.clear(screen.getByLabelText("Age"));
    await userEvent.click(screen.getByText("Save"));
    expect(defaultProps.onSubmit).toHaveBeenCalledWith({
      normalizedData: { age: null },
    });
  });

  it("sends a shown default for a column the record doesn't hold yet", async () => {
    const withDefault = [
      { ...typedColumn("status", "string"), defaultValue: "Open" },
      typedColumn("flag", "boolean"),
      typedColumn("notes", "string"),
      typedColumn("amount", "number"),
    ];
    render(
      <EditEntityRecordDialog
        zone={NY}
        {...defaultProps}
        columns={withDefault}
        normalizedData={{ notes: "" }}
      />
    );
    await settled();
    await userEvent.type(screen.getByLabelText("notes"), "hi");
    await userEvent.click(screen.getByText("Save"));
    expect(defaultProps.onSubmit).toHaveBeenCalledWith({
      normalizedData: { status: "Open", flag: false, notes: "hi" },
    });
  });

  it("doesn't count a reformatted but equal value as a change", async () => {
    render(<EditEntityRecordDialog zone={NY} {...defaultProps} />);
    await settled();
    const age = screen.getByLabelText("Age");
    await userEvent.clear(age);
    await userEvent.type(age, "25.0");
    await userEvent.click(screen.getByText("Save"));
    expect(defaultProps.onSubmit).not.toHaveBeenCalled();
    expect(defaultProps.onClose).toHaveBeenCalled();
  });
});

// ── Unreadable stored values (#1410) ─────────────────────────────────

describe("EditEntityRecordDialog — clearing an unreadable stored value (#1410)", () => {
  const typedColumn = (
    key: string,
    type: ResolvedColumn["type"],
    required = false
  ): ResolvedColumn => ({
    key,
    normalizedKey: key,
    label: key,
    type,
    required,
    enumValues: null,
    defaultValue: null,
    validationPattern: null,
    canonicalFormat: null,
    format: null,
  });
  const settled = async () => {
    const first = screen.getAllByRole("textbox")[0];
    await waitFor(() => expect(first).toHaveFocus());
  };
  const cols = [
    typedColumn("notes", "string"),
    typedColumn("due", "date"),
    typedColumn("amount", "number"),
    typedColumn("flag", "boolean"),
    typedColumn("starts", "date", true),
  ];
  const data = {
    notes: "",
    due: null,
    amount: null,
    flag: null,
    starts: null,
  };
  const errors = [
    { field: "due", error: "Expected a valid date" },
    { field: "amount", error: "Expected a number" },
    { field: "flag", error: "Expected a boolean" },
    { field: "starts", error: "Expected a valid date" },
  ];
  const renderDialog = () =>
    render(
      <EditEntityRecordDialog
        zone={NY}
        {...defaultProps}
        columns={cols}
        normalizedData={data}
        validationErrors={errors}
      />
    );
  const DUE_HINT =
    "The stored value couldn't be read as a date. Enter a date, or clear it.";
  const CLEARED_HINT = "The stored value will be cleared when you save.";

  it("shows a hint and Clear on optional fields, a hint only on a required one", async () => {
    renderDialog();
    await settled();
    expect(screen.getByText(DUE_HINT)).toBeInTheDocument();
    expect(
      screen.getByText(
        "The stored value couldn't be read as a number. Enter a number, or clear it."
      )
    ).toBeInTheDocument();
    expect(
      screen.getByRole("checkbox", { name: "flag" })
    ).toHaveAccessibleDescription(
      "The stored value couldn't be read as true or false. Tick or untick the box, or clear it."
    );
    expect(
      screen.getByText(
        "The stored value couldn't be read as a date. Enter a date."
      )
    ).toBeInTheDocument();
    for (const name of ["due", "amount", "flag"]) {
      expect(
        screen.getByRole("button", { name: `Clear stored value of ${name}` })
      ).toBeInTheDocument();
    }
    expect(
      screen.queryByRole("button", { name: "Clear stored value of starts" })
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Clear stored value of notes" })
    ).not.toBeInTheDocument();
  });

  it("blocks saving a required unreadable field left empty", async () => {
    renderDialog();
    await settled();
    await userEvent.type(screen.getByLabelText("notes"), "x");
    await userEvent.click(screen.getByText("Save"));
    expect(defaultProps.onSubmit).not.toHaveBeenCalled();
    expect(screen.getByText("starts is required")).toBeInTheDocument();
  });

  describe("with no required unreadable field", () => {
    const optionalCols = cols.slice(0, 4);
    const optionalErrors = errors.slice(0, 3);
    const renderOptional = () =>
      render(
        <EditEntityRecordDialog
          zone={NY}
          {...defaultProps}
          columns={optionalCols}
          normalizedData={data}
          validationErrors={optionalErrors}
        />
      );

    it("leaves unreadable fields out when another field changes", async () => {
      renderOptional();
      await settled();
      await userEvent.type(screen.getByLabelText("notes"), "hi");
      await userEvent.click(screen.getByText("Save"));
      expect(defaultProps.onSubmit).toHaveBeenCalledWith({
        normalizedData: { notes: "hi" },
      });
    });

    it("sends a cleared field as null, and says so first", async () => {
      renderOptional();
      await settled();
      await userEvent.click(
        screen.getByRole("button", { name: "Clear stored value of due" })
      );
      expect(screen.getByText(CLEARED_HINT)).toBeInTheDocument();
      expect(
        screen.getByRole("button", { name: "Keep stored value of due" })
      ).toBeInTheDocument();
      await userEvent.click(
        screen.getByRole("button", { name: "Clear stored value of amount" })
      );
      await userEvent.click(screen.getByText("Save"));
      expect(defaultProps.onSubmit).toHaveBeenCalledWith({
        normalizedData: { due: null, amount: null },
      });
    });

    it("takes the clear back with Keep", async () => {
      renderOptional();
      await settled();
      await userEvent.click(
        screen.getByRole("button", { name: "Clear stored value of due" })
      );
      await userEvent.click(
        screen.getByRole("button", { name: "Keep stored value of due" })
      );
      expect(screen.getByText(DUE_HINT)).toBeInTheDocument();
      await userEvent.click(screen.getByText("Save"));
      expect(defaultProps.onSubmit).not.toHaveBeenCalled();
      expect(defaultProps.onClose).toHaveBeenCalled();
    });

    it("sends a value typed after Clear", async () => {
      renderOptional();
      await settled();
      await userEvent.click(
        screen.getByRole("button", { name: "Clear stored value of amount" })
      );
      await userEvent.type(screen.getByLabelText("amount"), "7");
      expect(screen.queryByText(CLEARED_HINT)).not.toBeInTheDocument();
      await userEvent.click(screen.getByText("Save"));
      expect(defaultProps.onSubmit).toHaveBeenCalledWith({
        normalizedData: { amount: "7" },
      });
    });

    it("takes the clear back when the field is edited, and keeps the stored value if emptied again", async () => {
      renderOptional();
      await settled();
      await userEvent.click(
        screen.getByRole("button", { name: "Clear stored value of amount" })
      );
      const amount = screen.getByLabelText("amount");
      await userEvent.type(amount, "7");
      expect(
        screen.getByRole("button", { name: "Clear stored value of amount" })
      ).toBeInTheDocument();
      await userEvent.clear(amount);
      await userEvent.click(screen.getByText("Save"));
      expect(defaultProps.onSubmit).not.toHaveBeenCalled();
      expect(defaultProps.onClose).toHaveBeenCalled();
    });

    it("Clear drops a typed value and sends null", async () => {
      renderOptional();
      await settled();
      const amount = screen.getByLabelText("amount");
      await userEvent.type(amount, "7");
      await userEvent.click(
        screen.getByRole("button", { name: "Clear stored value of amount" })
      );
      expect(amount).toHaveValue("");
      expect(screen.getByText(CLEARED_HINT)).toBeInTheDocument();
      await userEvent.click(screen.getByText("Save"));
      expect(defaultProps.onSubmit).toHaveBeenCalledWith({
        normalizedData: { amount: null },
      });
    });

    it("clears an unreadable box after it was clicked", async () => {
      renderOptional();
      await settled();
      const flag = screen.getByRole("checkbox", { name: "flag" });
      await userEvent.click(flag);
      await userEvent.click(flag);
      await userEvent.click(
        screen.getByRole("button", { name: "Clear stored value of flag" })
      );
      expect(flag).toHaveAccessibleDescription(CLEARED_HINT);
      await userEvent.click(screen.getByText("Save"));
      expect(defaultProps.onSubmit).toHaveBeenCalledWith({
        normalizedData: { flag: null },
      });
    });

    it("sends false for an unreadable box ticked then unticked", async () => {
      renderOptional();
      await settled();
      const flag = screen.getByRole("checkbox", { name: "flag" });
      await userEvent.click(flag);
      await userEvent.click(flag);
      await userEvent.click(screen.getByText("Save"));
      expect(defaultProps.onSubmit).toHaveBeenCalledWith({
        normalizedData: { flag: false },
      });
    });

    it("has no axe violations with hints and a cleared field", async () => {
      renderOptional();
      await settled();
      await userEvent.click(
        screen.getByRole("button", { name: "Clear stored value of due" })
      );
      await expectNoAxeViolations(await screen.findByRole("dialog"));
    });
  });

  it("shows no hint for a field without an error or with a value", async () => {
    render(
      <EditEntityRecordDialog
        zone={NY}
        {...defaultProps}
        validationErrors={[{ field: "age", error: "Expected a number" }]}
      />
    );
    await settled();
    expect(screen.queryByText(/couldn't be read/)).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /Clear stored value/ })
    ).not.toBeInTheDocument();
  });
});

// ── Cancel / Close ───────────────────────────────────────────────────

describe("EditEntityRecordDialog — cancel", () => {
  it("calls onClose on Cancel click", async () => {
    render(<EditEntityRecordDialog zone={NY} {...defaultProps} />);
    await userEvent.click(screen.getByText("Cancel"));
    expect(defaultProps.onClose).toHaveBeenCalledTimes(1);
  });
});

// ── Loading state ────────────────────────────────────────────────────

describe("EditEntityRecordDialog — loading", () => {
  it("shows Saving... and disables buttons when isPending", () => {
    render(
      <EditEntityRecordDialog zone={NY} {...defaultProps} isPending={true} />
    );
    expect(screen.getByText("Saving...")).toBeInTheDocument();
    expect(screen.getByText("Saving...")).toHaveAttribute(
      "aria-disabled",
      "true"
    );
    expect(screen.getByText("Cancel")).toHaveAttribute("aria-disabled", "true");
  });
});

// ── Server errors ────────────────────────────────────────────────────

describe("EditEntityRecordDialog — server errors", () => {
  it("renders FormAlert when serverError is provided", () => {
    render(
      <EditEntityRecordDialog
        zone={NY}
        {...defaultProps}
        serverError={{
          message: "Server exploded",
          code: "ENTITY_RECORD_UPDATE_FAILED",
        }}
      />
    );
    expect(screen.getByRole("alert")).toBeInTheDocument();
    expect(screen.getByText(/Server exploded/)).toBeInTheDocument();
  });

  it("does not render FormAlert when serverError is null", () => {
    render(
      <EditEntityRecordDialog zone={NY} {...defaultProps} serverError={null} />
    );
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
});

// ── Field validation ─────────────────────────────────────────────────

describe("EditEntityRecordDialog — field validation", () => {
  it("shows required error when clearing a required field and submitting", async () => {
    render(<EditEntityRecordDialog zone={NY} {...defaultProps} />);
    const nameField = screen.getByLabelText(/Name/);
    await userEvent.clear(nameField);
    await userEvent.click(screen.getByText("Save"));
    expect(screen.getByText("Name is required")).toBeInTheDocument();
    expect(defaultProps.onSubmit).not.toHaveBeenCalled();
  });

  it("shows JSON parse error for invalid JSON on submit", async () => {
    render(<EditEntityRecordDialog zone={NY} {...defaultProps} />);
    const metaField = screen.getByLabelText("Metadata");
    await userEvent.clear(metaField);
    fireEvent.change(metaField, { target: { value: "{bad" } });
    await userEvent.click(screen.getByText("Save"));
    expect(screen.getByText(/Invalid JSON:/)).toBeInTheDocument();
  });

  it("sets aria-invalid=true on invalid fields", async () => {
    render(<EditEntityRecordDialog zone={NY} {...defaultProps} />);
    const nameField = screen.getByLabelText(/Name/);
    await userEvent.clear(nameField);
    await userEvent.click(screen.getByText("Save"));
    expect(nameField).toHaveAttribute("aria-invalid", "true");
  });

  // #789 smoke §9.4: the focus waits for the render that sets aria-invalid.
  it("focuses the first invalid field after a click on Save", async () => {
    render(<EditEntityRecordDialog zone={NY} {...defaultProps} />);
    const nameField = screen.getByLabelText(/Name/);
    // The open's auto-focus lands on Name first, so it can't pass this.
    await waitFor(() => expect(nameField).toHaveFocus());
    await userEvent.clear(nameField);
    await userEvent.click(screen.getByText("Save"));
    await waitFor(() => expect(nameField).toHaveFocus());
  });
});

// ── Date fields (#1398) ──────────────────────────────────────────────

describe("EditEntityRecordDialog — date fields (#1398)", () => {
  const dateColumns = [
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
  ];
  const stored = { seen: "2025-02-01T14:30:00.000+00:00", due: "2025-03-10" };

  it("shows a stored date-time, and leaves it out when another field changes", async () => {
    render(
      <EditEntityRecordDialog
        zone={NY}
        {...defaultProps}
        columns={dateColumns}
        normalizedData={stored}
      />
    );
    expect(screen.getByRole("group", { name: /Seen/ })).toHaveTextContent(
      // #1407: a stored UTC instant shows in the viewer's zone.
      /01\s*Feb\s*2025\s*09\s*:\s*30\s*EST/
    );
    const due = screen.getByRole("group", { name: /Due/ });
    await userEvent.click(within(due).getByRole("spinbutton", { name: "Day" }));
    await userEvent.keyboard("12");
    await userEvent.click(screen.getByText("Save"));
    expect(defaultProps.onSubmit).toHaveBeenCalledWith({
      normalizedData: { due: "2025-03-12" },
    });
  });

  it("closes only the calendar on Escape, never the dialog", async () => {
    render(
      <EditEntityRecordDialog
        zone={NY}
        {...defaultProps}
        columns={dateColumns}
        normalizedData={stored}
      />
    );
    await userEvent.click(
      screen.getAllByRole("button", { name: /Choose date/ })[1]
    );
    await screen.findByRole("grid");
    await userEvent.keyboard("{Escape}");
    await waitFor(() =>
      expect(screen.queryByRole("grid")).not.toBeInTheDocument()
    );
    expect(defaultProps.onClose).not.toHaveBeenCalled();
  });
});
