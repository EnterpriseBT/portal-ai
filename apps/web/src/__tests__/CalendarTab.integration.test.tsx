/**
 * Settings → Calendar's container (#1350): its reads, its writes through
 * the period-set SDK, and how a refusal reaches the dialogs. The SDK is
 * mocked; each component's own behaviour is covered by its UI test.
 */
import { jest } from "@jest/globals";

import type { PeriodSetListResponse } from "@portalai/core/contracts";

type Mutation = {
  mutateAsync: jest.Mock<(...args: unknown[]) => Promise<unknown>>;
  reset: jest.Mock;
  isPending: boolean;
  error: unknown;
};
const mutation = (): Mutation => ({
  mutateAsync: jest.fn<(...args: unknown[]) => Promise<unknown>>(),
  reset: jest.fn(),
  isPending: false,
  error: null,
});
let create = mutation();
let update = mutation();
let remove = mutation();
const mockList = jest.fn();
const mockPeriods = jest.fn();
const mockCan = jest.fn<(action: string) => boolean>();
const mockCurrent = jest.fn();
const orgQuery = (timezone: string) => ({
  data: { organization: { timezone } },
  error: null,
  isLoading: false,
  isError: false,
  isSuccess: true,
});

jest.unstable_mockModule("../api/sdk", () => ({
  sdk: {
    periodSets: {
      list: mockList,
      periods: mockPeriods,
      create: () => create,
      update: () => update,
      remove: () => remove,
    },
    organizations: {
      current: mockCurrent,
    },
  },
}));
jest.unstable_mockModule("../utils/use-capabilities.util", () => ({
  useCapabilities: () => ({
    roles: [],
    can: mockCan,
    capabilitiesKnown: true,
  }),
}));

const { render, screen, within, waitFor, expectNoAxeViolations } =
  await import("./test-utils");
const userEvent = (await import("@testing-library/user-event")).default;
const { CalendarTab } = await import("../components/CalendarTab.component");
const { ApiError } = await import("../utils/api.util");
const { queryKeys } = await import("../api/keys");
const { BUILTIN_SETS, FEB_FISCAL_YEAR, FISCAL_QUARTERS, SPRINTS } =
  await import("../stories/period-sets-fixtures");

const LIST: PeriodSetListResponse = {
  periodSets: [FEB_FISCAL_YEAR, FISCAL_QUARTERS, SPRINTS],
  builtins: BUILTIN_SETS,
  fiscalYearKey: "fiscal_feb",
};
const query = <T,>(data: T) => ({
  data,
  error: null,
  isLoading: false,
  isError: false,
  isSuccess: true,
});
const SAVE_KEYS = [queryKeys.periodSets.root, queryKeys.auditLog.root];

describe("CalendarTab (#1350)", () => {
  const user = userEvent.setup();

  beforeEach(() => {
    create = mutation();
    update = mutation();
    remove = mutation();
    mockCan.mockImplementation((action) => action === "org.write");
    mockList.mockReturnValue(query(LIST));
    mockPeriods.mockReturnValue(query({ periods: [] }));
    mockCurrent.mockReturnValue(orgQuery("UTC"));
  });

  // #1407: "today" is the organization's, and follows a change to its zone.
  describe("today in the organization's zone", () => {
    beforeEach(() => {
      // 03:00 UTC on 21 Dec is still 20 Dec in New York.
      jest.useFakeTimers({
        now: new Date("2026-12-21T03:00:00Z"),
        doNotFake: [
          "setTimeout",
          "clearTimeout",
          "setInterval",
          "clearInterval",
          "setImmediate",
          "clearImmediate",
          "queueMicrotask",
          "nextTick",
          "requestAnimationFrame",
          "cancelAnimationFrame",
          "requestIdleCallback",
          "cancelIdleCallback",
          "hrtime",
          "performance",
        ],
      });
    });
    afterEach(() => jest.useRealTimers());

    it("moves when the organization's zone changes, without a remount", async () => {
      const { rerender } = render(<CalendarTab />);
      expect(await screen.findByText(/^Today in UTC/)).toHaveTextContent(
        "Today in UTC: 21 Dec 2026"
      );
      const table = screen.getByRole("table", { name: "Period sets" });

      mockCurrent.mockReturnValue(orgQuery("America/New_York"));
      rerender(<CalendarTab />);
      expect(
        await screen.findByText(/^Today in America\/New_York/)
      ).toHaveTextContent("Today in America/New_York: 20 Dec 2026");
      expect(screen.getByRole("table", { name: "Period sets" })).toBe(table);
    });

    it("waits for the organization before showing a day", () => {
      mockCurrent.mockReturnValue({
        data: undefined,
        error: null,
        isLoading: true,
        isError: false,
        isSuccess: false,
      });
      render(<CalendarTab />);
      expect(screen.queryByText(/^Today in/)).toBeNull();
      expect(screen.queryByRole("table", { name: "Period sets" })).toBeNull();
    });
  });

  it("lists the calendar, with no axe violations", async () => {
    const { container } = render(<CalendarTab />);
    const table = await screen.findByRole("table", { name: "Period sets" });
    expect(within(table).getByText(FISCAL_QUARTERS.name)).toBeInTheDocument();
    await expectNoAxeViolations(container);
  });

  it("is read-only without org.write", async () => {
    mockCan.mockReturnValue(false);
    render(<CalendarTab />);
    await screen.findByRole("table", { name: "Period sets" });
    expect(screen.queryByRole("button", { name: "Add period set" })).toBeNull();
    expect(screen.queryByRole("combobox", { name: /Fiscal year/ })).toBeNull();
  });

  it("adds a set, then closes the editor", async () => {
    create.mutateAsync.mockResolvedValue({ periodSet: SPRINTS });
    render(<CalendarTab />);
    await user.click(
      await screen.findByRole("button", { name: "Add period set" })
    );
    await user.type(
      await screen.findByRole("textbox", { name: "Name" }),
      "Halves"
    );
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(create.mutateAsync).toHaveBeenCalledWith(
      expect.objectContaining({ key: "halves", name: "Halves" }),
      expect.objectContaining({ invalidate: SAVE_KEYS })
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("edits a set through its id", async () => {
    update.mutateAsync.mockResolvedValue({ periodSet: SPRINTS });
    render(<CalendarTab />);
    await user.click(
      await screen.findByRole("button", { name: "Edit Sprints" })
    );
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(update.mutateAsync).toHaveBeenCalledWith(
      expect.objectContaining({
        id: SPRINTS.id,
        body: expect.objectContaining({ name: "Sprints" }),
      }),
      expect.objectContaining({ invalidate: SAVE_KEYS })
    );
  });

  it("marks the fiscal year after confirming, and back to the calendar year", async () => {
    update.mutateAsync.mockResolvedValue({ periodSet: FEB_FISCAL_YEAR });
    render(<CalendarTab />);
    await user.click(
      await screen.findByRole("combobox", { name: /Fiscal year/ })
    );
    await user.click(
      await screen.findByRole("option", { name: "Calendar year" })
    );
    const dialog = await screen.findByRole("dialog", {
      name: "Make Calendar year your fiscal year?",
    });
    expect(dialog).toHaveTextContent("1 set follows the fiscal year");
    expect(update.mutateAsync).not.toHaveBeenCalled();
    await user.click(
      within(dialog).getByRole("button", { name: "Change fiscal year" })
    );
    // The calendar year is no set: the marked one is unmarked.
    expect(update.mutateAsync).toHaveBeenCalledWith(
      { id: FEB_FISCAL_YEAR.id, body: { isFiscalYear: false } },
      expect.objectContaining({ invalidate: SAVE_KEYS })
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("shows a refused delete's uses and holds Delete", async () => {
    remove.mutateAsync.mockRejectedValue(new Error("refused"));
    const { rerender } = render(<CalendarTab />);
    await user.click(
      await screen.findByRole("button", {
        name: `Delete ${FISCAL_QUARTERS.name}`,
      })
    );
    await user.click(screen.getByRole("button", { name: "Delete" }));
    expect(remove.mutateAsync).toHaveBeenCalledWith(
      { id: FISCAL_QUARTERS.id },
      expect.objectContaining({ invalidate: SAVE_KEYS })
    );
    remove.error = new ApiError(
      "The set is in use.",
      "PERIOD_SET_IN_USE",
      409,
      {
        referrers: [{ type: "pin", id: "pin-1", name: "Revenue by quarter" }],
        hiddenCount: 0,
      }
    );
    rerender(<CalendarTab />);
    const dialog = await screen.findByRole("dialog", {
      name: `Delete ${FISCAL_QUARTERS.name}`,
    });
    expect(
      within(dialog).getByRole("link", { name: /Revenue by quarter/ })
    ).toHaveAttribute("href", "/portal-results/pin-1");
    expect(
      within(dialog).getByRole("button", { name: "Delete" })
    ).toHaveAttribute("aria-disabled", "true");
    await expectNoAxeViolations(dialog);
    // Closing clears the refusal, so the next open starts afresh.
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(remove.reset).toHaveBeenCalled();
  });

  it("views a stored set's periods by year, and a built-in's without a request", async () => {
    render(<CalendarTab />);
    await user.click(
      await screen.findByRole("button", { name: "View periods of Sprints" })
    );
    const year = new Date().getUTCFullYear();
    expect(mockPeriods).toHaveBeenLastCalledWith(
      SPRINTS.id,
      { from: `${year}-01-01`, to: `${year}-12-31` },
      expect.objectContaining({ enabled: true })
    );
    await user.click(screen.getByRole("button", { name: "Close" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    await user.click(
      screen.getByRole("button", { name: "View periods of Calendar quarter" })
    );
    const dialog = await screen.findByRole("dialog", {
      name: "Calendar quarter periods",
    });
    expect(within(dialog).getByRole("status")).toHaveTextContent(
      `4 periods overlap ${year}`
    );
    expect(within(dialog).getByText(`${year} Q1`)).toBeInTheDocument();
  });
});
