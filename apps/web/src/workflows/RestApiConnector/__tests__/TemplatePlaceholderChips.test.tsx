import "@testing-library/jest-dom";
import { jest } from "@jest/globals";
import userEvent from "@testing-library/user-event";

import {
  render,
  screen,
  fireEvent,
  expectNoAxeViolations,
} from "../../../__tests__/test-utils";

import { TemplatePlaceholderChipsUI } from "../TemplatePlaceholderChips.component";

describe("TemplatePlaceholderChipsUI (#1164)", () => {
  it("renders a named chip per placeholder in a named group, with no axe violations", async () => {
    const { container } = render(
      <TemplatePlaceholderChipsUI
        placeholders={["cursor", "pageNumber"]}
        onInsert={jest.fn()}
      />
    );
    expect(
      screen.getByRole("group", { name: /insert a placeholder/i })
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /insert \{\{cursor\}\}/i })
    ).toHaveTextContent("{{cursor}}");
    expect(
      screen.getByRole("button", {
        name: /insert \{\{pageNumber\}\}, the page number/i,
      })
    ).toBeInTheDocument();
    await expectNoAxeViolations(container);
  });

  it("inserts the clicked placeholder", async () => {
    const onInsert = jest.fn();
    render(
      <TemplatePlaceholderChipsUI
        placeholders={["cursor", "pageNumber"]}
        onInsert={onInsert}
      />
    );
    await userEvent.click(
      screen.getByRole("button", { name: /insert \{\{pageNumber\}\}/i })
    );
    expect(onInsert).toHaveBeenCalledWith("pageNumber");
  });

  it("doesn't take focus on a mouse press, so the field keeps its caret", () => {
    render(
      <TemplatePlaceholderChipsUI
        placeholders={["cursor"]}
        onInsert={jest.fn()}
      />
    );
    const chip = screen.getByRole("button", { name: /insert \{\{cursor\}\}/i });
    expect(fireEvent.mouseDown(chip)).toBe(false);
  });
});
