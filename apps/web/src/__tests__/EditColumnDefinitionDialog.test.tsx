import { jest } from "@jest/globals";
import { ColumnDataTypeEnum } from "@portalai/core/models";
import type { ColumnDefinition } from "@portalai/core/models";

const {
  render,
  screen,
  fireEvent,
  waitFor,
  pressEnter,
  expectNoAxeViolations,
} = await import("./test-utils");
const { EditColumnDefinitionDialog } =
  await import("../components/EditColumnDefinitionDialog.component");

const makeColumnDefinition = (
  overrides: Partial<ColumnDefinition> = {}
): ColumnDefinition => ({
  id: "cd-1",
  organizationId: "org-1",
  key: "first_name",
  label: "First Name",
  type: "string",
  description: null,
  validationPattern: null,
  validationMessage: null,
  canonicalFormat: null,
  system: false,
  geoRole: null,
  scale: null,
  unitCurrency: null,
  unitBuiltin: null,
  unitOrgUnitId: null,
  created: 1735689600000,
  createdBy: "user-1",
  updated: null,
  updatedBy: null,
  deleted: null,
  deletedBy: null,
  ...overrides,
});

const defaultProps = {
  open: true,
  onClose: jest.fn(),
  onSubmit: jest.fn(),
  columnDefinition: makeColumnDefinition(),
  isPending: false,
  serverError: null,
  warnings: [] as string[],
};

describe("EditColumnDefinitionDialog", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  // ── Rendering ──────────────────────────────────────────────────────

  it("should render 'Edit Column Definition' title when open", () => {
    render(<EditColumnDefinitionDialog {...defaultProps} />);
    expect(screen.getByText("Edit Column Definition")).toBeInTheDocument();
  });

  it("has no axe violations when open (#793)", async () => {
    render(<EditColumnDefinitionDialog {...defaultProps} />);
    await expectNoAxeViolations(await screen.findByRole("dialog"));
  });

  it("has no axe violations with a server error (#793)", async () => {
    render(
      <EditColumnDefinitionDialog
        {...defaultProps}
        serverError={{ message: "Something went wrong", code: "TEST_ERROR" }}
      />
    );
    await screen.findByText(/Something went wrong/);
    await expectNoAxeViolations(await screen.findByRole("dialog"));
  });

  it("should not render when open is false", () => {
    render(<EditColumnDefinitionDialog {...defaultProps} open={false} />);
    expect(
      screen.queryByText("Edit Column Definition")
    ).not.toBeInTheDocument();
  });

  it("should pre-fill form with column definition values", () => {
    const cd = makeColumnDefinition({
      label: "Email",
      type: "string",
      description: "Primary email",
      validationPattern: "^.+@.+$",
      validationMessage: "Must be valid",
      canonicalFormat: "lowercase",
    });
    render(
      <EditColumnDefinitionDialog {...defaultProps} columnDefinition={cd} />
    );
    expect(screen.getByLabelText(/^Label/)).toHaveValue("Email");
    expect(screen.getByLabelText(/^Description/)).toHaveValue("Primary email");
    expect(screen.getByLabelText(/^Validation Pattern/)).toHaveValue("^.+@.+$");
    expect(screen.getByLabelText(/^Validation Message/)).toHaveValue(
      "Must be valid"
    );
    // Canonical Format is a Select — check the displayed text content
    expect(screen.getByLabelText(/^Canonical Format/)).toHaveTextContent(
      /Lowercase/
    );
  });

  it("should show Key as a disabled field", () => {
    render(<EditColumnDefinitionDialog {...defaultProps} />);
    expect(screen.getByDisplayValue("first_name")).toBeDisabled();
  });

  it("should render Validation Pattern, Validation Message, Canonical Format fields", () => {
    render(<EditColumnDefinitionDialog {...defaultProps} />);
    expect(screen.getByLabelText(/^Validation Pattern/)).toBeInTheDocument();
    expect(screen.getByLabelText(/^Validation Message/)).toBeInTheDocument();
    expect(screen.getByLabelText(/^Canonical Format/)).toBeInTheDocument();
  });

  it("should NOT render Required, Default Value, Format, Enum Values fields", () => {
    render(<EditColumnDefinitionDialog {...defaultProps} />);
    expect(screen.queryByLabelText(/^Required/)).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/^Default Value/)).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/^Format$/)).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/^Enum Values/)).not.toBeInTheDocument();
  });

  it("should not include 'currency' in type select options", () => {
    render(<EditColumnDefinitionDialog {...defaultProps} />);
    fireEvent.mouseDown(screen.getByLabelText(/^Type/));
    expect(
      screen.queryByRole("option", { name: "currency" })
    ).not.toBeInTheDocument();
  });

  // #414: ALL_TYPES derives from ColumnDataTypeEnum instead of being a literal
  // copy of it, so a type added to the enum cannot go missing from this list.
  it("offers every column data type in the enum", () => {
    render(<EditColumnDefinitionDialog {...defaultProps} />);
    fireEvent.mouseDown(screen.getByLabelText(/^Type/));

    // Compare the whole option set — a per-type regex would conflate
    // date/datetime and reference/reference-array. The option for the
    // definition's current type carries a "current" chip; strip it so the
    // comparison stays an exact match rather than a prefix one.
    const offered = screen
      .getAllByRole("option")
      .map((o) => o.textContent?.trim().replace(/current$/, ""));

    for (const type of ColumnDataTypeEnum.options) {
      expect(offered).toContain(type);
    }
  });

  it("should disable types not in ALLOWED_TYPE_TRANSITIONS", () => {
    render(<EditColumnDefinitionDialog {...defaultProps} />);
    fireEvent.mouseDown(screen.getByLabelText(/^Type/));
    // string -> enum is allowed
    const enumOption = screen.getByRole("option", { name: /enum/ });
    expect(enumOption).not.toHaveAttribute("aria-disabled", "true");
    // string -> number is not allowed
    const numberOption = screen.getByRole("option", { name: /^number/ });
    expect(numberOption).toHaveAttribute("aria-disabled", "true");
  });

  it("offers the json → geometry transition (#316)", () => {
    render(
      <EditColumnDefinitionDialog
        {...defaultProps}
        columnDefinition={makeColumnDefinition({
          key: "boundary",
          type: "json",
        })}
      />
    );
    fireEvent.mouseDown(screen.getByLabelText(/^Type/));
    // json -> geometry is allowed
    const geometryOption = screen.getByRole("option", { name: /geometry/ });
    expect(geometryOption).not.toHaveAttribute("aria-disabled", "true");
    // json -> string is not allowed
    const stringOption = screen.getByRole("option", { name: /^string/ });
    expect(stringOption).toHaveAttribute("aria-disabled", "true");
  });

  // ── Submit payload ─────────────────────────────────────────────────

  it("should submit only changed fields", async () => {
    const onSubmit = jest.fn();
    render(
      <EditColumnDefinitionDialog {...defaultProps} onSubmit={onSubmit} />
    );
    fireEvent.change(screen.getByLabelText(/^Label/), {
      target: { value: "Updated Name" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => {
      expect(onSubmit).toHaveBeenCalledWith({ label: "Updated Name" });
    });
  });

  it("should call onClose without onSubmit when no changes are made", async () => {
    const onClose = jest.fn();
    const onSubmit = jest.fn();
    render(
      <EditColumnDefinitionDialog
        {...defaultProps}
        onClose={onClose}
        onSubmit={onSubmit}
      />
    );
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => {
      expect(onClose).toHaveBeenCalled();
    });
    expect(onSubmit).not.toHaveBeenCalled();
  });

  // ── Revalidation confirmation ──────────────────────────────────────

  it("should show revalidation warning when validationPattern is changed", async () => {
    const onSubmit = jest.fn();
    render(
      <EditColumnDefinitionDialog {...defaultProps} onSubmit={onSubmit} />
    );
    fireEvent.change(screen.getByLabelText(/^Validation Pattern/), {
      target: { value: "^.+@.+$" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => {
      expect(screen.getByText(/trigger re-validation/)).toBeInTheDocument();
    });
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("should show revalidation warning when canonicalFormat is changed", async () => {
    const onSubmit = jest.fn();
    render(
      <EditColumnDefinitionDialog {...defaultProps} onSubmit={onSubmit} />
    );
    // Canonical Format is a Select dropdown
    fireEvent.mouseDown(screen.getByLabelText(/^Canonical Format/));
    fireEvent.click(screen.getByRole("option", { name: /Lowercase/ }));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => {
      expect(screen.getByText(/trigger re-validation/)).toBeInTheDocument();
    });
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("should NOT show revalidation warning when only label is changed", async () => {
    const onSubmit = jest.fn();
    render(
      <EditColumnDefinitionDialog {...defaultProps} onSubmit={onSubmit} />
    );
    fireEvent.change(screen.getByLabelText(/^Label/), {
      target: { value: "New Label" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => {
      expect(onSubmit).toHaveBeenCalledWith({ label: "New Label" });
    });
    expect(screen.queryByText(/trigger re-validation/)).not.toBeInTheDocument();
  });

  it("should call onSubmit when Confirm & Save is clicked after revalidation warning", async () => {
    const onSubmit = jest.fn();
    render(
      <EditColumnDefinitionDialog {...defaultProps} onSubmit={onSubmit} />
    );
    fireEvent.change(screen.getByLabelText(/^Validation Pattern/), {
      target: { value: "^test$" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => {
      expect(screen.getByText(/trigger re-validation/)).toBeInTheDocument();
    });
    fireEvent.click(screen.getByRole("button", { name: /Confirm/ }));
    await waitFor(() => {
      expect(onSubmit).toHaveBeenCalledWith({ validationPattern: "^test$" });
    });
  });

  // #689 (audit row 23): Confirm & Save submits once and retires itself
  // in the same handler, so a double click can't submit twice. (It can't be
  // reached mid-save either: Save is disabled and Enter blocked while pending.)
  it("submits once on a double click of Confirm & Save", async () => {
    const onSubmit = jest.fn();
    render(
      <EditColumnDefinitionDialog {...defaultProps} onSubmit={onSubmit} />
    );
    fireEvent.change(screen.getByLabelText(/^Validation Pattern/), {
      target: { value: "^test$" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    const confirm = await screen.findByRole("button", { name: /Confirm/ });
    fireEvent.click(confirm);
    fireEvent.click(confirm);
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("button", { name: /Confirm/ })).toBeNull();
  });

  // ── Standard dialog behavior ───────────────────────────────────────

  it("should call onClose when Cancel is clicked", () => {
    const onClose = jest.fn();
    render(<EditColumnDefinitionDialog {...defaultProps} onClose={onClose} />);
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onClose).toHaveBeenCalled();
  });

  it("should show 'Saving...' and disable buttons when isPending", () => {
    render(<EditColumnDefinitionDialog {...defaultProps} isPending={true} />);
    expect(screen.getByRole("button", { name: "Saving..." })).toHaveAttribute(
      "aria-disabled",
      "true"
    );
    expect(screen.getByRole("button", { name: "Cancel" })).toHaveAttribute(
      "aria-disabled",
      "true"
    );
  });

  it("should render FormAlert when serverError is provided", () => {
    render(
      <EditColumnDefinitionDialog
        {...defaultProps}
        serverError={{ message: "Duplicate key", code: "CD_DUPLICATE" }}
      />
    );
    expect(screen.getByText(/Duplicate key/)).toBeInTheDocument();
    expect(screen.getByText(/CD_DUPLICATE/)).toBeInTheDocument();
  });

  it("should not render FormAlert when serverError is null", () => {
    render(<EditColumnDefinitionDialog {...defaultProps} />);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("should show warnings when warnings array is non-empty", () => {
    render(
      <EditColumnDefinitionDialog
        {...defaultProps}
        warnings={["Enum value 'foo' removed from 3 records"]}
      />
    );
    expect(screen.getByText(/Enum value 'foo' removed/)).toBeInTheDocument();
  });

  it("should submit form on Enter key press", async () => {
    const onClose = jest.fn();
    render(<EditColumnDefinitionDialog {...defaultProps} onClose={onClose} />);
    // No changes — Enter should call onClose. In Label: the Key field is
    // disabled, so no one can press Enter there.
    await pressEnter(screen.getByLabelText(/^Label/));
    await waitFor(() => {
      expect(onClose).toHaveBeenCalled();
    });
  });

  it("should set aria-invalid on label field when validation fails", async () => {
    render(<EditColumnDefinitionDialog {...defaultProps} />);
    fireEvent.change(screen.getByLabelText(/^Label/), {
      target: { value: "" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => {
      expect(screen.getByLabelText(/^Label/)).toHaveAttribute(
        "aria-invalid",
        "true"
      );
    });
  });

  it("should have required attribute on label field", () => {
    render(<EditColumnDefinitionDialog {...defaultProps} />);
    expect(screen.getByLabelText(/^Label/)).toBeRequired();
  });

  // ── Type-aware field behavior ───────────────────────────────────────

  it("should disable validation fields when type does not support validation", () => {
    const cd = makeColumnDefinition({ type: "boolean" });
    render(
      <EditColumnDefinitionDialog {...defaultProps} columnDefinition={cd} />
    );
    expect(screen.getByLabelText(/^Validation Preset/)).toHaveAttribute(
      "aria-disabled",
      "true"
    );
    expect(screen.getByLabelText(/^Validation Pattern/)).toBeDisabled();
    expect(screen.getByLabelText(/^Validation Message/)).toBeDisabled();
  });

  it("should disable canonical format when type does not support it", () => {
    const cd = makeColumnDefinition({ type: "boolean" });
    render(
      <EditColumnDefinitionDialog {...defaultProps} columnDefinition={cd} />
    );
    expect(screen.getByLabelText(/^Canonical Format/)).toHaveAttribute(
      "aria-disabled",
      "true"
    );
  });

  it("should show 'Not applicable' helper text for disabled fields", () => {
    const cd = makeColumnDefinition({ type: "boolean" });
    render(
      <EditColumnDefinitionDialog {...defaultProps} columnDefinition={cd} />
    );
    expect(
      screen.getAllByText(/Not applicable for this column type/).length
    ).toBeGreaterThanOrEqual(1);
  });

  it("should show error for invalid regex in validation pattern", async () => {
    const onSubmit = jest.fn();
    render(
      <EditColumnDefinitionDialog {...defaultProps} onSubmit={onSubmit} />
    );
    fireEvent.change(screen.getByLabelText(/^Validation Pattern/), {
      target: { value: "[invalid(" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => {
      expect(
        screen.getByText("Invalid regular expression")
      ).toBeInTheDocument();
    });
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("should set aria-invalid on validation pattern field for invalid regex", async () => {
    render(<EditColumnDefinitionDialog {...defaultProps} />);
    fireEvent.change(screen.getByLabelText(/^Validation Pattern/), {
      target: { value: "[invalid(" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => {
      expect(screen.getByLabelText(/^Validation Pattern/)).toHaveAttribute(
        "aria-invalid",
        "true"
      );
    });
  });

  it("should render Validation Preset dropdown", () => {
    render(<EditColumnDefinitionDialog {...defaultProps} />);
    expect(screen.getByLabelText(/^Validation Preset/)).toBeInTheDocument();
  });

  it("should auto-populate validation fields when preset is selected", async () => {
    render(<EditColumnDefinitionDialog {...defaultProps} />);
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
});

// #801 adversarial §6.1: a value saved before the limit doesn't block the
// dialog. Only a value the user edits is held to it.
describe("EditColumnDefinitionDialog — a label saved before the limit (#801)", () => {
  it("saves a description change on a column definition with a legacy label", async () => {
    const onSubmit = jest.fn();
    render(
      <EditColumnDefinitionDialog
        {...defaultProps}
        columnDefinition={makeColumnDefinition({ label: "L".repeat(500) })}
        onSubmit={onSubmit}
      />
    );
    fireEvent.change(screen.getByLabelText(/^Description/), {
      target: { value: "Given name" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(onSubmit).toHaveBeenCalledWith({ description: "Given name" })
    );
    expect(
      screen.queryByText("Label must be 120 characters or fewer")
    ).not.toBeInTheDocument();
  });
});

// #1053: the form seeds its fields once but compared them with the live
// definition. After the page refetched behind the open dialog, a field
// another editor had changed read as this editor's edit, and a save of
// anything else put the old value back.
describe("EditColumnDefinitionDialog — another editor's changes while open (#1053)", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  const opened = makeColumnDefinition({
    description: "Given name",
    validationPattern: "^[A-Z]",
    validationMessage: "Start with a capital",
  });

  /**
   * Open on `opened`, let the page refetch `after` behind the dialog, run
   * this editor's `edit` and save. A refetch reaches the open dialog as a
   * new `columnDefinition` prop.
   */
  const saveAfterRefetch = (
    after: ColumnDefinition,
    edit: () => void = () => {}
  ) => {
    const onSubmit = jest.fn();
    const onClose = jest.fn();
    const props = { ...defaultProps, onSubmit, onClose };
    const { rerender } = render(
      <EditColumnDefinitionDialog {...props} columnDefinition={opened} />
    );
    rerender(
      <EditColumnDefinitionDialog {...props} columnDefinition={after} />
    );
    edit();
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    return { onSubmit, onClose };
  };

  const setLabel = (to: string) =>
    fireEvent.change(screen.getByLabelText(/^Label/), {
      target: { value: to },
    });

  it("doesn't put back a label another editor changed", async () => {
    const { onSubmit } = saveAfterRefetch(
      { ...opened, label: "Forename" },
      () =>
        fireEvent.change(screen.getByLabelText(/^Description/), {
          target: { value: "Mine" },
        })
    );
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(onSubmit).toHaveBeenCalledWith({ description: "Mine" });
  });

  it("doesn't put back a description or type another editor changed", async () => {
    const { onSubmit } = saveAfterRefetch(
      { ...opened, description: "Theirs", type: "enum" },
      () => setLabel("Mine")
    );
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(onSubmit).toHaveBeenCalledWith({ label: "Mine" });
  });

  it("doesn't put back validation another editor changed, or ask to revalidate for it", async () => {
    const { onSubmit } = saveAfterRefetch(
      {
        ...opened,
        validationPattern: "^[a-z]",
        validationMessage: "Start lowercase",
        canonicalFormat: "lowercase",
      },
      () => setLabel("Mine")
    );
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(onSubmit).toHaveBeenCalledWith({ label: "Mine" });
    expect(screen.queryByText(/trigger re-validation/)).not.toBeInTheDocument();
  });

  it("sends nothing when this editor changed nothing", async () => {
    const { onSubmit, onClose } = saveAfterRefetch({
      ...opened,
      label: "Forename",
      description: "Theirs",
    });
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(onSubmit).not.toHaveBeenCalled();
  });

  // ── #1349: number settings ─────────────────────────────────────────

  describe("number columns (#1349)", () => {
    const amount = makeColumnDefinition({
      key: "amount",
      label: "Amount",
      type: "number",
      scale: 2,
      unitCurrency: "USD",
    });

    const settingsButton =
      (scale: number | null, builtin: string | null) =>
      (settings: {
        onScaleChange: (s: number | null) => void;
        onUnitChange: (u: {
          currency: string | null;
          builtin: string | null;
          orgUnitId: string | null;
        }) => void;
      }) => (
        <button
          type="button"
          onClick={() => {
            settings.onScaleChange(scale);
            settings.onUnitChange({
              currency: "USD",
              builtin,
              orgUnitId: null,
            });
          }}
        >
          Change number settings
        </button>
      );

    it("shows decimal places and a unit, not a canonical format", async () => {
      render(
        <EditColumnDefinitionDialog
          {...defaultProps}
          columnDefinition={amount}
        />
      );
      expect(
        screen.getByRole("combobox", { name: "Decimal places" })
      ).toBeInTheDocument();
      expect(
        screen.queryByLabelText(/^Canonical Format/)
      ).not.toBeInTheDocument();
      await expectNoAxeViolations(await screen.findByRole("dialog"));
    });

    it("asks before a unit change, naming both units and what uses the column", async () => {
      const onSubmit = jest.fn();
      render(
        <EditColumnDefinitionDialog
          {...defaultProps}
          columnDefinition={amount}
          onSubmit={onSubmit}
          usage={{ entities: 3, records: 1200 }}
          renderNumberSettings={settingsButton(2, "sqft")}
        />
      );
      fireEvent.click(
        screen.getByRole("button", { name: "Change number settings" })
      );
      fireEvent.click(screen.getByRole("button", { name: "Save" }));
      expect(onSubmit).not.toHaveBeenCalled();
      expect(screen.getByText(/everywhere it.s used/)).toBeInTheDocument();
      expect(screen.getByText(/^Unit: USD → USD \/ /)).toBeInTheDocument();
      expect(
        screen.getByText(/used by 3 entities with 1,200 records/)
      ).toBeInTheDocument();
      expect(screen.queryByText(/^Decimal places:/)).toBeNull();
      await expectNoAxeViolations(await screen.findByRole("dialog"));
      fireEvent.click(screen.getByRole("button", { name: "Confirm & Save" }));
      await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
      expect(onSubmit.mock.calls[0][0]).toEqual({
        unitCurrency: "USD",
        unitBuiltin: "sqft",
        unitOrgUnitId: null,
      });
    });

    it("asks before a scale change, which re-checks stored values", async () => {
      const onSubmit = jest.fn();
      render(
        <EditColumnDefinitionDialog
          {...defaultProps}
          columnDefinition={amount}
          onSubmit={onSubmit}
          renderNumberSettings={settingsButton(4, null)}
        />
      );
      fireEvent.click(
        screen.getByRole("button", { name: "Change number settings" })
      );
      fireEvent.click(screen.getByRole("button", { name: "Save" }));
      expect(onSubmit).not.toHaveBeenCalled();
      expect(
        screen.getByText(/^Decimal places: 2 places → 4 places/)
      ).toBeInTheDocument();
      expect(
        screen.getByText(/Counting what uses this column/)
      ).toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: "Confirm & Save" }));
      expect(onSubmit).toHaveBeenCalledWith({ scale: 4 });
    });

    it("saves a column nothing maps yet without asking", () => {
      const onSubmit = jest.fn();
      render(
        <EditColumnDefinitionDialog
          {...defaultProps}
          columnDefinition={amount}
          onSubmit={onSubmit}
          usage={{ entities: 0, records: 0 }}
          renderNumberSettings={settingsButton(4, "sqft")}
        />
      );
      fireEvent.click(
        screen.getByRole("button", { name: "Change number settings" })
      );
      fireEvent.click(screen.getByRole("button", { name: "Save" }));
      expect(screen.queryByText(/everywhere it.s used/)).toBeNull();
      expect(onSubmit).toHaveBeenCalledWith({
        scale: 4,
        unitCurrency: "USD",
        unitBuiltin: "sqft",
        unitOrgUnitId: null,
      });
    });

    it("sends nothing for an unchanged number column", () => {
      const onSubmit = jest.fn();
      const onClose = jest.fn();
      render(
        <EditColumnDefinitionDialog
          {...defaultProps}
          columnDefinition={amount}
          onSubmit={onSubmit}
          onClose={onClose}
        />
      );
      fireEvent.click(screen.getByRole("button", { name: "Save" }));
      expect(onSubmit).not.toHaveBeenCalled();
      expect(onClose).toHaveBeenCalled();
    });
  });
});
