import React from "react";
import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { jest } from "@jest/globals";

import { BulkActionBar } from "../../ui/BulkActionBar";
import { GatedButton } from "../../ui/GatedButton";
import { expectNoAxeViolations } from "../axe.util";

const lockGate = {
  kind: "disable",
  reason: "An import is running on this entity.",
} as const;

describe("BulkActionBar (#1304)", () => {
  it("shows nothing visible and keeps a quiet live region with no selection", () => {
    render(
      <BulkActionBar count={0} allMatching={false} onClear={jest.fn()}>
        <button type="button">Delete</button>
      </BulkActionBar>
    );
    expect(screen.queryByRole("button", { name: "Delete" })).toBeNull();
    expect(screen.getByRole("status")).toHaveTextContent("");
  });

  it("announces the count, and all matching", () => {
    const { rerender } = render(
      <BulkActionBar count={3} allMatching={false} onClear={jest.fn()} />
    );
    expect(screen.getByRole("status")).toHaveTextContent("3 selected");
    rerender(<BulkActionBar count={12408} allMatching onClear={jest.fn()} />);
    expect(screen.getByRole("status")).toHaveTextContent("All 12,408 selected");
  });

  it("renders plain children as given", () => {
    render(
      <BulkActionBar count={2} allMatching={false} onClear={jest.fn()}>
        <GatedButton color="error">Delete</GatedButton>
        <button type="button">Export selected</button>
      </BulkActionBar>
    );
    expect(screen.getByRole("button", { name: "Delete" }).className).toMatch(
      /MuiButton-colorError/
    );
    expect(
      screen.getByRole("button", { name: "Export selected" })
    ).toBeInTheDocument();
  });

  it("feeds a render function the selection and its handlers", async () => {
    const onClear = jest.fn();
    const seen = jest.fn();
    render(
      <BulkActionBar count={4} allMatching onClear={onClear}>
        {(bar) => {
          seen({
            count: bar.count,
            allMatching: bar.allMatching,
            pending: bar.pending,
          });
          return <GatedButton onClick={bar.clear}>Done</GatedButton>;
        }}
      </BulkActionBar>
    );
    expect(seen).toHaveBeenLastCalledWith({
      count: 4,
      allMatching: true,
      pending: false,
    });
    await userEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(onClear).toHaveBeenCalledTimes(1);
  });

  it("run holds every action's gate at Starting… until its promise settles", async () => {
    let finish!: () => void;
    const start = jest.fn(
      () => new Promise<void>((resolve) => (finish = resolve))
    );
    const other = jest.fn();
    render(
      <BulkActionBar count={2} allMatching={false} onClear={jest.fn()}>
        {(bar) => (
          <>
            <GatedButton gate={bar.gate()} onClick={bar.run(start)}>
              Delete
            </GatedButton>
            <GatedButton gate={bar.gate(lockGate)} onClick={other}>
              Edit
            </GatedButton>
            <GatedButton gate={bar.gate({ kind: "hide" })}>Hidden</GatedButton>
          </>
        )}
      </BulkActionBar>
    );
    expect(
      screen.getByRole("button", { name: "Edit" })
    ).toHaveAccessibleDescription(lockGate.reason);
    expect(screen.queryByRole("button", { name: "Hidden" })).toBeNull();

    const del = screen.getByRole("button", { name: "Delete" });
    await userEvent.click(del);
    expect(start).toHaveBeenCalledTimes(1);
    expect(del).toHaveAttribute("aria-disabled", "true");
    expect(del).toHaveAccessibleDescription("Starting…");
    expect(
      screen.getByRole("button", { name: "Edit" })
    ).toHaveAccessibleDescription("Starting…");
    // A second activation while starting does nothing.
    await userEvent.click(del);
    expect(start).toHaveBeenCalledTimes(1);
    // A hidden action stays hidden: the permission outranks the state.
    expect(screen.queryByRole("button", { name: "Hidden" })).toBeNull();

    await act(async () => finish());
    expect(del).not.toHaveAttribute("aria-disabled");
    expect(
      screen.getByRole("button", { name: "Edit" })
    ).toHaveAccessibleDescription(lockGate.reason);
  });

  it("run releases the gates when the action fails", async () => {
    render(
      <BulkActionBar count={1} allMatching={false} onClear={jest.fn()}>
        {(bar) => (
          <GatedButton
            gate={bar.gate()}
            onClick={bar.run(() => Promise.reject(new Error("no")))}
          >
            Delete
          </GatedButton>
        )}
      </BulkActionBar>
    );
    await userEvent.click(screen.getByRole("button", { name: "Delete" }));
    expect(screen.getByRole("button", { name: "Delete" })).not.toHaveAttribute(
      "aria-disabled"
    );
  });

  it("clears", async () => {
    const onClear = jest.fn();
    render(<BulkActionBar count={2} allMatching={false} onClear={onClear} />);
    const clear = screen.getByRole("button", { name: "Clear selection" });
    // The X is decorative: the button is still named by its text.
    expect(clear.querySelector("svg")).not.toBeNull();
    await userEvent.click(clear);
    expect(onClear).toHaveBeenCalledTimes(1);
  });

  it("has no axe violations", async () => {
    const { container } = render(
      <BulkActionBar count={2} allMatching={false} onClear={jest.fn()}>
        {(bar) => (
          <>
            <GatedButton gate={bar.gate(lockGate)}>Edit</GatedButton>
            <GatedButton color="error" gate={bar.gate()}>
              Delete
            </GatedButton>
          </>
        )}
      </BulkActionBar>
    );
    await expectNoAxeViolations(container);
  });
});
