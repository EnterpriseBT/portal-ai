import { jest } from "@jest/globals";

const {
  render,
  screen,
  fireEvent,
  waitFor,
  pressEnter,
  expectNoAxeViolations,
} = await import("./test-utils");
const { EditFieldMappingDialog } =
  await import("../components/EditFieldMappingDialog.component");

const defaultFieldMapping = {
  sourceField: "user_email",
  normalizedKey: "email",
  isPrimaryKey: false,
  required: true,
  defaultValue: null as string | null,
  format: null as string | null,
  enumValues: null as string[] | null,
  columnDefinitionId: "cd-1",
  columnDefinitionLabel: "Email Address",
  connectorEntityLabel: "Contacts",
  refNormalizedKey: null,
  refEntityKey: null,
};

const defaultProps = {
  open: true,
  onClose: jest.fn(),
  onSubmit: jest.fn(),
  fieldMapping: defaultFieldMapping,
  onSearchConnectorEntitiesForRefKey: jest
    .fn<(q: string) => Promise<{ value: string; label: string }[]>>()
    .mockResolvedValue([]),
  isPending: false,
  serverError: null,
  columnDefinitionType: "string",
};

describe("EditFieldMappingDialog", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  // ── Rendering ──────────────────────────────────────────────────────

  it("should render title when open", () => {
    render(<EditFieldMappingDialog {...defaultProps} />);
    expect(screen.getByText("Edit Field Mapping")).toBeInTheDocument();
  });

  it("has no axe violations when open (#793)", async () => {
    render(<EditFieldMappingDialog {...defaultProps} />);
    await expectNoAxeViolations(await screen.findByRole("dialog"));
  });

  it("has no axe violations with a server error (#793)", async () => {
    render(
      <EditFieldMappingDialog
        {...defaultProps}
        serverError={{ message: "Something went wrong", code: "TEST_ERROR" }}
      />
    );
    await screen.findByText(/Something went wrong/);
    await expectNoAxeViolations(await screen.findByRole("dialog"));
  });

  it("should not render when open is false", () => {
    render(<EditFieldMappingDialog {...defaultProps} open={false} />);
    expect(screen.queryByText("Edit Field Mapping")).not.toBeInTheDocument();
  });

  it("should pre-fill form with field mapping values", () => {
    render(<EditFieldMappingDialog {...defaultProps} />);
    expect(screen.getByLabelText(/Source Field/)).toHaveValue("user_email");
    expect(screen.getByLabelText(/Normalized Key/)).toHaveValue("email");
  });

  it("should render Normalized Key, Required, Default Value, Format fields", () => {
    render(<EditFieldMappingDialog {...defaultProps} />);
    expect(screen.getByLabelText(/Normalized Key/)).toBeInTheDocument();
    expect(screen.getByText("Required")).toBeInTheDocument();
    expect(screen.getByLabelText(/Default Value/)).toBeInTheDocument();
    expect(screen.getByLabelText(/^Format/)).toBeInTheDocument();
  });

  it("should show Enum Values only when column type is enum", () => {
    render(
      <EditFieldMappingDialog {...defaultProps} columnDefinitionType="string" />
    );
    expect(screen.queryByLabelText(/Enum Values/)).not.toBeInTheDocument();
  });

  it("should render Enum Values when column type is enum", () => {
    render(
      <EditFieldMappingDialog
        {...defaultProps}
        columnDefinitionType="enum"
        fieldMapping={{ ...defaultFieldMapping, enumValues: ["a", "b"] }}
      />
    );
    expect(screen.getByLabelText(/Enum Values/)).toHaveValue("a, b");
  });

  it("should show Column Definition and Connector Entity as disabled fields", () => {
    render(<EditFieldMappingDialog {...defaultProps} />);
    expect(screen.getByDisplayValue("Email Address")).toBeDisabled();
    expect(screen.getByDisplayValue("Contacts")).toBeDisabled();
  });

  // ── Normalized Key validation ──────────────────────────────────────

  it("should show error for invalid normalizedKey format", async () => {
    render(<EditFieldMappingDialog {...defaultProps} />);
    fireEvent.change(screen.getByLabelText(/Normalized Key/), {
      target: { value: "Bad Key!" },
    });
    fireEvent.blur(screen.getByLabelText(/Normalized Key/));
    await waitFor(() => {
      expect(
        screen.getByText(/Must be lowercase alphanumeric/)
      ).toBeInTheDocument();
    });
  });

  it("should show error for empty normalizedKey on submit", async () => {
    render(<EditFieldMappingDialog {...defaultProps} />);
    fireEvent.change(screen.getByLabelText(/Normalized Key/), {
      target: { value: "" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => {
      expect(screen.getByLabelText(/Normalized Key/)).toHaveAttribute(
        "aria-invalid",
        "true"
      );
    });
  });

  // ── Submit payload ─────────────────────────────────────────────────

  // #1061: a save sends only what this editor changed from the mapping the
  // dialog opened on, so it can't put back another editor's change to a
  // field it never touched.
  it("closes without saving when nothing changed", async () => {
    const onSubmit = jest.fn();
    const onClose = jest.fn();
    render(
      <EditFieldMappingDialog
        {...defaultProps}
        onSubmit={onSubmit}
        onClose={onClose}
      />
    );
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(onSubmit).not.toHaveBeenCalled();
    expect(screen.queryByText(/trigger re-validation/)).not.toBeInTheDocument();
  });

  it("sends a renamed source field alone", async () => {
    const onSubmit = jest.fn();
    render(<EditFieldMappingDialog {...defaultProps} onSubmit={onSubmit} />);
    fireEvent.change(screen.getByLabelText(/Source Field/), {
      target: { value: " email_address " },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalled());
    expect(onSubmit.mock.calls[0]?.[0]).toEqual({
      sourceField: "email_address",
    });
  });

  it("sends only the changed field, leaving the others out (#1061)", async () => {
    const onSubmit = jest.fn();
    render(
      <EditFieldMappingDialog
        {...defaultProps}
        onSubmit={onSubmit}
        fieldMapping={{
          ...defaultFieldMapping,
          required: false,
          defaultValue: "n/a",
          refNormalizedKey: "id",
          refEntityKey: "contacts",
        }}
      />
    );
    fireEvent.change(screen.getByLabelText(/^Format/), {
      target: { value: "lowercase" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    fireEvent.click(await screen.findByRole("button", { name: /Confirm/ }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalled());
    expect(onSubmit.mock.calls[0]?.[0]).toEqual({ format: "lowercase" });
  });

  it("sends required when it's toggled, and asks to revalidate", async () => {
    const onSubmit = jest.fn();
    render(<EditFieldMappingDialog {...defaultProps} onSubmit={onSubmit} />);
    fireEvent.click(screen.getByLabelText("Required"));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    fireEvent.click(await screen.findByRole("button", { name: /Confirm/ }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalled());
    expect(onSubmit.mock.calls[0]?.[0]).toEqual({ required: false });
  });

  it("sends isPrimaryKey only when it's toggled", async () => {
    const onSubmit = jest.fn();
    render(<EditFieldMappingDialog {...defaultProps} onSubmit={onSubmit} />);
    fireEvent.click(screen.getByLabelText("Primary Key"));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalled());
    expect(onSubmit.mock.calls[0]?.[0]).toEqual({ isPrimaryKey: true });
  });

  it("treats a whitespace-only change to format as unchanged", async () => {
    const onSubmit = jest.fn();
    const onClose = jest.fn();
    render(
      <EditFieldMappingDialog
        {...defaultProps}
        onSubmit={onSubmit}
        onClose={onClose}
        fieldMapping={{ ...defaultFieldMapping, format: "lowercase" }}
      />
    );
    fireEvent.change(screen.getByLabelText(/^Format/), {
      target: { value: "  lowercase " },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("removes stray whitespace stored in a format", async () => {
    const onSubmit = jest.fn();
    render(
      <EditFieldMappingDialog
        {...defaultProps}
        onSubmit={onSubmit}
        fieldMapping={{ ...defaultFieldMapping, format: " lowercase " }}
      />
    );
    fireEvent.change(screen.getByLabelText(/^Format/), {
      target: { value: "lowercase" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    fireEvent.click(await screen.findByRole("button", { name: /Confirm/ }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalled());
    expect(onSubmit.mock.calls[0]?.[0]).toEqual({ format: "lowercase" });
  });

  it("treats an enum list differing only in spacing as unchanged", async () => {
    const onSubmit = jest.fn();
    const onClose = jest.fn();
    render(
      <EditFieldMappingDialog
        {...defaultProps}
        onSubmit={onSubmit}
        onClose={onClose}
        columnDefinitionType="enum"
        fieldMapping={{ ...defaultFieldMapping, enumValues: ["a", " b", ""] }}
      />
    );
    fireEvent.change(screen.getByLabelText(/Enum Values/), {
      target: { value: "a,  b" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("sends the parsed enum list when it was edited", async () => {
    const onSubmit = jest.fn();
    render(
      <EditFieldMappingDialog
        {...defaultProps}
        onSubmit={onSubmit}
        columnDefinitionType="enum"
        fieldMapping={{ ...defaultFieldMapping, enumValues: ["a", "b"] }}
      />
    );
    fireEvent.change(screen.getByLabelText(/Enum Values/), {
      target: { value: "a, b, c" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    fireEvent.click(await screen.findByRole("button", { name: /Confirm/ }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalled());
    expect(onSubmit.mock.calls[0]?.[0]).toEqual({
      enumValues: ["a", "b", "c"],
    });
  });

  it("clears a stale enum list on a column that's no longer an enum", async () => {
    const onSubmit = jest.fn();
    render(
      <EditFieldMappingDialog
        {...defaultProps}
        onSubmit={onSubmit}
        fieldMapping={{ ...defaultFieldMapping, enumValues: ["stale"] }}
      />
    );
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    fireEvent.click(await screen.findByRole("button", { name: /Confirm/ }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalled());
    expect(onSubmit.mock.calls[0]?.[0]).toEqual({ enumValues: null });
  });

  it("asks to revalidate when a reference key changes", async () => {
    const onSubmit = jest.fn();
    render(
      <EditFieldMappingDialog
        {...defaultProps}
        onSubmit={onSubmit}
        columnDefinitionType="reference"
        fieldMapping={{
          ...defaultFieldMapping,
          refEntityKey: "contacts",
          refNormalizedKey: "id",
        }}
      />
    );
    fireEvent.change(screen.getByLabelText(/Ref Normalized Key/), {
      target: { value: "email" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(
      await screen.findByText(/trigger re-validation/)
    ).toBeInTheDocument();
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("an edit after the revalidation warning retires it", async () => {
    const onSubmit = jest.fn();
    render(<EditFieldMappingDialog {...defaultProps} onSubmit={onSubmit} />);
    fireEvent.click(screen.getByLabelText("Required"));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await screen.findByRole("button", { name: /Confirm/ });
    // Toggled back and a source rename instead: Confirm & Save would have
    // sent the stale `required` change and dropped the rename.
    fireEvent.click(screen.getByLabelText("Required"));
    fireEvent.change(screen.getByLabelText(/Source Field/), {
      target: { value: "email_address" },
    });
    expect(screen.queryByRole("button", { name: /Confirm/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalled());
    expect(onSubmit.mock.calls[0]?.[0]).toEqual({
      sourceField: "email_address",
    });
  });

  it("should send trimmed defaultValue and format, or null when empty", async () => {
    const onSubmit = jest.fn();
    render(
      <EditFieldMappingDialog
        {...defaultProps}
        onSubmit={onSubmit}
        fieldMapping={{
          ...defaultFieldMapping,
          defaultValue: "old",
          format: "old",
        }}
      />
    );
    // Clear both — this triggers revalidation since defaultValue and format changed
    fireEvent.change(screen.getByLabelText(/Default Value/), {
      target: { value: "  " },
    });
    fireEvent.change(screen.getByLabelText(/^Format/), {
      target: { value: "" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => {
      expect(screen.getByText(/trigger re-validation/)).toBeInTheDocument();
    });
    // Confirm the revalidation
    fireEvent.click(screen.getByRole("button", { name: /Confirm/ }));
    await waitFor(() => {
      expect(onSubmit).toHaveBeenCalledWith(
        expect.objectContaining({
          defaultValue: null,
          format: null,
        })
      );
    });
  });

  // ── Revalidation confirmation ──────────────────────────────────────

  it("should show revalidation warning when normalizedKey is changed", async () => {
    const onSubmit = jest.fn();
    render(<EditFieldMappingDialog {...defaultProps} onSubmit={onSubmit} />);
    fireEvent.change(screen.getByLabelText(/Normalized Key/), {
      target: { value: "new_key" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => {
      expect(screen.getByText(/trigger re-validation/)).toBeInTheDocument();
    });
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("should show revalidation warning when required is changed", async () => {
    const onSubmit = jest.fn();
    render(
      <EditFieldMappingDialog
        {...defaultProps}
        onSubmit={onSubmit}
        fieldMapping={{ ...defaultFieldMapping, required: false }}
      />
    );
    // Toggle required on
    const switches = screen.getAllByRole("switch");
    fireEvent.click(switches[1]); // Required switch
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => {
      expect(screen.getByText(/trigger re-validation/)).toBeInTheDocument();
    });
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("should show revalidation warning when defaultValue is changed", async () => {
    const onSubmit = jest.fn();
    render(<EditFieldMappingDialog {...defaultProps} onSubmit={onSubmit} />);
    fireEvent.change(screen.getByLabelText(/Default Value/), {
      target: { value: "new_default" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => {
      expect(screen.getByText(/trigger re-validation/)).toBeInTheDocument();
    });
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("should NOT show revalidation warning when only sourceField is changed", async () => {
    const onSubmit = jest.fn();
    render(<EditFieldMappingDialog {...defaultProps} onSubmit={onSubmit} />);
    fireEvent.change(screen.getByLabelText(/Source Field/), {
      target: { value: "new_source" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => {
      expect(onSubmit).toHaveBeenCalled();
    });
    expect(screen.queryByText(/trigger re-validation/)).not.toBeInTheDocument();
  });

  it("should call onSubmit when Confirm & Save is clicked after warning", async () => {
    const onSubmit = jest.fn();
    render(<EditFieldMappingDialog {...defaultProps} onSubmit={onSubmit} />);
    fireEvent.change(screen.getByLabelText(/Normalized Key/), {
      target: { value: "new_key" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => {
      expect(screen.getByText(/trigger re-validation/)).toBeInTheDocument();
    });
    fireEvent.click(screen.getByRole("button", { name: /Confirm/ }));
    await waitFor(() => {
      expect(onSubmit).toHaveBeenCalledWith(
        expect.objectContaining({ normalizedKey: "new_key" })
      );
    });
  });

  // #689 (audit row 23): Confirm & Save submits once and retires itself
  // in the same handler, so a double click can't submit twice. (It can't be
  // reached mid-save either: Save is disabled and Enter blocked while pending.)
  it("submits once on a double click of Confirm & Save", async () => {
    const onSubmit = jest.fn();
    render(<EditFieldMappingDialog {...defaultProps} onSubmit={onSubmit} />);
    fireEvent.change(screen.getByLabelText(/Normalized Key/), {
      target: { value: "new_key" },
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
    render(<EditFieldMappingDialog {...defaultProps} onClose={onClose} />);
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onClose).toHaveBeenCalled();
  });

  it("should show Saving... and disable buttons when isPending", () => {
    render(<EditFieldMappingDialog {...defaultProps} isPending={true} />);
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
      <EditFieldMappingDialog
        {...defaultProps}
        serverError={{ message: "Conflict", code: "FM_CONFLICT" }}
      />
    );
    expect(screen.getByText(/Conflict/)).toBeInTheDocument();
    expect(screen.getByText(/FM_CONFLICT/)).toBeInTheDocument();
  });

  it("should not render FormAlert when serverError is null", () => {
    render(<EditFieldMappingDialog {...defaultProps} />);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("should support Enter key submission", async () => {
    const onSubmit = jest.fn();
    render(<EditFieldMappingDialog {...defaultProps} onSubmit={onSubmit} />);
    fireEvent.change(screen.getByLabelText(/Source Field/), {
      target: { value: "email_address" },
    });
    await pressEnter(screen.getByLabelText(/Source Field/));
    await waitFor(() => {
      expect(onSubmit).toHaveBeenCalledWith({ sourceField: "email_address" });
    });
  });

  it("should set aria-invalid on sourceField when validation fails", async () => {
    render(<EditFieldMappingDialog {...defaultProps} />);
    fireEvent.change(screen.getByLabelText(/Source Field/), {
      target: { value: "" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => {
      expect(screen.getByLabelText(/Source Field/)).toHaveAttribute(
        "aria-invalid",
        "true"
      );
    });
  });

  it("should have required attribute on sourceField and normalizedKey", () => {
    render(<EditFieldMappingDialog {...defaultProps} />);
    expect(screen.getByLabelText(/Source Field/)).toBeRequired();
    expect(screen.getByLabelText(/Normalized Key/)).toBeRequired();
  });

  // ── Type-aware Format field ──────────────────────────────────────────

  it("should disable Format field when column type does not support it", () => {
    render(
      <EditFieldMappingDialog {...defaultProps} columnDefinitionType="string" />
    );
    expect(screen.getByLabelText(/^Format/)).toBeDisabled();
    expect(screen.getByText("Not used for string columns")).toBeInTheDocument();
  });

  it("should enable Format field with type-specific helper text for date type", () => {
    render(
      <EditFieldMappingDialog {...defaultProps} columnDefinitionType="date" />
    );
    expect(screen.getByLabelText(/^Format/)).not.toBeDisabled();
    expect(screen.getByText(/Date format for parsing/)).toBeInTheDocument();
  });

  it("should enable Format field with type-specific helper text for number type", () => {
    render(
      <EditFieldMappingDialog {...defaultProps} columnDefinitionType="number" />
    );
    expect(screen.getByLabelText(/^Format/)).not.toBeDisabled();
    expect(
      screen.getByText(/Decimal places are set on the column/)
    ).toBeInTheDocument();
  });
});

// #801: the key limit shows inline, and a mapping saved before the limit (a
// key derived from a long header) can still be edited without renaming it.
describe("EditFieldMappingDialog — length limits (#801)", () => {
  it("shows the key limit for a changed key and doesn't submit", async () => {
    const onSubmit = jest.fn();
    render(<EditFieldMappingDialog {...defaultProps} onSubmit={onSubmit} />);
    const key = screen.getByLabelText(/Normalized Key/);
    fireEvent.change(key, { target: { value: "k".repeat(59) } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(
      await screen.findByText("Normalized key must be 58 characters or fewer")
    ).toBeInTheDocument();
    expect(key).toHaveAttribute("aria-invalid", "true");
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("saves other changes to a mapping whose existing key is longer", async () => {
    const onSubmit = jest.fn();
    render(
      <EditFieldMappingDialog
        {...defaultProps}
        fieldMapping={{ ...defaultFieldMapping, normalizedKey: "k".repeat(80) }}
        onSubmit={onSubmit}
      />
    );
    // Source field isn't a revalidation field, so Save submits directly.
    fireEvent.change(screen.getByLabelText(/Source Field/), {
      target: { value: "user_email_2" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(onSubmit).toHaveBeenCalledWith(
        expect.objectContaining({ sourceField: "user_email_2" })
      )
    );
    expect(onSubmit.mock.calls[0]?.[0]).not.toHaveProperty("normalizedKey");
    expect(
      screen.queryByText("Normalized key must be 58 characters or fewer")
    ).not.toBeInTheDocument();
  });
});
