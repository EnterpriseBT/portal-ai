import { jest } from "@jest/globals";

const { render, screen, within, fireEvent, pressEnter, expectNoAxeViolations } =
  await import("./test-utils");
const userEvent = (await import("@testing-library/user-event")).default;
const { DeletePeriodSetDialogUI } =
  await import("../components/DeletePeriodSetDialog.component");

const props = {
  open: true,
  setName: "Sprints",
  isFiscalYear: false,
  inUse: null,
  isPending: false,
  serverError: null,
  onConfirm: jest.fn(),
  onClose: jest.fn(),
};

describe("DeletePeriodSetDialogUI (#1350)", () => {
  const user = userEvent.setup();
  beforeEach(() => jest.clearAllMocks());

  it("names the set, with no axe violations", async () => {
    render(<DeletePeriodSetDialogUI {...props} />);
    const dialog = await screen.findByRole("dialog", {
      name: "Delete Sprints",
    });
    expect(dialog).toHaveTextContent(
      "Sprints and its periods are deleted. This cannot be undone."
    );
    await expectNoAxeViolations(dialog);
  });

  it("does not render when closed", () => {
    render(<DeletePeriodSetDialogUI {...props} open={false} />);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("says the fiscal year falls back to the calendar year", async () => {
    render(
      <DeletePeriodSetDialogUI {...props} setName="Fiscal year" isFiscalYear />
    );
    expect(
      await screen.findByText(/your fiscal year runs January to December/)
    ).toBeInTheDocument();
  });

  it("confirms on Delete and on Enter, and closes on Cancel", async () => {
    const onConfirm = jest.fn();
    const onClose = jest.fn();
    render(
      <DeletePeriodSetDialogUI
        {...props}
        onConfirm={onConfirm}
        onClose={onClose}
      />
    );
    fireEvent.click(await screen.findByRole("button", { name: "Delete" }));
    await pressEnter(screen.getByRole("button", { name: "Delete" }));
    expect(onConfirm).toHaveBeenCalledTimes(2);
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("can't be dismissed while deleting", async () => {
    const onClose = jest.fn();
    render(<DeletePeriodSetDialogUI {...props} isPending onClose={onClose} />);
    expect(
      await screen.findByRole("button", { name: "Deleting…" })
    ).toHaveAttribute("aria-disabled", "true");
    await user.keyboard("{Escape}");
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onClose).not.toHaveBeenCalled();
  });

  it("lists what uses the set and counts what the caller can't see", async () => {
    render(
      <DeletePeriodSetDialogUI
        {...props}
        inUse={{
          referrers: [
            { type: "pin", id: "p1", name: "Revenue by sprint" },
            { type: "curated_view", id: "v1", name: "Sprint velocity" },
            { type: "period_set", id: "s1", name: "Fiscal quarters" },
          ],
          hiddenCount: 2,
        }}
        serverError={{
          message: "This period set is in use.",
          code: "PERIOD_SET_IN_USE",
        }}
      />
    );
    const list = await screen.findByRole("list", {
      name: "Pins and views that use Sprints",
    });
    expect(
      within(list).getByRole("link", { name: /Revenue by sprint/ })
    ).toHaveAttribute("href", "/portal-results/p1");
    expect(
      within(list).getByRole("link", { name: /Sprint velocity/ })
    ).toHaveAttribute("href", "/views/v1");
    expect(screen.getByText("Period set: Fiscal quarters")).toBeInTheDocument();
    expect(screen.getByText("and 2 more you can't see")).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("in use");
    await expectNoAxeViolations(await screen.findByRole("dialog"));
  });

  it("holds Delete after a refusal, on click and on Enter", async () => {
    const onConfirm = jest.fn();
    render(
      <DeletePeriodSetDialogUI
        {...props}
        onConfirm={onConfirm}
        inUse={{ referrers: [], hiddenCount: 1 }}
      />
    );
    const del = await screen.findByRole("button", { name: "Delete" });
    expect(del).toHaveAttribute("aria-disabled", "true");
    expect(del).toHaveAccessibleDescription("Remove these uses first");
    expect(screen.getByText("1 item you can't see")).toBeInTheDocument();
    await user.click(del);
    del.focus();
    await pressEnter(del);
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it("shows no alert without a server error", async () => {
    render(<DeletePeriodSetDialogUI {...props} />);
    await screen.findByRole("dialog");
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
