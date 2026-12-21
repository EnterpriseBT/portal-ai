import { jest } from "@jest/globals";
import { render, screen, within, expectNoAxeViolations } from "./test-utils";
import userEvent from "@testing-library/user-event";
import { AdvancedFilterBuilderUI } from "../components/AdvancedFilterBuilder.component";

import type { AdvancedFilterBuilderProps } from "../components/AdvancedFilterBuilder.component";
import type {
  FilterExpression,
  ResolvedColumn,
} from "@portalai/core/contracts";
import type { DisplayZone } from "@portalai/core/utils";

// #1407: a fixed viewer zone, so times render the same on any runner.
const NY: DisplayZone = { timeZone: "America/New_York", fallback: false };

// ── Test data ───────────────────────────────────────────────────────

const columnDefs: ResolvedColumn[] = [
  {
    key: "name",
    normalizedKey: "name",
    label: "Name",
    type: "string",
    required: false,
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
    key: "created_at",
    normalizedKey: "created_at",
    label: "Created At",
    type: "date",
    required: false,
    enumValues: null,
    defaultValue: null,
    validationPattern: null,
    canonicalFormat: null,
    format: null,
  },
  {
    key: "status",
    normalizedKey: "status",
    label: "Status",
    type: "enum",
    required: false,
    enumValues: null,
    defaultValue: null,
    validationPattern: null,
    canonicalFormat: null,
    format: null,
  },
];

const emptyExpression: FilterExpression = {
  combinator: "and",
  conditions: [],
};

const singleConditionExpr: FilterExpression = {
  combinator: "and",
  conditions: [{ field: "name", operator: "eq", value: "Alice" }],
};

const multiConditionExpr: FilterExpression = {
  combinator: "and",
  conditions: [
    { field: "name", operator: "eq", value: "Alice" },
    { field: "age", operator: "gt", value: 18 },
  ],
};

const nestedExpr: FilterExpression = {
  combinator: "and",
  conditions: [
    { field: "name", operator: "eq", value: "Alice" },
    {
      combinator: "or",
      conditions: [
        { field: "status", operator: "eq", value: "active" },
        { field: "status", operator: "eq", value: "trial" },
      ],
    },
  ],
};

const seenAt: ResolvedColumn = {
  key: "seen_at",
  normalizedKey: "seen_at",
  label: "Seen at",
  type: "datetime",
  required: false,
  enumValues: null,
  defaultValue: null,
  validationPattern: null,
  canonicalFormat: null,
  format: null,
};

function makeProps(
  overrides: Partial<AdvancedFilterBuilderProps> = {}
): AdvancedFilterBuilderProps {
  return {
    expression: emptyExpression,
    onChange: jest.fn(),
    columnDefinitions: columnDefs,
    ...overrides,
  };
}

// ── Rendering ───────────────────────────────────────────────────────

describe("AdvancedFilterBuilderUI", () => {
  describe("empty state", () => {
    it("should render the AND/OR toggle", () => {
      render(<AdvancedFilterBuilderUI zone={NY} {...makeProps()} />);
      expect(screen.getByText("AND")).toBeInTheDocument();
      expect(screen.getByText("OR")).toBeInTheDocument();
    });

    it("should render add condition and add group buttons", () => {
      render(<AdvancedFilterBuilderUI zone={NY} {...makeProps()} />);
      expect(screen.getByText("Condition")).toBeInTheDocument();
      expect(screen.getByText("Group")).toBeInTheDocument();
    });

    it("should show message when no column definitions", () => {
      render(
        <AdvancedFilterBuilderUI
          zone={NY}
          {...makeProps({ columnDefinitions: [] })}
        />
      );
      expect(screen.getByText(/no columns available/i)).toBeInTheDocument();
    });
  });

  describe("with conditions", () => {
    it("should render condition rows for each condition", () => {
      render(
        <AdvancedFilterBuilderUI
          zone={NY}
          {...makeProps({ expression: multiConditionExpr })}
        />
      );
      // Each condition has a column select — check "name" and "age" (normalizedKey values)
      expect(screen.getByText("name")).toBeInTheDocument();
      expect(screen.getByText("age")).toBeInTheDocument();
    });

    it("should render operator selects with type-appropriate operators", () => {
      render(
        <AdvancedFilterBuilderUI
          zone={NY}
          {...makeProps({
            expression: {
              combinator: "and",
              conditions: [{ field: "active", operator: "eq", value: true }],
            },
          })}
        />
      );
      // Boolean only has "is" and "is not"
      expect(screen.getByText("is")).toBeInTheDocument();
    });

    it("should render nested groups", () => {
      render(
        <AdvancedFilterBuilderUI
          zone={NY}
          {...makeProps({ expression: nestedExpr })}
        />
      );
      // Should have multiple AND/OR toggles (root + nested)
      const andButtons = screen.getAllByText("AND");
      expect(andButtons.length).toBeGreaterThanOrEqual(2);
    });
  });

  describe("add condition", () => {
    it("should call onChange with a new condition when add condition is clicked", async () => {
      const user = userEvent.setup();
      const onChange = jest.fn();
      render(
        <AdvancedFilterBuilderUI zone={NY} {...makeProps({ onChange })} />
      );

      await user.click(screen.getByText("Condition"));

      expect(onChange).toHaveBeenCalledTimes(1);
      const newExpr = onChange.mock.calls[0][0] as FilterExpression;
      expect(newExpr.conditions).toHaveLength(1);
      expect(newExpr.conditions[0]).toHaveProperty("field", "name");
      expect(newExpr.conditions[0]).toHaveProperty("operator", "eq");
    });
  });

  describe("add group", () => {
    it("should call onChange with a new nested group when add group is clicked", async () => {
      const user = userEvent.setup();
      const onChange = jest.fn();
      render(
        <AdvancedFilterBuilderUI zone={NY} {...makeProps({ onChange })} />
      );

      await user.click(screen.getByText("Group"));

      expect(onChange).toHaveBeenCalledTimes(1);
      const newExpr = onChange.mock.calls[0][0] as FilterExpression;
      expect(newExpr.conditions).toHaveLength(1);
      const nestedGroup = newExpr.conditions[0];
      expect(nestedGroup).toHaveProperty("combinator", "and");
    });
  });

  describe("remove condition", () => {
    it("should call onChange without the removed condition", async () => {
      const user = userEvent.setup();
      const onChange = jest.fn();
      render(
        <AdvancedFilterBuilderUI
          zone={NY}
          {...makeProps({ expression: singleConditionExpr, onChange })}
        />
      );

      // The delete button for the condition row
      const deleteButtons = screen
        .getAllByRole("button")
        .filter((btn) =>
          btn.querySelector('[data-testid="DeleteOutlineIcon"]')
        );
      expect(deleteButtons.length).toBeGreaterThanOrEqual(1);

      await user.click(deleteButtons[0]);

      expect(onChange).toHaveBeenCalledTimes(1);
      const newExpr = onChange.mock.calls[0][0] as FilterExpression;
      expect(newExpr.conditions).toHaveLength(0);
    });
  });

  describe("combinator toggle", () => {
    it("should switch from AND to OR when OR is clicked", async () => {
      const user = userEvent.setup();
      const onChange = jest.fn();
      render(
        <AdvancedFilterBuilderUI
          zone={NY}
          {...makeProps({
            expression: singleConditionExpr,
            onChange,
          })}
        />
      );

      await user.click(screen.getAllByText("OR")[0]);

      expect(onChange).toHaveBeenCalledTimes(1);
      const newExpr = onChange.mock.calls[0][0] as FilterExpression;
      expect(newExpr.combinator).toBe("or");
    });
  });

  describe("max depth enforcement", () => {
    it("should disable add group button when max depth reached", () => {
      // Build expression at depth 4 (MAX_FILTER_DEPTH)
      const deepExpr: FilterExpression = {
        combinator: "and",
        conditions: [
          {
            combinator: "or",
            conditions: [
              {
                combinator: "and",
                conditions: [
                  {
                    combinator: "or",
                    conditions: [{ field: "name", operator: "eq", value: "x" }],
                  },
                ],
              },
            ],
          },
        ],
      };

      render(
        <AdvancedFilterBuilderUI
          zone={NY}
          {...makeProps({ expression: deepExpr })}
        />
      );

      // The innermost "Group" button should be disabled
      const groupButtons = screen.getAllByText("Group");
      const lastGroupButton = groupButtons[groupButtons.length - 1];
      expect(lastGroupButton.closest("button")).toBeDisabled();
    });
  });

  describe("max conditions enforcement", () => {
    it("should disable add condition button when max conditions reached", () => {
      const conditions = Array.from({ length: 20 }, (_, i) => ({
        field: "name",
        operator: "eq" as const,
        value: `v${i}`,
      }));
      const maxExpr: FilterExpression = {
        combinator: "and",
        conditions,
      };

      render(
        <AdvancedFilterBuilderUI
          zone={NY}
          {...makeProps({ expression: maxExpr })}
        />
      );

      const conditionButtons = screen.getAllByText("Condition");
      conditionButtons.forEach((btn) => {
        expect(btn.closest("button")).toBeDisabled();
      });
    });
  });

  describe("value inputs by type", () => {
    it("should render a text input for string columns", () => {
      render(
        <AdvancedFilterBuilderUI
          zone={NY}
          {...makeProps({ expression: singleConditionExpr })}
        />
      );
      // There should be a text input with the value "Alice"
      const input = screen.getByDisplayValue("Alice");
      expect(input).toBeInTheDocument();
      expect(input).toHaveAttribute("type", "text");
    });

    it("should render a number input for number columns", () => {
      render(
        <AdvancedFilterBuilderUI
          zone={NY}
          {...makeProps({
            expression: {
              combinator: "and",
              conditions: [{ field: "age", operator: "gt", value: 25 }],
            },
          })}
        />
      );
      const input = screen.getByDisplayValue("25");
      expect(input).toBeInTheDocument();
      expect(input).toHaveAttribute("type", "number");
    });

    it("should render a switch for boolean columns", () => {
      render(
        <AdvancedFilterBuilderUI
          zone={NY}
          {...makeProps({
            expression: {
              combinator: "and",
              conditions: [{ field: "active", operator: "eq", value: true }],
            },
          })}
        />
      );
      expect(screen.getByText("True")).toBeInTheDocument();
    });

    it("should render the core date field for date columns (#1398)", () => {
      render(
        <AdvancedFilterBuilderUI
          zone={NY}
          {...makeProps({
            expression: {
              combinator: "and",
              conditions: [
                { field: "created_at", operator: "eq", value: "2024-01-15" },
              ],
            },
          })}
        />
      );
      const field = screen.getByRole("group", { name: "Value" });
      expect(
        within(field)
          .getAllByRole("spinbutton")
          .map((s) => s.textContent)
      ).toEqual(["15", "Jan", "2024"]);
    });

    it("should not render value input for is_empty operator", () => {
      render(
        <AdvancedFilterBuilderUI
          zone={NY}
          {...makeProps({
            expression: {
              combinator: "and",
              conditions: [
                { field: "name", operator: "is_empty", value: null },
              ],
            },
          })}
        />
      );
      // No text input should be rendered for the value
      expect(screen.queryByPlaceholderText("Value")).not.toBeInTheDocument();
    });

    it("should render two number inputs for between operator on number", () => {
      render(
        <AdvancedFilterBuilderUI
          zone={NY}
          {...makeProps({
            expression: {
              combinator: "and",
              conditions: [
                { field: "age", operator: "between", value: ["10", "50"] },
              ],
            },
          })}
        />
      );
      expect(screen.getByPlaceholderText("Min")).toBeInTheDocument();
      expect(screen.getByPlaceholderText("Max")).toBeInTheDocument();
    });
  });
});

// #793: every control is named, within a group per condition.
describe("AdvancedFilterBuilderUI accessibility (#793)", () => {
  it("names each condition's group and its column, operator and value", () => {
    render(
      <AdvancedFilterBuilderUI
        zone={NY}
        {...makeProps({ expression: multiConditionExpr })}
      />
    );
    const second = screen.getByRole("group", { name: "Condition 2" });
    expect(
      within(second).getByRole("combobox", { name: "Column" })
    ).toBeInTheDocument();
    expect(
      within(second).getByRole("combobox", { name: "Operator" })
    ).toBeInTheDocument();
    expect(
      within(second).getByRole("spinbutton", { name: "Value" })
    ).toBeInTheDocument();
    expect(
      screen.getByRole("group", { name: "Condition 1" })
    ).toBeInTheDocument();
  });

  it.each([
    ["number", "age", "spinbutton"],
    ["date", "created_at", "group"],
    ["datetime", "seen_at", "group"],
  ] as const)(
    "names a %s between's two fields Minimum and Maximum",
    (_type, field, role) => {
      render(
        <AdvancedFilterBuilderUI
          zone={NY}
          {...makeProps({
            columnDefinitions: [...columnDefs, seenAt],
            expression: {
              combinator: "and",
              conditions: [{ field, operator: "between", value: ["", ""] }],
            },
          })}
        />
      );
      expect(screen.getByRole(role, { name: "Minimum" })).toBeInTheDocument();
      expect(screen.getByRole(role, { name: "Maximum" })).toBeInTheDocument();
    }
  );

  it("names the AND/OR toggle", () => {
    render(<AdvancedFilterBuilderUI zone={NY} {...makeProps()} />);
    expect(screen.getByRole("group", { name: "Match" })).toBeInTheDocument();
  });

  it("has no axe violations with nested groups", async () => {
    const { container } = render(
      <AdvancedFilterBuilderUI
        zone={NY}
        {...makeProps({ expression: nestedExpr })}
      />
    );
    await expectNoAxeViolations(container);
  });

  it("has no axe violations with between and empty operators", async () => {
    const { container } = render(
      <AdvancedFilterBuilderUI
        zone={NY}
        {...makeProps({
          expression: {
            combinator: "and",
            conditions: [
              { field: "age", operator: "between", value: ["1", "2"] },
              { field: "created_at", operator: "between", value: ["", ""] },
              { field: "name", operator: "is_empty", value: null },
              { field: "active", operator: "eq", value: true },
            ],
          },
        })}
      />
    );
    await expectNoAxeViolations(container);
  });
});

// ── Date and date-time values (#1398) ───────────────────────────────

describe("AdvancedFilterBuilderUI — date values (#1398)", () => {
  const user = userEvent.setup();

  // #1398 adversarial: a between's two dates were kept under ">" and sent
  // as an array, which the API answered with a 500.
  it.each([
    ["between", ">", ["2024-01-01", "2024-12-31"], ""],
    [">", "between", "2024-01-01", ["", ""]],
  ])(
    "resets the value when the operator goes from %s to %s",
    async (from, to, value, reset) => {
      const onChange = jest.fn<(e: FilterExpression) => void>();
      const operator = from === ">" ? "gt" : "between";
      render(
        <AdvancedFilterBuilderUI
          zone={NY}
          {...makeProps({
            onChange,
            expression: {
              combinator: "and",
              conditions: [{ field: "created_at", operator, value }],
            },
          })}
        />
      );
      await user.click(screen.getByRole("combobox", { name: "Operator" }));
      await user.click(await screen.findByRole("option", { name: to }));
      expect(onChange).toHaveBeenLastCalledWith({
        combinator: "and",
        conditions: [
          {
            field: "created_at",
            operator: to === ">" ? "gt" : "between",
            value: reset,
          },
        ],
      });
    }
  );

  it("keeps the value when the operator takes the same shape", async () => {
    const onChange = jest.fn<(e: FilterExpression) => void>();
    render(
      <AdvancedFilterBuilderUI
        zone={NY}
        {...makeProps({
          onChange,
          expression: {
            combinator: "and",
            conditions: [
              { field: "created_at", operator: "gt", value: "2024-01-01" },
            ],
          },
        })}
      />
    );
    await user.click(screen.getByRole("combobox", { name: "Operator" }));
    await user.click(await screen.findByRole("option", { name: "<" }));
    expect(onChange).toHaveBeenLastCalledWith({
      combinator: "and",
      conditions: [
        { field: "created_at", operator: "lt", value: "2024-01-01" },
      ],
    });
  });

  it("stores a between edit as [min, max]", async () => {
    const onChange = jest.fn<(e: FilterExpression) => void>();
    render(
      <AdvancedFilterBuilderUI
        zone={NY}
        {...makeProps({
          onChange,
          expression: {
            combinator: "and",
            conditions: [
              {
                field: "created_at",
                operator: "between",
                value: ["2024-01-01", ""],
              },
            ],
          },
        })}
      />
    );
    const max = screen.getByRole("group", { name: "Maximum" });
    await user.click(within(max).getByRole("spinbutton", { name: "Day" }));
    await user.keyboard("31Dec2024");
    expect(onChange).toHaveBeenLastCalledWith({
      combinator: "and",
      conditions: [
        {
          field: "created_at",
          operator: "between",
          value: ["2024-01-01", "2024-12-31"],
        },
      ],
    });
  });

  it("takes a date-time value in the viewer's zone, with its offset (#1407)", async () => {
    const onChange = jest.fn<(e: FilterExpression) => void>();
    render(
      <AdvancedFilterBuilderUI
        zone={NY}
        {...makeProps({
          onChange,
          columnDefinitions: [...columnDefs, seenAt],
          expression: {
            combinator: "and",
            conditions: [{ field: "seen_at", operator: "gt", value: "" }],
          },
        })}
      />
    );
    const field = screen.getByRole("group", { name: "Value" });
    await user.click(within(field).getByRole("spinbutton", { name: "Day" }));
    await user.keyboard("01Feb20251430");
    expect(onChange).toHaveBeenLastCalledWith({
      combinator: "and",
      conditions: [
        {
          field: "seen_at",
          operator: "gt",
          value: "2025-02-01T14:30:00-05:00",
        },
      ],
    });
    expect(field).toHaveTextContent(/EST/);
  });

  const invalid: FilterExpression = {
    combinator: "and",
    conditions: [{ field: "created_at", operator: "gt", value: "invalid" }],
  };

  it("shows an incomplete date's error once the field is left", async () => {
    render(
      <>
        <AdvancedFilterBuilderUI
          zone={NY}
          {...makeProps({ expression: invalid })}
        />
        <button type="button">Elsewhere</button>
      </>
    );
    expect(screen.queryByText("Enter a date")).not.toBeInTheDocument();
    await user.click(screen.getByRole("spinbutton", { name: "Day" }));
    await user.click(screen.getByRole("button", { name: "Elsewhere" }));
    expect(screen.getByText("Enter a date")).toBeInTheDocument();
    expect(screen.getByRole("group", { name: "Value" })).toHaveAttribute(
      "aria-invalid",
      "true"
    );
  });

  it("shows every incomplete date's error under showErrors", () => {
    render(
      <AdvancedFilterBuilderUI
        zone={NY}
        {...makeProps({ expression: invalid, showErrors: true })}
      />
    );
    expect(screen.getByText("Enter a date")).toBeInTheDocument();
  });

  it("has no axe violations with a date's calendar open", async () => {
    render(
      <AdvancedFilterBuilderUI
        zone={NY}
        {...makeProps({
          expression: {
            combinator: "and",
            conditions: [
              { field: "created_at", operator: "eq", value: "2024-01-15" },
            ],
          },
        })}
      />
    );
    await user.click(screen.getByRole("button", { name: /Choose date/ }));
    await screen.findByRole("grid");
    await expectNoAxeViolations(document.body);
  });
});
