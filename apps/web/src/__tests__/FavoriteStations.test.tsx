/**
 * #1123: the favorite stations UI. #1080: its container on the dashboard,
 * reading the caller's favorites with their last portal and launching
 * through the shell's one launcher.
 */
import { jest } from "@jest/globals";

import type { ActionGate } from "@portalai/core/ui";
import type { PortalLauncher } from "../utils/use-portal-launcher.util";

type Query = {
  data?: { stations: unknown[] };
  isLoading: boolean;
  isError: boolean;
  isSuccess: boolean;
  error: Error | null;
  refetch: () => void;
};
const mockRefetch = jest.fn();
let mockQuery: Query;
const mockStationsList = jest.fn((_params: unknown) => mockQuery);

jest.unstable_mockModule("../api/sdk", () => ({
  sdk: { stations: { list: mockStationsList } },
}));

const { expectNoAxeViolations, render, screen, within } =
  await import("./test-utils");
const userEvent = (await import("@testing-library/user-event")).default;
const { FavoriteStations, FavoriteStationsUI } =
  await import("../components/FavoriteStations.component");
const { PortalLauncherContext } =
  await import("../utils/portal-launcher.context");

const items = [
  { station: { id: "s1", name: "Finance Close" }, lastActivity: null },
  { station: { id: "s2", name: "Field Inspections" }, lastActivity: null },
];

describe("FavoriteStationsUI", () => {
  it("lists one card per favorite station", async () => {
    const { container } = render(
      <FavoriteStationsUI items={items} onLaunch={jest.fn()} />
    );
    const list = screen.getByRole("list", { name: "Favorite stations" });
    expect(within(list).getAllByRole("listitem")).toHaveLength(2);
    expect(
      screen.getByRole("link", { name: "Field Inspections" })
    ).toHaveAttribute("href", "/stations/s2");
    await expectNoAxeViolations(container);
  });

  it("teaches how to add one when there are none", async () => {
    const { container } = render(
      <FavoriteStationsUI items={[]} onLaunch={jest.fn()} />
    );
    expect(screen.getByText("No favorite stations yet")).toBeInTheDocument();
    expect(screen.getByText(/Star a station/)).toBeInTheDocument();
    expect(screen.queryByRole("list")).not.toBeInTheDocument();
    await expectNoAxeViolations(container);
  });

  it("links the empty state to Stations (#1080)", async () => {
    const { container } = render(
      <FavoriteStationsUI items={[]} onLaunch={jest.fn()} />
    );
    expect(
      screen.getByRole("link", { name: "Go to Stations" })
    ).toHaveAttribute("href", "/stations");
    await expectNoAxeViolations(container);
  });
});

// ── Container ────────────────────────────────────────────────────────

const row = (id: string, name: string, lastPortalAt: number | null) => ({
  id,
  name,
  description: null,
  lastPortalAt,
});

const loaded = (stations: unknown[]): Query => ({
  data: { stations },
  isLoading: false,
  isError: false,
  isSuccess: true,
  error: null,
  refetch: mockRefetch,
});

const launcherWith = (
  overrides: Partial<PortalLauncher> = {}
): PortalLauncher => ({
  station: null,
  pageStation: null,
  favoriteStations: [],
  settling: false,
  gate: { kind: "allow" } as ActionGate,
  pending: false,
  launch: jest.fn(),
  chooser: {
    open: false,
    onOpen: jest.fn(),
    onClose: jest.fn(),
    onSubmit: jest.fn(),
    serverError: null,
  },
  startBox: { onStart: jest.fn(), serverError: null },
  ...overrides,
});

const Section = ({ launcher }: { launcher: PortalLauncher }) => (
  <PortalLauncherContext.Provider value={launcher}>
    <FavoriteStations />
  </PortalLauncherContext.Provider>
);

describe("FavoriteStations (#1080)", () => {
  beforeEach(() => {
    mockStationsList.mockClear();
    mockRefetch.mockClear();
    mockQuery = loaded([
      row("s1", "Finance Close", Date.now() - 2 * 3600_000),
      row("s2", "Field Inspections", null),
    ]);
  });

  it("asks for the caller's first six favorites by name, with their last portal", () => {
    render(<Section launcher={launcherWith()} />);
    expect(mockStationsList).toHaveBeenCalledWith({
      favorite: "true",
      include: "lastPortal",
      sortBy: "name",
      sortOrder: "asc",
      limit: 6,
      offset: 0,
    });
  });

  it("shows each card's last portal, or that there is none", () => {
    render(<Section launcher={launcherWith()} />);
    expect(screen.getByText("Last portal 2h ago")).toBeInTheDocument();
    expect(screen.getByText("No portals yet")).toBeInTheDocument();
  });

  it("launches through the shell launcher, Launching… on that card and every other gated", async () => {
    const user = userEvent.setup();
    const launch = jest.fn();
    const { rerender } = render(
      <Section launcher={launcherWith({ launch })} />
    );
    await user.click(screen.getAllByRole("button", { name: "Launch" })[0]);
    expect(launch).toHaveBeenCalledWith("s1");

    rerender(<Section launcher={launcherWith({ launch, pending: true })} />);
    const [first, second] = screen.getAllByRole("button", { name: "Launch" });
    expect(first).toHaveAccessibleDescription(
      expect.stringContaining("Launching…")
    );
    // A second station can't start a second portal meanwhile.
    expect(second).toHaveAttribute("aria-disabled", "true");
    expect(second).toHaveAccessibleDescription(
      expect.stringContaining("Starting a portal…")
    );
    await user.click(second);
    expect(launch).toHaveBeenCalledTimes(1);
  });

  it("gates every card, none Launching…, during a launch from elsewhere", () => {
    render(<Section launcher={launcherWith({ pending: true })} />);
    for (const button of screen.getAllByRole("button", { name: "Launch" })) {
      expect(button).toHaveAttribute("aria-disabled", "true");
      expect(button).toHaveAccessibleDescription(
        expect.stringContaining("Starting a portal…")
      );
    }
  });

  it("forgets its launch once it settles, so a later launch elsewhere isn't Launching… here", async () => {
    const user = userEvent.setup();
    const launch = jest.fn();
    const { rerender } = render(
      <Section launcher={launcherWith({ launch })} />
    );
    await user.click(screen.getAllByRole("button", { name: "Launch" })[0]);
    rerender(<Section launcher={launcherWith({ launch, pending: true })} />);
    rerender(<Section launcher={launcherWith({ launch, pending: false })} />);
    // The header's launcher starts another create.
    rerender(<Section launcher={launcherWith({ launch, pending: true })} />);
    const [first] = screen.getAllByRole("button", { name: "Launch" });
    expect(first).toHaveAccessibleDescription(
      expect.stringContaining("Starting a portal…")
    );
    expect(first).not.toHaveAccessibleDescription(
      expect.stringContaining("Launching…")
    );
  });

  it("gates every card's Launch by the launcher's gate", () => {
    render(
      <Section
        launcher={launcherWith({
          gate: {
            kind: "disable",
            reason: "Ask for access to create portals",
          },
        })}
      />
    );
    for (const button of screen.getAllByRole("button", { name: "Launch" })) {
      expect(button).toHaveAttribute("aria-disabled", "true");
      expect(button).toHaveAccessibleDescription(
        expect.stringContaining("Ask for access to create portals")
      );
    }
  });

  it("shows the shared loading state", () => {
    mockQuery = {
      data: undefined,
      isLoading: true,
      isError: false,
      isSuccess: false,
      error: null,
      refetch: mockRefetch,
    };
    render(<Section launcher={launcherWith()} />);
    expect(screen.getByRole("progressbar")).toBeInTheDocument();
    expect(screen.queryByRole("list")).not.toBeInTheDocument();
  });

  it("shows an inline error with Retry", async () => {
    const user = userEvent.setup();
    mockQuery = {
      data: undefined,
      isLoading: false,
      isError: true,
      isSuccess: false,
      error: new Error("Failed to list stations"),
      refetch: mockRefetch,
    };
    const { container } = render(<Section launcher={launcherWith()} />);
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Failed to list stations"
    );
    await user.click(screen.getByRole("button", { name: "Retry" }));
    expect(mockRefetch).toHaveBeenCalled();
    await expectNoAxeViolations(container);
  });
});
