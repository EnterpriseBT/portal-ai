import { jest } from "@jest/globals";

const {
  render,
  screen,
  fireEvent,
  waitFor,
  pressEnter,
  expectNoAxeViolations,
} = await import("./test-utils");
const { CreateFieldMappingDialog } =
  await import("../components/CreateFieldMappingDialog.component");
const { itKeepsTheKeyFollowingTheLabel } =
  await import("./key-follows-label.util");

const defaultProps = {
  open: true,
  onClose: jest.fn(),
  onSubmit: jest.fn(),
  onSearchConnectorEntities: jest
    .fn<(q: string) => Promise<{ value: string; label: string }[]>>()
    .mockResolvedValue([]),
  onSearchConnectorEntitiesForRefKey: jest
    .fn<(q: string) => Promise<{ value: string; label: string }[]>>()
    .mockResolvedValue([]),
  isPending: false,
  serverError: null,
  columnDefinitionId: "cd-1",
  columnDefinitionLabel: "First Name",
  columnDefinitionType: "string",
};

describe("CreateFieldMappingDialog", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("#829: says when there is no entity the caller can edit", async () => {
    const onSearchConnectorEntities = jest
      .fn<(q: string) => Promise<{ value: string; label: string }[]>>()
      .mockResolvedValue([]);
    render(
      <CreateFieldMappingDialog
        {...defaultProps}
        onSearchConnectorEntities={onSearchConnectorEntities}
      />
    );
    fireEvent.change(
      screen.getByRole("combobox", { name: "Connector Entity" }),
      { target: { value: "x" } }
    );
    await waitFor(() => expect(onSearchConnectorEntities).toHaveBeenCalled());
    expect(
      await screen.findByText("No entities you can edit")
    ).toBeInTheDocument();
  });

  it("has no axe violations when open (#793)", async () => {
    const onSearchConnectorEntities = jest
      .fn<(q: string) => Promise<{ value: string; label: string }[]>>()
      .mockResolvedValue([]);
    render(
      <CreateFieldMappingDialog
        {...defaultProps}
        onSearchConnectorEntities={onSearchConnectorEntities}
      />
    );
    await expectNoAxeViolations(await screen.findByRole("dialog"));
  });

  it("has no axe violations with a server error (#793)", async () => {
    const onSearchConnectorEntities = jest
      .fn<(q: string) => Promise<{ value: string; label: string }[]>>()
      .mockResolvedValue([]);
    render(
      <CreateFieldMappingDialog
        {...defaultProps}
        onSearchConnectorEntities={onSearchConnectorEntities}
        serverError={{ message: "Something went wrong", code: "TEST_ERROR" }}
      />
    );
    await screen.findByText(/Something went wrong/);
    await expectNoAxeViolations(await screen.findByRole("dialog"));
  });

  it("should render title and form fields when open", () => {
    render(<CreateFieldMappingDialog {...defaultProps} />);
    expect(screen.getByText("New Field Mapping")).toBeInTheDocument();
    expect(screen.getByLabelText(/Source Field/)).toBeInTheDocument();
    expect(screen.getByText("Primary Key")).toBeInTheDocument();
    expect(
      screen.getByRole("combobox", { name: "Connector Entity" })
    ).toBeInTheDocument();
    // Ref fields hidden for non-reference types
    expect(
      screen.queryByRole("combobox", { name: "Ref Entity Key" })
    ).not.toBeInTheDocument();
    expect(
      screen.queryByLabelText("Ref Normalized Key")
    ).not.toBeInTheDocument();
    // Locked column definition field
    const cdField = screen.getByDisplayValue("First Name");
    expect(cdField).toBeDisabled();
  });

  it("should show ref fields when column definition type is reference", () => {
    render(
      <CreateFieldMappingDialog
        {...defaultProps}
        columnDefinitionType="reference"
      />
    );
    expect(
      screen.getByRole("combobox", { name: "Ref Entity Key" })
    ).toBeInTheDocument();
    expect(screen.getByLabelText("Ref Normalized Key")).toBeInTheDocument();
  });

  it("should show ref fields when column definition type is reference-array", () => {
    render(
      <CreateFieldMappingDialog
        {...defaultProps}
        columnDefinitionType="reference-array"
      />
    );
    expect(
      screen.getByRole("combobox", { name: "Ref Entity Key" })
    ).toBeInTheDocument();
  });

  it("should not render when open is false", () => {
    render(<CreateFieldMappingDialog {...defaultProps} open={false} />);
    expect(screen.queryByText("New Field Mapping")).not.toBeInTheDocument();
  });

  it("should show locked Column Definition field with label", () => {
    render(<CreateFieldMappingDialog {...defaultProps} />);
    const cdField = screen.getByDisplayValue("First Name");
    expect(cdField).toHaveValue("First Name");
    expect(cdField).toBeDisabled();
  });

  it("should display validation errors on invalid submit", async () => {
    render(<CreateFieldMappingDialog {...defaultProps} />);
    fireEvent.click(screen.getByRole("button", { name: "Create" }));
    await waitFor(() => {
      expect(screen.getByText("Source field is required")).toBeInTheDocument();
    });
    expect(defaultProps.onSubmit).not.toHaveBeenCalled();
  });

  it("should set aria-invalid on source field when validation fails", async () => {
    render(<CreateFieldMappingDialog {...defaultProps} />);
    const sourceField = screen.getByLabelText(/Source Field/);
    fireEvent.focus(sourceField);
    fireEvent.blur(sourceField);
    await waitFor(() => {
      expect(sourceField).toHaveAttribute("aria-invalid", "true");
    });
  });

  it("should have required attribute on source field", () => {
    render(<CreateFieldMappingDialog {...defaultProps} />);
    expect(screen.getByLabelText(/Source Field/)).toBeRequired();
  });

  it("should show source field error on blur", async () => {
    render(<CreateFieldMappingDialog {...defaultProps} />);
    const sourceField = screen.getByLabelText(/Source Field/);
    fireEvent.focus(sourceField);
    fireEvent.blur(sourceField);
    await waitFor(() => {
      expect(screen.getByText("Source field is required")).toBeInTheDocument();
    });
  });

  it("should call onClose when Cancel is clicked", () => {
    const onClose = jest.fn();
    render(<CreateFieldMappingDialog {...defaultProps} onClose={onClose} />);
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onClose).toHaveBeenCalled();
  });

  it("should show 'Creating...' and disable buttons when pending", () => {
    render(<CreateFieldMappingDialog {...defaultProps} isPending={true} />);
    expect(screen.getByRole("button", { name: "Creating..." })).toHaveAttribute(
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
      <CreateFieldMappingDialog
        {...defaultProps}
        serverError={{
          message: "Duplicate mapping",
          code: "FIELD_MAPPING_DUPLICATE",
        }}
      />
    );
    expect(screen.getByText(/Duplicate mapping/)).toBeInTheDocument();
    expect(screen.getByText(/FIELD_MAPPING_DUPLICATE/)).toBeInTheDocument();
  });

  it("should not render FormAlert when serverError is null", () => {
    render(<CreateFieldMappingDialog {...defaultProps} serverError={null} />);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("should have role='alert' on FormAlert when server error is present", () => {
    render(
      <CreateFieldMappingDialog
        {...defaultProps}
        serverError={{ message: "Oops", code: "ERR" }}
      />
    );
    expect(screen.getByRole("alert")).toBeInTheDocument();
  });

  it("should default isPrimaryKey to false", () => {
    render(<CreateFieldMappingDialog {...defaultProps} />);
    const switches = screen.getAllByRole("switch");
    // First switch is Primary Key
    expect(switches[0]).not.toBeChecked();
  });

  it("should submit form on Enter key press", async () => {
    const onSearchConnectorEntities = jest
      .fn<(q: string) => Promise<{ value: string; label: string }[]>>()
      .mockResolvedValue([{ value: "ce-1", label: "Contacts" }]);
    const onSubmit = jest.fn();
    render(
      <CreateFieldMappingDialog
        {...defaultProps}
        onSubmit={onSubmit}
        onSearchConnectorEntities={onSearchConnectorEntities}
      />
    );

    // Fill source field
    fireEvent.change(screen.getByLabelText(/Source Field/), {
      target: { value: "email" },
    });

    // Select connector entity via search
    const connectorEntityInput = screen.getByRole("combobox", {
      name: "Connector Entity",
    });
    fireEvent.change(connectorEntityInput, { target: { value: "Contacts" } });
    await waitFor(() => expect(onSearchConnectorEntities).toHaveBeenCalled());
    await waitFor(() => {
      const option = screen.getByRole("option", { name: "Contacts" });
      fireEvent.click(option);
    });

    // Submit via form
    await pressEnter(screen.getByLabelText(/Source Field/));
    await waitFor(() => {
      expect(onSubmit).toHaveBeenCalledWith(
        expect.objectContaining({
          connectorEntityId: "ce-1",
          columnDefinitionId: "cd-1",
          sourceField: "email",
          isPrimaryKey: false,
        })
      );
    });
  });

  it("should call onSubmit with correct body including null ref fields", async () => {
    const onSearchConnectorEntities = jest
      .fn<(q: string) => Promise<{ value: string; label: string }[]>>()
      .mockResolvedValue([{ value: "ce-1", label: "Contacts" }]);
    const onSubmit = jest.fn();
    render(
      <CreateFieldMappingDialog
        {...defaultProps}
        onSubmit={onSubmit}
        onSearchConnectorEntities={onSearchConnectorEntities}
      />
    );

    // Fill source field
    fireEvent.change(screen.getByLabelText(/Source Field/), {
      target: { value: "user_email" },
    });

    // Select connector entity
    const connectorEntityInput = screen.getByRole("combobox", {
      name: "Connector Entity",
    });
    fireEvent.change(connectorEntityInput, { target: { value: "Contacts" } });
    await waitFor(() => expect(onSearchConnectorEntities).toHaveBeenCalled());
    await waitFor(() => {
      const option = screen.getByRole("option", { name: "Contacts" });
      fireEvent.click(option);
    });

    fireEvent.click(screen.getByRole("button", { name: "Create" }));
    await waitFor(() => {
      expect(onSubmit).toHaveBeenCalledWith({
        connectorEntityId: "ce-1",
        columnDefinitionId: "cd-1",
        sourceField: "user_email",
        normalizedKey: "user_email",
        required: false,
        defaultValue: null,
        format: null,
        enumValues: null,
        isPrimaryKey: false,
        refNormalizedKey: null,
        refEntityKey: null,
      });
    });
  });

  it("should auto-link aria-describedby to helper text via MUI", async () => {
    render(<CreateFieldMappingDialog {...defaultProps} />);
    const sourceField = screen.getByLabelText(/Source Field/);
    fireEvent.focus(sourceField);
    fireEvent.blur(sourceField);
    await waitFor(() => {
      expect(sourceField).toHaveAttribute("aria-describedby");
    });
  });

  it("should reset form when dialog reopens", async () => {
    const { rerender } = render(<CreateFieldMappingDialog {...defaultProps} />);
    fireEvent.change(screen.getByLabelText(/Source Field/), {
      target: { value: "some_field" },
    });
    expect(screen.getByLabelText(/Source Field/)).toHaveValue("some_field");

    rerender(<CreateFieldMappingDialog {...defaultProps} open={false} />);
    rerender(<CreateFieldMappingDialog {...defaultProps} open={true} />);

    await waitFor(() => {
      expect(screen.getByLabelText(/Source Field/)).toHaveValue("");
    });
  });

  it("should call onSearchConnectorEntities when typing in connector entity select", async () => {
    render(<CreateFieldMappingDialog {...defaultProps} />);
    const connectorEntityInput = screen.getByRole("combobox", {
      name: "Connector Entity",
    });
    fireEvent.change(connectorEntityInput, { target: { value: "test" } });
    await waitFor(() => {
      expect(defaultProps.onSearchConnectorEntities).toHaveBeenCalled();
    });
  });

  it("should render Ref Normalized Key text field for reference type", () => {
    render(
      <CreateFieldMappingDialog
        {...defaultProps}
        columnDefinitionType="reference"
      />
    );
    expect(screen.getByLabelText("Ref Normalized Key")).toBeInTheDocument();
  });

  // ── New field rendering ────────────────────────────────────────────

  it("should render Normalized Key field", () => {
    render(<CreateFieldMappingDialog {...defaultProps} />);
    expect(screen.getByLabelText(/Normalized Key/)).toBeInTheDocument();
  });

  it("should render Required switch defaulting to unchecked", () => {
    render(<CreateFieldMappingDialog {...defaultProps} />);
    const switches = screen.getAllByRole("switch");
    // First switch is Primary Key, second is Required
    expect(switches[1]).not.toBeChecked();
    expect(screen.getByText("Required")).toBeInTheDocument();
  });

  it("should render Default Value and Format fields", () => {
    render(<CreateFieldMappingDialog {...defaultProps} />);
    expect(screen.getByLabelText(/Default Value/)).toBeInTheDocument();
    expect(screen.getByLabelText(/^Format/)).toBeInTheDocument();
  });

  it("should NOT render Enum Values when column type is string", () => {
    render(
      <CreateFieldMappingDialog
        {...defaultProps}
        columnDefinitionType="string"
      />
    );
    expect(screen.queryByLabelText(/Enum Values/)).not.toBeInTheDocument();
  });

  it("should render Enum Values when column type is enum", () => {
    render(
      <CreateFieldMappingDialog {...defaultProps} columnDefinitionType="enum" />
    );
    expect(screen.getByLabelText(/Enum Values/)).toBeInTheDocument();
  });

  // ── Normalized Key auto-suggest ────────────────────────────────────

  it("should auto-populate normalizedKey from sourceField as snake_case", () => {
    render(<CreateFieldMappingDialog {...defaultProps} />);
    fireEvent.change(screen.getByLabelText(/Source Field/), {
      target: { value: "User Email" },
    });
    expect(screen.getByLabelText(/Normalized Key/)).toHaveValue("user_email");
  });

  it("should allow manual editing of normalizedKey after auto-population", () => {
    render(<CreateFieldMappingDialog {...defaultProps} />);
    fireEvent.change(screen.getByLabelText(/Source Field/), {
      target: { value: "User Email" },
    });
    expect(screen.getByLabelText(/Normalized Key/)).toHaveValue("user_email");
    fireEvent.change(screen.getByLabelText(/Normalized Key/), {
      target: { value: "custom_key" },
    });
    expect(screen.getByLabelText(/Normalized Key/)).toHaveValue("custom_key");
    // Changing sourceField again should NOT overwrite manual edit
    fireEvent.change(screen.getByLabelText(/Source Field/), {
      target: { value: "Other Field" },
    });
    expect(screen.getByLabelText(/Normalized Key/)).toHaveValue("custom_key");
  });

  it("should show validation error for invalid normalizedKey format", async () => {
    render(<CreateFieldMappingDialog {...defaultProps} />);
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

  // ── Type-aware Format field ──────────────────────────────────────────

  it("should disable Format field when column type does not support it", () => {
    render(
      <CreateFieldMappingDialog
        {...defaultProps}
        columnDefinitionType="string"
      />
    );
    expect(screen.getByLabelText(/^Format/)).toBeDisabled();
    expect(screen.getByText("Not used for string columns")).toBeInTheDocument();
  });

  it("should enable Format field with type-specific helper text for date type", () => {
    render(
      <CreateFieldMappingDialog {...defaultProps} columnDefinitionType="date" />
    );
    expect(screen.getByLabelText(/^Format/)).not.toBeDisabled();
    expect(screen.getByText(/Date format for parsing/)).toBeInTheDocument();
  });

  it("should enable Format field with type-specific helper text for boolean type", () => {
    render(
      <CreateFieldMappingDialog
        {...defaultProps}
        columnDefinitionType="boolean"
      />
    );
    expect(screen.getByLabelText(/^Format/)).not.toBeDisabled();
    expect(screen.getByText(/Custom true\/false labels/)).toBeInTheDocument();
  });

  it("should show validation error for empty normalizedKey on submit", async () => {
    render(<CreateFieldMappingDialog {...defaultProps} />);
    // Fill source field but clear normalizedKey
    fireEvent.change(screen.getByLabelText(/Source Field/), {
      target: { value: "email" },
    });
    fireEvent.change(screen.getByLabelText(/Normalized Key/), {
      target: { value: "" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Create" }));
    await waitFor(() => {
      expect(screen.getByLabelText(/Normalized Key/)).toHaveAttribute(
        "aria-invalid",
        "true"
      );
    });
  });
});

// #801: the shared length limits, shown inline like any other field error.
describe("CreateFieldMappingDialog — length limits (#801)", () => {
  it("shows the normalized key limit on submit and doesn't submit", async () => {
    render(<CreateFieldMappingDialog {...defaultProps} />);
    fireEvent.change(screen.getByLabelText(/Source Field/), {
      target: { value: "first_name" },
    });
    const key = screen.getByLabelText(/^Normalized Key/);
    fireEvent.change(key, { target: { value: "k".repeat(59) } });
    fireEvent.click(screen.getByRole("button", { name: "Create" }));
    expect(
      await screen.findByText("Normalized key must be 58 characters or fewer")
    ).toBeInTheDocument();
    expect(key).toHaveAttribute("aria-invalid", "true");
    expect(defaultProps.onSubmit).not.toHaveBeenCalled();
  });
});

describe("CreateFieldMappingDialog — key follows the source field (#1481)", () => {
  // The connector entity comes first, so it keeps the first focus.
  itKeepsTheKeyFollowingTheLabel({
    renderOpen: () => {
      const { rerender } = render(
        <CreateFieldMappingDialog {...defaultProps} />
      );
      return (open) =>
        rerender(<CreateFieldMappingDialog {...defaultProps} open={open} />);
    },
    label: () => screen.getByRole("textbox", { name: /^Source Field/ }),
    key: () => screen.getByRole("textbox", { name: /^Normalized Key/ }),
    focusesLabel: false,
  });

  it("clips a long source field to the key limit", () => {
    render(<CreateFieldMappingDialog {...defaultProps} />);
    fireEvent.change(screen.getByRole("textbox", { name: /^Source Field/ }), {
      target: { value: "a".repeat(80) },
    });
    expect(
      screen.getByRole("textbox", { name: /^Normalized Key/ })
    ).toHaveValue("a".repeat(58));
  });
});
