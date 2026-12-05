import "@testing-library/jest-dom";
import { jest } from "@jest/globals";

import {
  render,
  screen,
  fireEvent,
  expectNoAxeViolations,
} from "../../../__tests__/test-utils";

import {
  PaginationLimitsFieldsUI,
  type PaginationLimitsFieldsUIProps,
} from "../PaginationLimitsFields.component";

function makeProps(
  overrides: Partial<PaginationLimitsFieldsUIProps> = {}
): PaginationLimitsFieldsUIProps {
  return {
    maxPages: "",
    maxRecords: "",
    onChange: jest.fn(),
    onBlur: jest.fn(),
    errors: {},
    touched: {},
    showMaxPages: true,
    ...overrides,
  };
}

describe("PaginationLimitsFieldsUI (#1164)", () => {
  it("renders both limits with the platform ceilings in their hints, with no axe violations", async () => {
    const { container } = render(<PaginationLimitsFieldsUI {...makeProps()} />);
    expect(
      screen.getByRole("textbox", { name: /max pages/i })
    ).toHaveAccessibleDescription(/up to 1,000\)/i);
    expect(
      screen.getByRole("textbox", { name: /max records/i })
    ).toHaveAccessibleDescription(/up to 1,000,000/i);
    await expectNoAxeViolations(container);
  });

  it("shows only Max records for a single-page endpoint", () => {
    render(
      <PaginationLimitsFieldsUI {...makeProps({ showMaxPages: false })} />
    );
    expect(
      screen.queryByRole("textbox", { name: /max pages/i })
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("textbox", { name: /max records/i })
    ).toBeInTheDocument();
  });

  it("reports edits and blurs by field", () => {
    const props = makeProps();
    render(<PaginationLimitsFieldsUI {...props} />);
    const pages = screen.getByRole("textbox", { name: /max pages/i });
    fireEvent.change(pages, { target: { value: "50" } });
    fireEvent.blur(pages);
    expect(props.onChange).toHaveBeenCalledWith("maxPages", "50");
    expect(props.onBlur).toHaveBeenCalledWith("maxPages");
  });

  it("shows a touched field's error in place of its hint, and marks it invalid", async () => {
    const { container } = render(
      <PaginationLimitsFieldsUI
        {...makeProps({
          maxPages: "5000",
          errors: {
            maxPages: "Max pages can't be more than 1,000, the platform limit.",
          },
          touched: { maxPages: true },
        })}
      />
    );
    const pages = screen.getByRole("textbox", { name: /max pages/i });
    expect(pages).toHaveAttribute("aria-invalid", "true");
    expect(pages).toHaveAccessibleDescription(
      "Max pages can't be more than 1,000, the platform limit."
    );
    await expectNoAxeViolations(container);
  });
});
