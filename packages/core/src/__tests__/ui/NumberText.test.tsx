import React from "react";
import { render, screen } from "@testing-library/react";

import { NumberText } from "../../ui/NumberText";
import { expectNoAxeViolations } from "../axe.util";

describe("NumberText (#1349)", () => {
  it("shows the value by the display rule", async () => {
    const { container } = render(
      <NumberText
        value="1200"
        display={{
          scale: 0,
          unit: {
            currency: null,
            named: { key: "sqft", label: "Square feet", suffix: "sq ft" },
            label: "sq ft",
          },
        }}
        locale="en-US"
      />
    );
    expect(container.textContent).toBe("1,200\u00a0sq ft");
    await expectNoAxeViolations(container);
  });

  it("names a currency for screen readers", () => {
    render(
      <NumberText
        value="1234.5"
        display={{
          scale: 2,
          unit: { currency: "USD", named: null, label: "USD" },
        }}
        locale="en-US"
      />
    );
    expect(screen.getByText("$1,234.50", { exact: false })).toBeInTheDocument();
    expect(
      screen.getByText("(US dollar)", { exact: false })
    ).toBeInTheDocument();
  });

  it("adds no currency name to a unitless number", () => {
    const { container } = render(
      <NumberText
        value="5"
        display={{ scale: null, unit: null }}
        locale="en-US"
      />
    );
    expect(container).toHaveTextContent(/^5$/);
  });
});
