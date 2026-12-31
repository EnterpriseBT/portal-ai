import { jest } from "@jest/globals";

const {
  render,
  screen,
  fireEvent,
  waitFor,
  pressEnter,
  expectNoAxeViolations,
} = await import("./test-utils");
const { CreateColumnDefinitionDialog } =
  await import("../components/CreateColumnDefinitionDialog.component");
const { itKeepsTheKeyFollowingTheLabel } =
  await import("./key-follows-label.util");

const defaultProps = {
  open: true,
  onClose: jest.fn(),
  onSubmit: jest.fn(),
  isPending: false,
  serverError: null,
};

describe("CreateColumnDefinitionDialog", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("should render 'New Column Definition' title", () => {
    render(<CreateColumnDefinitionDialog {...defaultProps} />);
    expect(screen.getByText("New Column Definition")).toBeInTheDocument();
  });

  it("has no axe violations when open (#793)", async () => {
    render(<CreateColumnDefinitionDialog {...defaultProps} />);
    await expectNoAxeViolations(await screen.findByRole("dialog"));
  });

  it("has no axe violations with a server error (#793)", async () => {
    render(
      <CreateColumnDefinitionDialog
        {...defaultProps}
        serverError={{ message: "Something went wrong", code: "TEST_ERROR" }}
      />
    );
    await screen.findByText(/Something went wrong/);
    await expectNoAxeViolations(await screen.findByRole("dialog"));
  });

  it("should render empty form fields with defaults", () => {
    render(<CreateColumnDefinitionDialog {...defaultProps} />);
    expect(screen.getByLabelText(/^Key/)).toHaveValue("");
    expect(screen.getByLabelText(/^Label/)).toHaveValue("");
    expect(screen.getByLabelText(/^Type/)).toHaveTextContent("string");
  });

  it("should not render content when open is false", () => {
    render(<CreateColumnDefinitionDialog {...defaultProps} open={false} />);
    expect(screen.queryByText("New Column Definition")).not.toBeInTheDocument();
  });

  it("should show key validation error when submitting empty key", async () => {
    render(<CreateColumnDefinitionDialog {...defaultProps} />);
    fireEvent.click(screen.getByRole("button", { name: "Create" }));
    await waitFor(() => {
      expect(
        screen.getByText(/Key must be lowercase alphanumeric/)
      ).toBeInTheDocument();
    });
    expect(defaultProps.onSubmit).not.toHaveBeenCalled();
  });

  it("should show key format error for invalid key", async () => {
    render(<CreateColumnDefinitionDialog {...defaultProps} />);
    fireEvent.change(screen.getByLabelText(/^Key/), {
      target: { value: "Bad Key!" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Create" }));
    await waitFor(() => {
      expect(
        screen.getByText(/Key must be lowercase alphanumeric/)
      ).toBeInTheDocument();
    });
    expect(defaultProps.onSubmit).not.toHaveBeenCalled();
  });

  it("should show label required error when submitting empty label", async () => {
    render(<CreateColumnDefinitionDialog {...defaultProps} />);
    fireEvent.change(screen.getByLabelText(/^Key/), {
      target: { value: "valid_key" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Create" }));
    await waitFor(() => {
      expect(screen.getByText("Label is required")).toBeInTheDocument();
    });
    expect(defaultProps.onSubmit).not.toHaveBeenCalled();
  });

  it("should submit with correct payload for minimal valid form", async () => {
    const onSubmit = jest.fn();
    render(
      <CreateColumnDefinitionDialog {...defaultProps} onSubmit={onSubmit} />
    );
    fireEvent.change(screen.getByLabelText(/^Key/), {
      target: { value: "customer_name" },
    });
    fireEvent.change(screen.getByLabelText(/^Label/), {
      target: { value: "Customer Name" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Create" }));
    await waitFor(() => {
      expect(onSubmit).toHaveBeenCalledWith({
        key: "customer_name",
        label: "Customer Name",
        type: "string",
        description: null,
        validationPattern: null,
        validationMessage: null,
        canonicalFormat: null,
        geoRole: null,
        scale: null,
        unitCurrency: null,
        unitBuiltin: null,
        unitOrgUnitId: null,
      });
    });
  });

  it("should submit with all optional fields populated", async () => {
    const onSubmit = jest.fn();
    render(
      <CreateColumnDefinitionDialog {...defaultProps} onSubmit={onSubmit} />
    );
    fireEvent.change(screen.getByLabelText(/^Key/), {
      target: { value: "email" },
    });
    fireEvent.change(screen.getByLabelText(/^Label/), {
      target: { value: "Email Address" },
    });
    fireEvent.change(screen.getByLabelText(/^Description/), {
      target: { value: "Primary email" },
    });
    fireEvent.change(screen.getByLabelText(/^Validation Pattern/), {
      target: { value: "^.+@.+$" },
    });
    fireEvent.change(screen.getByLabelText(/^Validation Message/), {
      target: { value: "Must be a valid email" },
    });
    // Canonical Format is now a Select dropdown
    fireEvent.mouseDown(screen.getByLabelText(/^Canonical Format/));
    fireEvent.click(screen.getByRole("option", { name: /Lowercase/ }));
    fireEvent.click(screen.getByRole("button", { name: "Create" }));
    await waitFor(() => {
      expect(onSubmit).toHaveBeenCalledWith({
        key: "email",
        label: "Email Address",
        type: "string",
        description: "Primary email",
        validationPattern: "^.+@.+$",
        validationMessage: "Must be a valid email",
        canonicalFormat: "lowercase",
        geoRole: null,
        scale: null,
        unitCurrency: null,
        unitBuiltin: null,
        unitOrgUnitId: null,
      });
    });
  });

  it("should submit form on Enter key press (form submission)", async () => {
    const onSubmit = jest.fn();
    render(
      <CreateColumnDefinitionDialog {...defaultProps} onSubmit={onSubmit} />
    );
    fireEvent.change(screen.getByLabelText(/^Key/), {
      target: { value: "test_key" },
    });
    fireEvent.change(screen.getByLabelText(/^Label/), {
      target: { value: "Test" },
    });
    await pressEnter(screen.getByLabelText(/^Key/));
    await waitFor(() => {
      expect(onSubmit).toHaveBeenCalled();
    });
  });

  it("should call onClose when Cancel is clicked", () => {
    const onClose = jest.fn();
    render(
      <CreateColumnDefinitionDialog {...defaultProps} onClose={onClose} />
    );
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onClose).toHaveBeenCalled();
  });

  it("should show 'Creating...' and disable buttons when pending", () => {
    render(<CreateColumnDefinitionDialog {...defaultProps} isPending={true} />);
    expect(screen.getByRole("button", { name: "Creating..." })).toHaveAttribute(
      "aria-disabled",
      "true"
    );
    expect(screen.getByRole("button", { name: "Cancel" })).toHaveAttribute(
      "aria-disabled",
      "true"
    );
  });

  it("should display server error message and code via FormAlert", () => {
    render(
      <CreateColumnDefinitionDialog
        {...defaultProps}
        serverError={{
          message: "Duplicate key",
          code: "COLUMN_DEFINITION_DUPLICATE_KEY",
        }}
      />
    );
    expect(screen.getByText(/Duplicate key/)).toBeInTheDocument();
    expect(
      screen.getByText(/COLUMN_DEFINITION_DUPLICATE_KEY/)
    ).toBeInTheDocument();
  });

  it("should not render FormAlert when serverError is null", () => {
    render(<CreateColumnDefinitionDialog {...defaultProps} />);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("should have role='alert' on FormAlert when server error is present", () => {
    render(
      <CreateColumnDefinitionDialog
        {...defaultProps}
        serverError={{ message: "Oops", code: "ERR" }}
      />
    );
    expect(screen.getByRole("alert")).toBeInTheDocument();
  });

  it("should show field error on blur for key field", async () => {
    render(<CreateColumnDefinitionDialog {...defaultProps} />);
    const keyField = screen.getByLabelText(/^Key/);
    fireEvent.focus(keyField);
    fireEvent.blur(keyField);
    await waitFor(() => {
      expect(
        screen.getByText(/Key must be lowercase alphanumeric/)
      ).toBeInTheDocument();
    });
  });

  it("should show field error on blur for label field", async () => {
    render(<CreateColumnDefinitionDialog {...defaultProps} />);
    const labelField = screen.getByLabelText(/^Label/);
    fireEvent.focus(labelField);
    fireEvent.blur(labelField);
    await waitFor(() => {
      expect(screen.getByText("Label is required")).toBeInTheDocument();
    });
  });

  it("should set aria-invalid on key field when validation fails", async () => {
    render(<CreateColumnDefinitionDialog {...defaultProps} />);
    fireEvent.click(screen.getByRole("button", { name: "Create" }));
    await waitFor(() => {
      expect(screen.getByLabelText(/^Key/)).toHaveAttribute(
        "aria-invalid",
        "true"
      );
    });
  });

  it("should set aria-invalid on label field when validation fails", async () => {
    render(<CreateColumnDefinitionDialog {...defaultProps} />);
    fireEvent.click(screen.getByRole("button", { name: "Create" }));
    await waitFor(() => {
      expect(screen.getByLabelText(/^Label/)).toHaveAttribute(
        "aria-invalid",
        "true"
      );
    });
  });

  it("should have required attribute on key and label fields", () => {
    render(<CreateColumnDefinitionDialog {...defaultProps} />);
    expect(screen.getByLabelText(/^Key/)).toBeRequired();
    expect(screen.getByLabelText(/^Label/)).toBeRequired();
  });

  it("should auto-link aria-describedby to helper text via MUI", async () => {
    render(<CreateColumnDefinitionDialog {...defaultProps} />);
    const keyInput = screen.getByLabelText(/^Key/);
    // Key field always has helper text ("e.g. customer_name"), so aria-describedby should be set
    expect(keyInput).toHaveAttribute("aria-describedby");
  });

  it("should render new fields: Validation Pattern, Validation Message, Canonical Format", () => {
    render(<CreateColumnDefinitionDialog {...defaultProps} />);
    expect(screen.getByLabelText(/^Validation Pattern/)).toBeInTheDocument();
    expect(screen.getByLabelText(/^Validation Message/)).toBeInTheDocument();
    expect(screen.getByLabelText(/^Canonical Format/)).toBeInTheDocument();
  });

  it("should NOT render removed fields: Required, Default Value, Format, Enum Values", () => {
    render(<CreateColumnDefinitionDialog {...defaultProps} />);
    expect(screen.queryByLabelText(/^Required/)).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/^Default Value/)).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/^Format$/)).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/^Enum Values/)).not.toBeInTheDocument();
  });

  it("should not include 'currency' in type select options", () => {
    render(<CreateColumnDefinitionDialog {...defaultProps} />);
    fireEvent.mouseDown(screen.getByLabelText(/^Type/));
    expect(
      screen.queryByRole("option", { name: "currency" })
    ).not.toBeInTheDocument();
  });

  it("should render Validation Preset dropdown", () => {
    render(<CreateColumnDefinitionDialog {...defaultProps} />);
    expect(screen.getByLabelText(/^Validation Preset/)).toBeInTheDocument();
  });

  it("should auto-populate validation fields when Email preset is selected", async () => {
    render(<CreateColumnDefinitionDialog {...defaultProps} />);
    fireEvent.mouseDown(screen.getByLabelText(/^Validation Preset/));
    fireEvent.click(screen.getByRole("option", { name: "Email" }));
    await waitFor(() => {
      expect(screen.getByLabelText(/^Validation Pattern/)).toHaveValue(
        "^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$"
      );
      expect(screen.getByLabelText(/^Validation Message/)).toHaveValue(
        "Must be a valid email address"
      );
    });
  });

  it("should auto-populate validation fields when URL preset is selected", async () => {
    render(<CreateColumnDefinitionDialog {...defaultProps} />);
    fireEvent.mouseDown(screen.getByLabelText(/^Validation Preset/));
    fireEvent.click(screen.getByRole("option", { name: "URL" }));
    await waitFor(() => {
      expect(screen.getByLabelText(/^Validation Pattern/)).toHaveValue(
        "^https?://.*"
      );
      expect(screen.getByLabelText(/^Validation Message/)).toHaveValue(
        "Must be a valid URL"
      );
    });
  });

  it("should auto-populate validation fields when UUID preset is selected", async () => {
    render(<CreateColumnDefinitionDialog {...defaultProps} />);
    fireEvent.mouseDown(screen.getByLabelText(/^Validation Preset/));
    fireEvent.click(screen.getByRole("option", { name: "UUID" }));
    await waitFor(() => {
      expect(screen.getByLabelText(/^Validation Pattern/)).toHaveValue(
        "^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$"
      );
      expect(screen.getByLabelText(/^Validation Message/)).toHaveValue(
        "Must be a valid UUID"
      );
    });
  });

  it("should allow manual editing of validation fields after preset selection", async () => {
    render(<CreateColumnDefinitionDialog {...defaultProps} />);
    fireEvent.mouseDown(screen.getByLabelText(/^Validation Preset/));
    fireEvent.click(screen.getByRole("option", { name: "Email" }));
    await waitFor(() => {
      expect(screen.getByLabelText(/^Validation Pattern/)).toHaveValue(
        "^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$"
      );
    });
    fireEvent.change(screen.getByLabelText(/^Validation Pattern/), {
      target: { value: "^custom@.*$" },
    });
    expect(screen.getByLabelText(/^Validation Pattern/)).toHaveValue(
      "^custom@.*$"
    );
  });

  it("should disable validation fields when type does not support validation", async () => {
    render(<CreateColumnDefinitionDialog {...defaultProps} />);
    // Change type to boolean (validation not supported)
    fireEvent.mouseDown(screen.getByLabelText(/^Type/));
    fireEvent.click(screen.getByRole("option", { name: "boolean" }));
    await waitFor(() => {
      expect(screen.getByLabelText(/^Validation Preset/)).toHaveAttribute(
        "aria-disabled",
        "true"
      );
      expect(screen.getByLabelText(/^Validation Pattern/)).toBeDisabled();
      expect(screen.getByLabelText(/^Validation Message/)).toBeDisabled();
    });
  });

  it("should disable canonical format when type does not support it", async () => {
    render(<CreateColumnDefinitionDialog {...defaultProps} />);
    // Change type to boolean (no canonical format)
    fireEvent.mouseDown(screen.getByLabelText(/^Type/));
    fireEvent.click(screen.getByRole("option", { name: "boolean" }));
    await waitFor(() => {
      expect(screen.getByLabelText(/^Canonical Format/)).toHaveAttribute(
        "aria-disabled",
        "true"
      );
    });
  });

  // #1349 — a number column's display follows its decimal places and unit,
  // so it has no canonical format.
  it("shows decimal places and a unit in place of a canonical format for number (#1349)", async () => {
    render(<CreateColumnDefinitionDialog {...defaultProps} />);
    fireEvent.mouseDown(screen.getByLabelText(/^Type/));
    fireEvent.click(screen.getByRole("option", { name: "number" }));
    await waitFor(() => {
      expect(
        screen.getByRole("combobox", { name: "Decimal places" })
      ).toBeInTheDocument();
    });
    expect(
      screen.queryByLabelText(/^Canonical Format/)
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("combobox", { name: "Currency" })
    ).toBeInTheDocument();
    // Without the page's wiring there's no way to add a unit.
    expect(
      screen.queryByRole("button", { name: "Add unit" })
    ).not.toBeInTheDocument();
    await expectNoAxeViolations(await screen.findByRole("dialog"));
  });

  it("sends a number column's places and unit, and none for other types (#1349)", async () => {
    const onSubmit = jest.fn();
    render(
      <CreateColumnDefinitionDialog
        {...defaultProps}
        onSubmit={onSubmit}
        renderNumberSettings={(settings) => (
          <button
            type="button"
            onClick={() => {
              settings.onScaleChange(2);
              settings.onUnitChange({
                currency: "USD",
                builtin: "sqft",
                orgUnitId: null,
              });
            }}
          >
            Set rent per square foot
          </button>
        )}
      />
    );
    fireEvent.change(screen.getByLabelText(/^Key/), {
      target: { value: "rent" },
    });
    fireEvent.change(screen.getByLabelText(/^Label/), {
      target: { value: "Rent" },
    });
    fireEvent.mouseDown(screen.getByLabelText(/^Type/));
    fireEvent.click(screen.getByRole("option", { name: "number" }));
    fireEvent.click(
      await screen.findByRole("button", { name: "Set rent per square foot" })
    );
    fireEvent.click(screen.getByRole("button", { name: "Create" }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(onSubmit.mock.calls[0][0]).toMatchObject({
      type: "number",
      scale: 2,
      unitCurrency: "USD",
      unitBuiltin: "sqft",
      unitOrgUnitId: null,
      canonicalFormat: null,
    });
  });

  // #414 — geometry had no TYPE_FIELD_CONFIG entry, so it fell through to
  // DEFAULT_TYPE_CONFIG and offered a regex validation pattern and the *string*
  // canonical-format list on a PostGIS column. (There is no Format field in
  // this dialog at all — see the "removed fields" test above.)
  it("should offer no validation or canonical format for geometry", async () => {
    render(<CreateColumnDefinitionDialog {...defaultProps} />);
    fireEvent.mouseDown(screen.getByLabelText(/^Type/));
    fireEvent.click(screen.getByRole("option", { name: "geometry" }));

    await waitFor(() => {
      expect(screen.getByLabelText(/^Canonical Format/)).toHaveAttribute(
        "aria-disabled",
        "true"
      );
      expect(screen.getByLabelText(/^Validation Preset/)).toHaveAttribute(
        "aria-disabled",
        "true"
      );
      expect(screen.getByLabelText(/^Validation Pattern/)).toBeDisabled();
      expect(screen.getByLabelText(/^Validation Message/)).toBeDisabled();
    });
  });

  // #414 — the type dropdown derives from ColumnDataTypeEnum, so geometry is
  // offerable; before this it was offerable *and* misconfigured.
  it("should offer geometry in the type select", () => {
    render(<CreateColumnDefinitionDialog {...defaultProps} />);
    fireEvent.mouseDown(screen.getByLabelText(/^Type/));
    expect(
      screen.getByRole("option", { name: "geometry" })
    ).toBeInTheDocument();
  });

  it("should show 'Not applicable' helper text for disabled validation fields", async () => {
    render(<CreateColumnDefinitionDialog {...defaultProps} />);
    fireEvent.mouseDown(screen.getByLabelText(/^Type/));
    fireEvent.click(screen.getByRole("option", { name: "boolean" }));
    await waitFor(() => {
      expect(
        screen.getAllByText(/Not applicable for this column type/).length
      ).toBeGreaterThanOrEqual(1);
    });
  });

  it("should show error for invalid regex in validation pattern", async () => {
    render(<CreateColumnDefinitionDialog {...defaultProps} />);
    fireEvent.change(screen.getByLabelText(/^Key/), {
      target: { value: "test_key" },
    });
    fireEvent.change(screen.getByLabelText(/^Label/), {
      target: { value: "Test" },
    });
    fireEvent.change(screen.getByLabelText(/^Validation Pattern/), {
      target: { value: "[invalid(" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Create" }));
    await waitFor(() => {
      expect(
        screen.getByText("Invalid regular expression")
      ).toBeInTheDocument();
    });
    expect(defaultProps.onSubmit).not.toHaveBeenCalled();
  });

  it("should clear validation fields when switching to a type that does not support validation", async () => {
    render(<CreateColumnDefinitionDialog {...defaultProps} />);
    // Set validation fields first (type=string supports validation)
    fireEvent.mouseDown(screen.getByLabelText(/^Validation Preset/));
    fireEvent.click(screen.getByRole("option", { name: "Email" }));
    await waitFor(() => {
      expect(screen.getByLabelText(/^Validation Pattern/)).toHaveValue(
        "^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$"
      );
    });
    // Switch to boolean — should clear validation fields
    fireEvent.mouseDown(screen.getByLabelText(/^Type/));
    fireEvent.click(screen.getByRole("option", { name: "boolean" }));
    await waitFor(() => {
      expect(screen.getByLabelText(/^Validation Pattern/)).toHaveValue("");
      expect(screen.getByLabelText(/^Validation Message/)).toHaveValue("");
    });
  });

  it("should clear validation fields when None preset is selected", async () => {
    render(<CreateColumnDefinitionDialog {...defaultProps} />);
    fireEvent.mouseDown(screen.getByLabelText(/^Validation Preset/));
    fireEvent.click(screen.getByRole("option", { name: "Email" }));
    await waitFor(() => {
      expect(screen.getByLabelText(/^Validation Pattern/)).toHaveValue(
        "^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$"
      );
    });
    // Select None — use getAllByLabelText since MUI may render multiple matching nodes when listbox is open
    fireEvent.mouseDown(screen.getAllByLabelText(/^Validation Preset/)[0]);
    fireEvent.click(screen.getByRole("option", { name: "None" }));
    await waitFor(() => {
      expect(screen.getByLabelText(/^Validation Pattern/)).toHaveValue("");
      expect(screen.getByLabelText(/^Validation Message/)).toHaveValue("");
    });
  });
});

// #801: the shared length limits, shown inline like any other field error.
describe("CreateColumnDefinitionDialog — length limits (#801)", () => {
  it("shows the key and label limits on submit and doesn't submit", async () => {
    render(<CreateColumnDefinitionDialog {...defaultProps} />);
    const key = screen.getByLabelText(/^Key/);
    const label = screen.getByLabelText(/^Label/);
    fireEvent.change(key, { target: { value: "k".repeat(59) } });
    fireEvent.change(label, { target: { value: "a".repeat(121) } });
    fireEvent.click(screen.getByRole("button", { name: "Create" }));
    expect(
      await screen.findByText("Key must be 58 characters or fewer")
    ).toBeInTheDocument();
    expect(
      screen.getByText("Label must be 120 characters or fewer")
    ).toBeInTheDocument();
    expect(key).toHaveAttribute("aria-invalid", "true");
    expect(defaultProps.onSubmit).not.toHaveBeenCalled();
  });
});

describe("CreateColumnDefinitionDialog — key follows label (#1481)", () => {
  itKeepsTheKeyFollowingTheLabel({
    renderOpen: () => {
      const { rerender } = render(
        <CreateColumnDefinitionDialog {...defaultProps} />
      );
      return (open) =>
        rerender(
          <CreateColumnDefinitionDialog {...defaultProps} open={open} />
        );
    },
    label: () => screen.getByLabelText(/^Label/),
    key: () => screen.getByLabelText(/^Key/),
  });
});
