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

  it("only says so when every matching row is selected: the bar clears", () => {
    render(
      <SelectAllMatchingBanner
        pageCount={50}
        totalMatching={12408}
        allMatching
        onSelectAllMatching={jest.fn()}
      />
    );
    expect(
      screen.getByText("All 12,408 matching are selected.")
    ).toBeInTheDocument();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("renders nothing when the page holds every match", () => {
    const { container } = render(
      <SelectAllMatchingBanner
        pageCount={20}
        totalMatching={20}
        allMatching={false}
        onSelectAllMatching={jest.fn()}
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
      />
    );
    await expectNoAxeViolations(container);
  });
});
