import React from "react";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { jest } from "@jest/globals";

import { BulkActionBar } from "../../ui/BulkActionBar";
import { IconName } from "../../ui/Icon";
import { expectNoAxeViolations } from "../axe.util";

const actions = (onDelete = jest.fn()) => [
  {
    id: "delete",
    label: "Delete",
    icon: IconName.Delete,
    color: "error" as const,
    gate: { kind: "allow" } as const,
    onSelect: onDelete,
  },
  {
    id: "edit",
    label: "Edit",
    icon: IconName.Edit,
    gate: {
      kind: "disable",
      reason: "An import is running on this entity.",
    } as const,
    onSelect: jest.fn(),
  },
];

describe("BulkActionBar (#1304)", () => {
  it("shows nothing visible and keeps a quiet live region with no selection", () => {
    render(
      <BulkActionBar
        count={0}
        allMatching={false}
        actions={actions()}
        onClear={jest.fn()}
      />
    );
    expect(screen.queryByRole("button", { name: "Delete" })).toBeNull();
    expect(screen.getByRole("status")).toHaveTextContent("");
  });

  it("announces the count, and all matching", () => {
    const { rerender } = render(
      <BulkActionBar
        count={3}
        allMatching={false}
        actions={actions()}
        onClear={jest.fn()}
      />
    );
    expect(screen.getByRole("status")).toHaveTextContent("3 selected");
    rerender(
      <BulkActionBar
        count={12408}
        allMatching
        actions={actions()}
        onClear={jest.fn()}
      />
    );
    expect(screen.getByRole("status")).toHaveTextContent("All 12,408 selected");
  });

  it("runs an allowed action and keeps a disabled one focusable with its reason", async () => {
    const onDelete = jest.fn();
    render(
      <BulkActionBar
        count={2}
        allMatching={false}
        actions={actions(onDelete)}
        onClear={jest.fn()}
      />
    );
    await userEvent.click(screen.getByRole("button", { name: "Delete" }));
    expect(onDelete).toHaveBeenCalledTimes(1);
    const edit = screen.getByRole("button", { name: "Edit" });
    expect(edit).toHaveAttribute("aria-disabled", "true");
    expect(edit).toHaveAccessibleDescription(
      "An import is running on this entity."
    );
    edit.focus();
    expect(edit).toHaveFocus();
  });

  it("colours an action as its item says, primary by default", () => {
    render(
      <BulkActionBar
        count={2}
        allMatching={false}
        actions={actions()}
        onClear={jest.fn()}
      />
    );
    expect(screen.getByRole("button", { name: "Delete" }).className).toMatch(
      /MuiButton-colorError/
    );
    expect(screen.getByRole("button", { name: "Edit" }).className).toMatch(
      /MuiButton-colorPrimary/
    );
  });

  it("hides an action whose gate is hide", () => {
    render(
      <BulkActionBar
        count={1}
        allMatching={false}
        actions={[{ ...actions()[0], gate: { kind: "hide" } }]}
        onClear={jest.fn()}
      />
    );
    expect(screen.queryByRole("button", { name: "Delete" })).toBeNull();
  });

  it("while pending, every action reads as starting and does nothing", async () => {
    const onDelete = jest.fn();
    render(
      <BulkActionBar
        count={2}
        allMatching={false}
        actions={actions(onDelete)}
        onClear={jest.fn()}
        pending
      />
    );
    const del = screen.getByRole("button", { name: "Delete" });
    expect(del).toHaveAttribute("aria-disabled", "true");
    expect(del).toHaveAccessibleDescription("Starting…");
    await userEvent.click(del);
    expect(onDelete).not.toHaveBeenCalled();
  });

  it("renders the trailing slot and clears", async () => {
    const onClear = jest.fn();
    render(
      <BulkActionBar
        count={2}
        allMatching={false}
        actions={actions()}
        onClear={onClear}
        trailing={<button type="button">Export selected</button>}
      />
    );
    expect(
      screen.getByRole("button", { name: "Export selected" })
    ).toBeInTheDocument();
    await userEvent.click(
      screen.getByRole("button", { name: "Clear selection" })
    );
    expect(onClear).toHaveBeenCalledTimes(1);
  });

  it("has no axe violations", async () => {
    const { container } = render(
      <BulkActionBar
        count={2}
        allMatching={false}
        actions={actions()}
        onClear={jest.fn()}
      />
    );
    await expectNoAxeViolations(container);
  });
});
