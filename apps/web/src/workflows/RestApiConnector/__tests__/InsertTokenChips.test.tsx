import "@testing-library/jest-dom";
import { jest } from "@jest/globals";
import userEvent from "@testing-library/user-event";

import {
  render,
  screen,
  fireEvent,
  expectNoAxeViolations,
} from "../../../__tests__/test-utils";

import { InsertTokenChipsUI } from "../InsertTokenChips.component";

const TOKENS = [
  { token: "$first", description: "the page size" },
  { token: "$after", description: "the cursor to start after" },
];

describe("InsertTokenChipsUI (#1164)", () => {
  it("renders a named chip per token in a named group, with no axe violations", async () => {
    const { container } = render(
      <InsertTokenChipsUI
        tokens={TOKENS}
        groupLabel="Insert a variable"
        onInsert={jest.fn()}
      />
    );
    expect(
      screen.getByRole("group", { name: "Insert a variable" })
    ).toBeInTheDocument();
    const chip = screen.getByRole("button", {
      name: "Insert $after, the cursor to start after",
    });
    expect(chip).toHaveTextContent("$after");
    expect(chip.querySelector("code")).not.toBeNull();
    await expectNoAxeViolations(container);
  });

  it("inserts the clicked token", async () => {
    const onInsert = jest.fn();
    render(
      <InsertTokenChipsUI
        tokens={TOKENS}
        groupLabel="Insert a variable"
        onInsert={onInsert}
      />
    );
    await userEvent.click(
      screen.getByRole("button", { name: /insert \$first/i })
    );
    expect(onInsert).toHaveBeenCalledWith("$first");
  });

  it("doesn't take focus on a mouse press, so the field keeps its caret", () => {
    render(
      <InsertTokenChipsUI
        tokens={TOKENS}
        groupLabel="Insert a variable"
        onInsert={jest.fn()}
      />
    );
    expect(
      fireEvent.mouseDown(
        screen.getByRole("button", { name: /insert \$first/i })
      )
    ).toBe(false);
  });
});
