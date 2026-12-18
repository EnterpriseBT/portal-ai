import { jest } from "@jest/globals";
import userEvent from "@testing-library/user-event";

const { render, screen, expectNoAxeViolations, within, waitFor } =
  await import("./test-utils");
const { PinAccessDialogUI } =
  await import("../components/PinAccessDialog.component");

const GROUPS = [
  { value: "g-1", label: "Finance analysts" },
  { value: "g-2", label: "Field operations" },
];
const ROWS = {
  kind: "rows" as const,
  rows: [{ name: "big" }, { name: "small" }],
  truncated: false,
};

const props = () => ({
  open: true,
  onClose: jest.fn(),
  mode: "user" as const,
  definerName: "Ana",
  viewerIsDefiner: true,
  canPublish: true,
  canWrite: true,
  onSearchGroups: jest.fn(async (q: string) =>
    GROUPS.filter((g) => g.label.toLowerCase().includes(q.toLowerCase()))
  ),
  onReview: jest.fn(),
  preview: null as null | {
    before: typeof ROWS | null;
    after: typeof ROWS | null;
  },
  onConfirm: jest.fn(),
  isPending: false,
  serverError: null,
});

describe("PinAccessDialogUI (#1248)", () => {
  const user = userEvent.setup();

  const toReview = async (choice = "Each viewer") => {
    await user.click(await screen.findByRole("radio", { name: choice }));
    await user.click(screen.getByRole("button", { name: "Review" }));
  };

  it("renders its title, how the pin runs now, and the choices", async () => {
    render(<PinAccessDialogUI {...props()} viewerIsDefiner={false} />);
    expect(
      await screen.findByRole("dialog", { name: "Data access" })
    ).toBeInTheDocument();
    expect(screen.getByTestId("pin-access-current")).toHaveTextContent(
      "Current: Ana's"
    );
    const group = screen.getByRole("radiogroup", {
      name: "Whose access does this pin run with?",
    });
    expect(group).toHaveAccessibleDescription("Current: Ana's");
    expect(
      within(group)
        .getAllByRole("radio")
        .map((r) => r.closest("label")!.textContent)
    ).toEqual(["Mine", "A group", "Each viewer"]);
  });

  it.each([
    [
      { mode: "group", definerName: "Finance analysts" },
      "Current: Finance analysts (group)",
    ],
    [
      { mode: "group", groupDeleted: true },
      "Current: A deleted group (no data)",
    ],
    [{ mode: "user", viewerIsDefiner: true }, "Current: Yours"],
    [{ mode: "viewer", definerName: null }, "Current: Each viewer"],
  ] as const)("says how a pin runs now (%o)", async (overrides, text) => {
    render(<PinAccessDialogUI {...props()} {...overrides} />);
    expect(await screen.findByTestId("pin-access-current")).toHaveTextContent(
      text
    );
  });

  it("does not render when closed", () => {
    render(<PinAccessDialogUI {...props()} open={false} />);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("has no axe violations on either step, or with a server error", async () => {
    const { rerender } = render(<PinAccessDialogUI {...props()} />);
    await expectNoAxeViolations(await screen.findByRole("dialog"));
    await toReview();
    rerender(
      <PinAccessDialogUI
        {...props()}
        preview={{ before: ROWS, after: ROWS }}
        serverError={{ message: "Not a member", code: "X" }}
      />
    );
    await screen.findByText(/Not a member/);
    await expectNoAxeViolations(await screen.findByRole("dialog"));
  });

  it("describes each choice, and shows the chosen one's explanation", async () => {
    render(<PinAccessDialogUI {...props()} />);
    const viewer = await screen.findByRole("radio", { name: "Each viewer" });
    expect(viewer).toHaveAccessibleDescription(/only the data they can read/);
    expect(screen.queryByTestId("pin-access-help")).toBeNull();
    await user.click(viewer);
    expect(screen.getByTestId("pin-access-help")).toHaveTextContent(
      /only the data they can read/
    );
  });

  it("hides Mine and A group without publish, and Each viewer without write", async () => {
    const { unmount } = render(
      <PinAccessDialogUI {...props()} canPublish={false} />
    );
    expect(await screen.findAllByRole("radio")).toHaveLength(1);
    expect(
      screen.getByRole("radio", { name: "Each viewer" })
    ).toBeInTheDocument();
    unmount();
    render(<PinAccessDialogUI {...props()} canWrite={false} />);
    expect(await screen.findAllByRole("radio")).toHaveLength(2);
    expect(screen.queryByRole("radio", { name: "Each viewer" })).toBeNull();
  });

  it("disables Each viewer with its reason", async () => {
    render(
      <PinAccessDialogUI
        {...props()}
        viewerUnavailableReason="This pin can't run as each viewer."
      />
    );
    const viewer = await screen.findByRole("radio", { name: "Each viewer" });
    expect(viewer).toBeDisabled();
    expect(viewer).toHaveAccessibleDescription(
      "This pin can't run as each viewer."
    );
  });

  it("won't review the access the pin already runs with", async () => {
    const p = props();
    render(<PinAccessDialogUI {...p} />);
    await user.click(await screen.findByRole("radio", { name: "Mine" }));
    const review = screen.getByRole("button", { name: "Review" });
    expect(review).toHaveAttribute("aria-disabled", "true");
    expect(review).toHaveAccessibleDescription(/already runs this way/);
    await user.click(review);
    expect(p.onReview).not.toHaveBeenCalled();
  });

  it("reviews a group found by search, then confirms it", async () => {
    const p = props();
    const { rerender } = render(<PinAccessDialogUI {...p} />);
    await user.click(await screen.findByRole("radio", { name: "A group" }));
    expect(
      screen.getByRole("button", { name: "Review" })
    ).toHaveAccessibleDescription(/Choose a group/);
    await user.type(screen.getByRole("combobox", { name: "Group" }), "fin");
    await user.click(
      await within(await screen.findByRole("listbox")).findByRole("option", {
        name: "Finance analysts",
      })
    );
    await user.click(screen.getByRole("button", { name: "Review" }));
    expect(p.onReview).toHaveBeenCalledWith({ type: "group", groupId: "g-1" });
    rerender(
      <PinAccessDialogUI {...p} preview={{ before: ROWS, after: ROWS }} />
    );
    expect(
      screen.getByRole("table", {
        name: "Sample rows now and after the change",
      })
    ).toBeInTheDocument();
    expect(screen.getByTestId("pin-access-change")).toHaveTextContent(
      "Current: Yours"
    );
    expect(screen.getByTestId("pin-access-change")).toHaveTextContent(
      "Finance analysts (group)"
    );
    expect(screen.getByText(/as Finance analysts sees it/)).toBeInTheDocument();
    expect(screen.getByRole("list", { name: "Legend" })).toHaveTextContent(
      /Not visible to Finance analysts/
    );
    await user.click(screen.getByRole("button", { name: "Confirm" }));
    expect(p.onConfirm).toHaveBeenCalledWith({ type: "group", groupId: "g-1" });
  });

  it("names the access chosen last, not a group picked before it", async () => {
    const p = { ...props(), mode: "group" as const, viewerIsDefiner: false };
    const { rerender } = render(<PinAccessDialogUI {...p} />);
    await user.click(await screen.findByRole("radio", { name: "A group" }));
    await user.type(screen.getByRole("combobox", { name: "Group" }), "fin");
    await user.click(
      await within(await screen.findByRole("listbox")).findByRole("option", {
        name: "Finance analysts",
      })
    );
    await toReview("Mine");
    expect(p.onReview).toHaveBeenCalledWith({ type: "user" });
    rerender(
      <PinAccessDialogUI {...p} preview={{ before: ROWS, after: ROWS }} />
    );
    expect(screen.getByText(/as you see it/)).toBeInTheDocument();
    expect(screen.queryByText(/as Finance analysts/)).not.toBeInTheDocument();
  });

  it("reviews and confirms on a real Enter", async () => {
    const p = props();
    const { rerender } = render(<PinAccessDialogUI {...p} />);
    await user.click(await screen.findByRole("radio", { name: "Each viewer" }));
    screen.getByRole("button", { name: "Review" }).focus();
    await user.keyboard("{Enter}");
    expect(p.onReview).toHaveBeenCalledTimes(1);
    rerender(
      <PinAccessDialogUI {...p} preview={{ before: ROWS, after: ROWS }} />
    );
    screen.getByRole("button", { name: "Confirm" }).focus();
    await user.keyboard("{Enter}");
    expect(p.onConfirm).toHaveBeenCalledWith({ type: "viewer" });
  });

  it("can't confirm while the sample loads, and goes back to the choice", async () => {
    const p = props();
    const { rerender } = render(<PinAccessDialogUI {...p} />);
    await toReview();
    rerender(
      <PinAccessDialogUI {...p} preview={{ before: ROWS, after: null }} />
    );
    const confirm = screen.getByRole("button", { name: "Confirm" });
    expect(confirm).toHaveAttribute("aria-disabled", "true");
    await user.click(confirm);
    expect(p.onConfirm).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Back" }));
    expect(screen.getByRole("radio", { name: "Each viewer" })).toBeChecked();
  });

  it("shows the saving state and can't be closed while pending", async () => {
    const p = props();
    const { rerender } = render(<PinAccessDialogUI {...p} />);
    await toReview();
    rerender(
      <PinAccessDialogUI
        {...p}
        preview={{ before: ROWS, after: ROWS }}
        isPending
      />
    );
    const saving = screen.getByRole("button", { name: "Saving…" });
    expect(saving).toHaveAttribute("aria-disabled", "true");
    saving.focus();
    await user.keyboard("{Enter}");
    await user.keyboard("{Escape}");
    expect(p.onConfirm).not.toHaveBeenCalled();
    expect(p.onClose).not.toHaveBeenCalled();
  });

  it("calls onClose on Cancel", async () => {
    const p = props();
    render(<PinAccessDialogUI {...p} />);
    await user.click(await screen.findByRole("button", { name: "Cancel" }));
    expect(p.onClose).toHaveBeenCalledTimes(1);
  });

  it("renders a FormAlert only for a server error", async () => {
    const { rerender } = render(<PinAccessDialogUI {...props()} />);
    await screen.findByRole("dialog");
    expect(screen.queryByRole("alert")).toBeNull();
    rerender(
      <PinAccessDialogUI
        {...props()}
        serverError={{ message: "You aren't in this group", code: "X" }}
      />
    );
    expect(screen.getByRole("alert")).toHaveTextContent(
      "You aren't in this group"
    );
  });

  it("focuses the first choice when it opens", async () => {
    render(<PinAccessDialogUI {...props()} />);
    const mine = await screen.findByRole("radio", { name: "Mine" });
    await waitFor(() => expect(mine).toHaveFocus());
  });

  it("starts again from the choice each time it opens", async () => {
    const p = props();
    const { rerender } = render(<PinAccessDialogUI {...p} />);
    await toReview();
    rerender(<PinAccessDialogUI {...p} open={false} />);
    rerender(<PinAccessDialogUI {...p} />);
    expect(
      await screen.findByRole("button", { name: "Review" })
    ).toBeInTheDocument();
    expect(
      screen.getByRole("radio", { name: "Each viewer" })
    ).not.toBeChecked();
  });

  it("shows the current access as a chip with its choice's icon, the access in bold", async () => {
    render(<PinAccessDialogUI {...props()} mode="viewer" definerName={null} />);
    const chip = await screen.findByTestId("pin-access-current");
    expect(chip).toHaveTextContent("Current: Each viewer");
    expect(chip.querySelector("strong")).toHaveTextContent("Each viewer");
    expect(
      chip.querySelector('[data-testid="VisibilityOutlinedIcon"]')
    ).not.toBeNull();
  });

  it("tells a change to each viewer that the sample is the caller's own", async () => {
    const p = props();
    const { rerender } = render(<PinAccessDialogUI {...p} />);
    await toReview();
    rerender(
      <PinAccessDialogUI {...p} preview={{ before: ROWS, after: ROWS }} />
    );
    expect(
      screen.getByText(/Each reader will see only the data they can read/)
    ).toBeInTheDocument();
    expect(
      screen.getByRole("table", {
        name: "Sample rows now and as you'd see them",
      })
    ).toBeInTheDocument();
    expect(screen.getByRole("list", { name: "Legend" })).toHaveTextContent(
      /Visible to you only/
    );
  });

  it("holds Confirm when a person or group would show no data, but not each viewer", async () => {
    const UNAVAILABLE = {
      kind: "unavailable" as const,
      code: "PORTAL_RESULT_DATA_UNAVAILABLE",
    };
    const p = { ...props(), viewerIsDefiner: false };
    const { rerender, unmount } = render(<PinAccessDialogUI {...p} />);
    await toReview("Mine");
    rerender(
      <PinAccessDialogUI
        {...p}
        preview={{ before: ROWS, after: UNAVAILABLE as never }}
      />
    );
    const confirm = screen.getByRole("button", { name: "Confirm" });
    expect(confirm).toHaveAttribute("aria-disabled", "true");
    expect(confirm).toHaveAccessibleDescription(/would show no data/);
    unmount();
    const q = props();
    const view = render(<PinAccessDialogUI {...q} />);
    await toReview("Each viewer");
    view.rerender(
      <PinAccessDialogUI
        {...q}
        preview={{ before: ROWS, after: UNAVAILABLE as never }}
      />
    );
    expect(screen.getByRole("button", { name: "Confirm" })).not.toHaveAttribute(
      "aria-disabled",
      "true"
    );
    expect(screen.getByTestId("preview-note")).toHaveTextContent(
      /Each reader who can will see theirs/
    );
  });

  it("holds Confirm with a reason when the preview fails, instead of loading forever", async () => {
    const p = props();
    const { rerender } = render(<PinAccessDialogUI {...p} />);
    await toReview();
    rerender(
      <PinAccessDialogUI
        {...p}
        preview={{ before: null, after: null }}
        serverError={{
          message: "Couldn't read this pin's sources.",
          code: "PORTAL_RESULT_SOURCES_UNRESOLVED",
        }}
      />
    );
    expect(screen.queryByRole("progressbar")).toBeNull();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Couldn't read this pin's sources."
    );
    const confirm = screen.getByRole("button", { name: "Confirm" });
    expect(confirm).toHaveAttribute("aria-disabled", "true");
    expect(confirm).toHaveAccessibleDescription("The preview didn't load");
  });
});
