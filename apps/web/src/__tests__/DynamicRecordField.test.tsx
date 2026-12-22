import React from "react";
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

const { render, screen, fireEvent, waitFor, within, expectNoAxeViolations } =
  await import("./test-utils");
const userEvent = (await import("@testing-library/user-event")).default;
const { DynamicRecordField } =
  await import("../components/DynamicRecordField.component");

// ── Helpers ──────────────────────────────────────────────────────────

function col(
  key: string,
  type: ResolvedColumn["type"],
  overrides?: Partial<ResolvedColumn>
): ResolvedColumn {
  return {
    key,
    normalizedKey: key,
    label: key.charAt(0).toUpperCase() + key.slice(1),
    type,
    required: false,
    enumValues: null,
    defaultValue: null,
    validationPattern: null,
    canonicalFormat: null,
    format: null,
    ...overrides,
  };
}

const noop = jest.fn<(key: string, value: unknown) => void>();

beforeEach(() => {
  noop.mockClear();
});

// ── Rendering by type ────────────────────────────────────────────────

describe("DynamicRecordField — rendering by type", () => {
  it("renders text input for string type", () => {
    render(
      <DynamicRecordField
        zone={NY}
        column={col("name", "string")}
        value=""
        onChange={noop}
      />
    );
    expect(screen.getByLabelText("Name")).toBeInTheDocument();
    expect(screen.getByLabelText("Name")).toHaveAttribute("type", "text");
  });

  // #1349: type="number" reads its value through a float.
  it("renders a decimal text input for number type", () => {
    render(
      <DynamicRecordField
        zone={NY}
        column={col("age", "number")}
        value=""
        onChange={noop}
      />
    );
    const input = screen.getByLabelText("Age");
    expect(input).toHaveAttribute("type", "text");
    expect(input).toHaveAttribute("inputmode", "decimal");
  });

  it("keeps every digit of a stored decimal", () => {
    render(
      <DynamicRecordField
        zone={NY}
        column={col("amount", "number")}
        value="12345678901234567890.123456789012"
        onChange={noop}
      />
    );
    expect(screen.getByLabelText("Amount")).toHaveValue(
      "12345678901234567890.123456789012"
    );
  });

  it("shows the column's unit after the value", async () => {
    const { container } = render(
      <DynamicRecordField
        zone={NY}
        column={col("rent", "number", {
          scale: 2,
          unit: {
            currency: "USD",
            named: { key: "sqft", label: "Square feet", suffix: "sq ft" },
            label: "USD / sq ft",
          },
        })}
        value="12.50"
        onChange={noop}
      />
    );
    expect(screen.getByText("USD / sq ft")).toBeInTheDocument();
    await expectNoAxeViolations(container);
  });

  it("renders checkbox for boolean type", () => {
    render(
      <DynamicRecordField
        zone={NY}
        column={col("active", "boolean")}
        value={false}
        onChange={noop}
      />
    );
    expect(screen.getByRole("checkbox")).toBeInTheDocument();
  });

  it("renders the core date field for date type (#1398)", () => {
    render(
      <DynamicRecordField
        zone={NY}
        column={col("dob", "date")}
        value="2024-06-15"
        onChange={noop}
      />
    );
    const group = screen.getByRole("group", { name: /Dob/ });
    expect(
      within(group)
        .getAllByRole("spinbutton")
        .map((s) => s.textContent)
    ).toEqual(["15", "Jun", "2024"]);
    expect(screen.getByRole("button", { name: /Choose date/ })).toBeEnabled();
  });

  it("renders the core date-time field, in the viewer's zone, for datetime type (#1398, #1407)", () => {
    render(
      <DynamicRecordField
        zone={NY}
        column={col("ts", "datetime")}
        value="2024-06-15T14:30:00.000+00:00"
        onChange={noop}
      />
    );
    const group = screen.getByRole("group", { name: /Ts/ });
    expect(group).toHaveTextContent(/10\s*:\s*30\s*EDT/);
  });

  it("reports a typed date through onChange under its key (#1398)", async () => {
    const onChange = jest.fn<(key: string, value: unknown) => void>();
    render(
      <DynamicRecordField
        zone={NY}
        column={col("dob", "date")}
        value=""
        onChange={onChange}
      />
    );
    await userEvent.click(screen.getByRole("spinbutton", { name: "Day" }));
    await userEvent.keyboard("15Jun2024");
    expect(onChange).toHaveBeenLastCalledWith("dob", "2024-06-15");
  });

  it("marks a required date field, and shows its error once touched (#1398)", () => {
    render(
      <DynamicRecordField
        zone={NY}
        column={col("dob", "date", { required: true })}
        value=""
        onChange={noop}
        touched
        error="Enter a date"
      />
    );
    const group = screen.getByRole("group", { name: /Dob/ });
    expect(group).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByText("Enter a date")).toBeInTheDocument();
    expect(screen.getAllByText("*").length).toBeGreaterThan(0);
  });

  it("focuses a date field's first section through inputRef (#1398)", async () => {
    const ref = React.createRef<HTMLInputElement>();
    render(
      <DynamicRecordField
        zone={NY}
        column={col("dob", "date")}
        value="2024-06-15"
        onChange={noop}
        inputRef={ref}
      />
    );
    ref.current?.focus();
    await waitFor(() =>
      expect(screen.getByRole("spinbutton", { name: "Day" })).toHaveFocus()
    );
  });

  it("calls onBlur when focus leaves a date field, not between its sections (#1398)", async () => {
    const onBlur = jest.fn();
    render(
      <>
        <DynamicRecordField
          zone={NY}
          column={col("dob", "date")}
          value="2024-06-15"
          onChange={noop}
          onBlur={onBlur}
        />
        <button type="button">Elsewhere</button>
      </>
    );
    await userEvent.click(screen.getByRole("spinbutton", { name: "Day" }));
    await userEvent.click(screen.getByRole("spinbutton", { name: "Year" }));
    expect(onBlur).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "Elsewhere" }));
    expect(onBlur).toHaveBeenCalledTimes(1);
  });

  it("has no axe violations with a date field's calendar open (#1398)", async () => {
    render(
      <DynamicRecordField
        zone={NY}
        column={col("dob", "date")}
        value="2024-06-15"
        onChange={noop}
      />
    );
    await userEvent.click(screen.getByRole("button", { name: /Choose date/ }));
    await screen.findByRole("grid");
    await expectNoAxeViolations(document.body);
  });

  it("renders select with options for enum type", () => {
    render(
      <DynamicRecordField
        zone={NY}
        column={col("status", "enum", { enumValues: ["active", "inactive"] })}
        value="active"
        onChange={noop}
      />
    );
    expect(screen.getByRole("combobox")).toBeInTheDocument();
  });

  it("renders plain text field for enum when enumValues is null", () => {
    render(
      <DynamicRecordField
        zone={NY}
        column={col("status", "enum")}
        value=""
        onChange={noop}
      />
    );
    expect(screen.getByLabelText("Status")).toBeInTheDocument();
    expect(screen.queryByRole("combobox")).not.toBeInTheDocument();
  });

  it("renders multiline monospace field for json type", () => {
    render(
      <DynamicRecordField
        zone={NY}
        column={col("meta", "json")}
        value=""
        onChange={noop}
      />
    );
    const textarea = screen.getByLabelText("Meta");
    expect(textarea.tagName).toBe("TEXTAREA");
  });

  it("renders multiline field with a GeoJSON hint for geometry type", () => {
    render(
      <DynamicRecordField
        zone={NY}
        column={col("geom", "geometry")}
        value=""
        onChange={noop}
      />
    );
    const textarea = screen.getByLabelText("Geom");
    expect(textarea.tagName).toBe("TEXTAREA");
    expect(
      screen.getByText(/GeoJSON geometry, e\.g\. \{"type":"Point"/)
    ).toBeInTheDocument();
  });

  it("renders multiline monospace field for array type", () => {
    render(
      <DynamicRecordField
        zone={NY}
        column={col("tags", "array")}
        value=""
        onChange={noop}
      />
    );
    const textarea = screen.getByLabelText("Tags");
    expect(textarea.tagName).toBe("TEXTAREA");
  });

  it("renders text input for reference type", () => {
    render(
      <DynamicRecordField
        zone={NY}
        column={col("ref", "reference")}
        value=""
        onChange={noop}
      />
    );
    expect(screen.getByLabelText("Ref")).toBeInTheDocument();
    expect(screen.getByLabelText("Ref")).toHaveAttribute("type", "text");
  });

  it("renders multiline field for reference-array type", () => {
    render(
      <DynamicRecordField
        zone={NY}
        column={col("refs", "reference-array")}
        value=""
        onChange={noop}
      />
    );
    const textarea = screen.getByLabelText("Refs");
    expect(textarea.tagName).toBe("TEXTAREA");
  });
});

// ── JSON/Array code-editor behavior ──────────────────────────────────

describe("DynamicRecordField — JSON/Array code-editor", () => {
  it("shows placeholder {} for empty json field", () => {
    render(
      <DynamicRecordField
        zone={NY}
        column={col("meta", "json")}
        value=""
        onChange={noop}
      />
    );
    expect(screen.getByPlaceholderText("{}")).toBeInTheDocument();
  });

  it("shows placeholder [] for empty array field", () => {
    render(
      <DynamicRecordField
        zone={NY}
        column={col("tags", "array")}
        value=""
        onChange={noop}
      />
    );
    expect(screen.getByPlaceholderText("[]")).toBeInTheDocument();
  });

  // #757: reformatting on blur resized the field under the submit button and
  // swallowed the click that caused the blur.
  it.each([
    ["meta", "json" as const, '{"a":1}'],
    ["geom", "geometry" as const, '{"type":"Point","coordinates":[1,2]}'],
  ])("leaves valid %s text as typed on blur", (key, type, value) => {
    render(
      <DynamicRecordField
        zone={NY}
        column={col(key, type)}
        value={value}
        onChange={noop}
        touched={true}
      />
    );
    const field = screen.getByLabelText(key === "meta" ? "Meta" : "Geom");
    fireEvent.blur(field);
    expect(noop).not.toHaveBeenCalled();
    expect(field).toHaveValue(value);
    expect(field).not.toHaveAttribute("aria-invalid", "true");
  });

  it("shows parse error on blur for invalid JSON", () => {
    render(
      <DynamicRecordField
        zone={NY}
        column={col("meta", "json")}
        value="{bad"
        onChange={noop}
        touched={true}
      />
    );
    fireEvent.blur(screen.getByLabelText("Meta"));
    expect(screen.getByText(/Invalid JSON:/)).toBeInTheDocument();
  });

  it("shows GeoJSON parse error on blur for invalid geometry", () => {
    render(
      <DynamicRecordField
        zone={NY}
        column={col("geom", "geometry")}
        value="not json"
        onChange={noop}
        touched={true}
      />
    );
    fireEvent.blur(screen.getByLabelText("Geom"));
    expect(screen.getByText(/Invalid GeoJSON:/)).toBeInTheDocument();
  });

  it("rejects non-object geometry JSON on blur", () => {
    render(
      <DynamicRecordField
        zone={NY}
        column={col("geom", "geometry")}
        value="[1,2]"
        onChange={noop}
        touched={true}
      />
    );
    fireEvent.blur(screen.getByLabelText("Geom"));
    expect(
      screen.getByText("Value must be a GeoJSON geometry object")
    ).toBeInTheDocument();
  });

  it("rejects an object without a GeoJSON type on blur", () => {
    render(
      <DynamicRecordField
        zone={NY}
        column={col("geom", "geometry")}
        value='{"lat":1,"lng":2}'
        onChange={noop}
        touched={true}
      />
    );
    fireEvent.blur(screen.getByLabelText("Geom"));
    expect(
      screen.getByText(/^GeoJSON "type" must be one of/)
    ).toBeInTheDocument();
    expect(noop).not.toHaveBeenCalled();
  });

  it("clears error when corrected and blurred", () => {
    const { rerender } = render(
      <DynamicRecordField
        zone={NY}
        column={col("meta", "json")}
        value="{bad"
        onChange={noop}
        touched={true}
      />
    );
    fireEvent.blur(screen.getByLabelText("Meta"));
    expect(screen.getByText(/Invalid JSON:/)).toBeInTheDocument();

    rerender(
      <DynamicRecordField
        zone={NY}
        column={col("meta", "json")}
        value='{"a":1}'
        onChange={noop}
        touched={true}
      />
    );
    fireEvent.blur(screen.getByLabelText("Meta"));
    expect(screen.queryByText(/Invalid JSON:/)).not.toBeInTheDocument();
  });

  it("validates array type rejects non-array JSON", () => {
    render(
      <DynamicRecordField
        zone={NY}
        column={col("tags", "array")}
        value='{"a":1}'
        onChange={noop}
        touched={true}
      />
    );
    fireEvent.blur(screen.getByLabelText("Tags"));
    expect(screen.getByText("Value must be a JSON array")).toBeInTheDocument();
  });
});

// ── Validation and accessibility ─────────────────────────────────────

describe("DynamicRecordField — validation and accessibility", () => {
  it("shows error when touched and error are set", () => {
    render(
      <DynamicRecordField
        zone={NY}
        column={col("name", "string")}
        value=""
        onChange={noop}
        error="Name is required"
        touched={true}
      />
    );
    expect(screen.getByText("Name is required")).toBeInTheDocument();
  });

  it("does not show error when touched is false", () => {
    render(
      <DynamicRecordField
        zone={NY}
        column={col("name", "string")}
        value=""
        onChange={noop}
        error="Name is required"
        touched={false}
      />
    );
    expect(screen.queryByText("Name is required")).not.toBeInTheDocument();
  });

  it("sets aria-invalid=true when touched and error", () => {
    render(
      <DynamicRecordField
        zone={NY}
        column={col("name", "string")}
        value=""
        onChange={noop}
        error="Name is required"
        touched={true}
      />
    );
    expect(screen.getByLabelText("Name")).toHaveAttribute(
      "aria-invalid",
      "true"
    );
  });

  it("sets required attribute when column.required is true", () => {
    render(
      <DynamicRecordField
        zone={NY}
        column={col("name", "string", { required: true })}
        value=""
        onChange={noop}
      />
    );
    expect(screen.getByLabelText(/Name/)).toBeRequired();
  });

  it("boolean field does not show required", () => {
    render(
      <DynamicRecordField
        zone={NY}
        column={col("active", "boolean", { required: true })}
        value={false}
        onChange={noop}
      />
    );
    expect(screen.getByRole("checkbox")).not.toBeRequired();
  });

  it.each([
    ["string", col("name", "string", { required: true }), ""],
    ["number", col("age", "number"), "42"],
    ["boolean", col("active", "boolean"), true],
    ["date", col("born", "date"), ""],
    ["datetime", col("seen", "datetime"), ""],
    [
      "enum",
      col("status", "enum", { enumValues: ["active", "inactive"] }),
      "active",
    ],
    ["json", col("meta", "json"), ""],
    ["geometry", col("shape", "geometry"), ""],
    ["array", col("tags", "array"), ""],
    ["reference", col("owner", "reference"), ""],
    ["reference-array", col("contacts", "reference-array"), ""],
  ] as const)(
    "has no axe violations for a %s field",
    async (_t, column, value) => {
      const { container } = render(
        <DynamicRecordField
          zone={NY}
          column={column}
          value={value}
          onChange={noop}
        />
      );
      await expectNoAxeViolations(container);
    }
  );

  it("has no axe violations showing a field error", async () => {
    const { container } = render(
      <DynamicRecordField
        zone={NY}
        column={col("name", "string", { required: true })}
        value=""
        onChange={noop}
        error="Name is required"
        touched={true}
      />
    );
    await expectNoAxeViolations(container);
  });
});

// ── Interaction ──────────────────────────────────────────────────────

describe("DynamicRecordField — interaction", () => {
  it("calls onChange with string value for text fields", async () => {
    render(
      <DynamicRecordField
        zone={NY}
        column={col("name", "string")}
        value=""
        onChange={noop}
      />
    );
    await userEvent.type(screen.getByLabelText("Name"), "hello");
    expect(noop).toHaveBeenCalledWith("name", "h");
  });

  it("calls onChange with string value for number fields", async () => {
    render(
      <DynamicRecordField
        zone={NY}
        column={col("age", "number")}
        value=""
        onChange={noop}
      />
    );
    await userEvent.type(screen.getByLabelText("Age"), "2");
    expect(noop).toHaveBeenCalledWith("age", "2");
  });

  it("calls onChange with boolean value for checkbox", async () => {
    render(
      <DynamicRecordField
        zone={NY}
        column={col("active", "boolean")}
        value={false}
        onChange={noop}
      />
    );
    await userEvent.click(screen.getByRole("checkbox"));
    expect(noop).toHaveBeenCalledWith("active", true);
  });

  it("calls onChange with string value for enum select", async () => {
    render(
      <DynamicRecordField
        zone={NY}
        column={col("status", "enum", { enumValues: ["active", "inactive"] })}
        value=""
        onChange={noop}
      />
    );
    await userEvent.click(screen.getByRole("combobox"));
    await userEvent.click(screen.getByText("active"));
    expect(noop).toHaveBeenCalledWith("status", "active");
  });

  it("disables input when disabled is true", () => {
    render(
      <DynamicRecordField
        zone={NY}
        column={col("name", "string")}
        value=""
        onChange={noop}
        disabled={true}
      />
    );
    expect(screen.getByLabelText("Name")).toBeDisabled();
  });

  it("passes inputRef to the underlying input", () => {
    const ref = React.createRef<HTMLInputElement>();
    render(
      <DynamicRecordField
        zone={NY}
        column={col("name", "string")}
        value=""
        onChange={noop}
        inputRef={ref}
      />
    );
    expect(ref.current).toBeInstanceOf(HTMLInputElement);
  });
});

describe("DynamicRecordField — Format (#1220)", () => {
  it("formats a JSON value when asked, never on blur", async () => {
    render(
      <DynamicRecordField
        zone={NY}
        column={col("meta", "json")}
        value='{"a":1,"b":[2]}'
        onChange={noop}
      />
    );
    fireEvent.blur(screen.getByLabelText("Meta"));
    expect(noop).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: /^format/i }));
    await waitFor(() =>
      expect(noop).toHaveBeenCalledWith(
        "meta",
        '{\n  "a": 1,\n  "b": [\n    2\n  ]\n}'
      )
    );
  });
});

// ── Unreadable stored value hint (#1410) ─────────────────────────────

describe("DynamicRecordField — hint", () => {
  const HINT =
    "The stored value couldn't be read as a date. Enter a date, or clear it.";

  it.each([
    ["string", "textbox"],
    ["number", "textbox"],
    ["json", "textbox"],
    ["boolean", "checkbox"],
  ] as const)("reads the hint as a %s field's description", (type, role) => {
    render(
      <DynamicRecordField
        zone={NY}
        column={col("due", type)}
        value={type === "boolean" ? null : ""}
        onChange={noop}
        hint={HINT}
      />
    );
    expect(screen.getByRole(role, { name: /Due/ })).toHaveAccessibleDescription(
      HINT
    );
  });

  it("reads the hint as a date field's description", () => {
    render(
      <DynamicRecordField
        zone={NY}
        column={col("due", "date")}
        value=""
        onChange={noop}
        hint={HINT}
      />
    );
    expect(screen.getByText(HINT)).toBeInTheDocument();
    const described = document.querySelector(
      `[aria-describedby~="${screen.getByText(HINT).id}"]`
    );
    expect(described).not.toBeNull();
  });

  it("shows the field error in place of the hint", () => {
    render(
      <DynamicRecordField
        zone={NY}
        column={col("due", "number")}
        value=""
        onChange={noop}
        hint={HINT}
        error="Must be a valid number"
        touched
      />
    );
    expect(screen.getByText("Must be a valid number")).toBeInTheDocument();
    expect(screen.queryByText(HINT)).not.toBeInTheDocument();
  });

  it.each(["number", "boolean"] as const)(
    "puts the hint action in the %s field's hint row",
    (type) => {
      render(
        <DynamicRecordField
          zone={NY}
          column={col("due", type)}
          value={type === "boolean" ? null : ""}
          onChange={noop}
          hint={HINT}
          hintAction={<button type="button">Act</button>}
        />
      );
      const hint = screen.getByText(HINT);
      expect(hint.parentElement).toContainElement(
        screen.getByRole("button", { name: "Act" })
      );
    }
  );

  it("keeps the hint action beside a field error", () => {
    render(
      <DynamicRecordField
        zone={NY}
        column={col("due", "number")}
        value=""
        onChange={noop}
        hint={HINT}
        hintAction={<button type="button">Act</button>}
        error="Must be a valid number"
        touched
      />
    );
    expect(
      screen.getByText("Must be a valid number").parentElement
    ).toContainElement(screen.getByRole("button", { name: "Act" }));
  });

  it("has no axe violations with a hint on a checkbox", async () => {
    const { container } = render(
      <DynamicRecordField
        zone={NY}
        column={col("flag", "boolean")}
        value={null}
        onChange={noop}
        hint={HINT}
      />
    );
    await expectNoAxeViolations(container);
  });
});
