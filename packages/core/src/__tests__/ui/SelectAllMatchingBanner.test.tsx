import React from "react";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { jest } from "@jest/globals";

import { SelectAllMatchingBanner } from "../../ui/SelectAllMatchingBanner";
import { expectNoAxeViolations } from "../axe.util";

describe("SelectAllMatchingBanner (#1304)", () => {
  it("offers to select every matching row", async () => {
    const onSelectAllMatching = jest.fn();
    render(
      <SelectAllMatchingBanner
        pageCount={50}
        totalMatching={12408}
        allMatching={false}
        onSelectAllMatching={onSelectAllMatching}
        onClear={jest.fn()}
      />
    );
    expect(
      screen.getByText("All 50 on this page are selected.")
    ).toBeInTheDocument();
    await userEvent.click(
      screen.getByRole("button", { name: "Select all 12,408 matching" })
    );
    expect(onSelectAllMatching).toHaveBeenCalledTimes(1);
  });

  it("says when every matching row is selected and clears", async () => {
    const onClear = jest.fn();
    render(
      <SelectAllMatchingBanner
        pageCount={50}
        totalMatching={12408}
        allMatching
        onSelectAllMatching={jest.fn()}
        onClear={onClear}
      />
    );
    expect(
      screen.getByText("All 12,408 matching are selected.")
    ).toBeInTheDocument();
    const clear = screen.getByRole("button", { name: "Clear selection" });
    // The X is decorative: the button is still named by its text.
    expect(clear.querySelector("svg")).not.toBeNull();
    await userEvent.click(clear);
    expect(onClear).toHaveBeenCalledTimes(1);
  });

  it("renders nothing when the page holds every match", () => {
    const { container } = render(
      <SelectAllMatchingBanner
        pageCount={20}
        totalMatching={20}
        allMatching={false}
        onSelectAllMatching={jest.fn()}
        onClear={jest.fn()}
      />
    );
    expect(container).toBeEmptyDOMElement();
  });

  it("has no axe violations", async () => {
    const { container } = render(
      <SelectAllMatchingBanner
        pageCount={50}
        totalMatching={12408}
        allMatching={false}
        onSelectAllMatching={jest.fn()}
        onClear={jest.fn()}
      />
    );
    await expectNoAxeViolations(container);
  });
});
