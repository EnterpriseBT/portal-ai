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
const { expectEmptyListHelp } = await import("./empty-list-help.assert");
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
  it("lists one row per favorite station (#1150)", async () => {
    const { container } = render(
      <FavoriteStationsUI items={items} onLaunch={jest.fn()} />
    );
    const list = screen.getByRole("list", { name: "Favorite stations" });
    expect(within(list).getAllByRole("listitem")).toHaveLength(2);
    expect(
      screen.getByRole("link", { name: /^Field Inspections/ })
    ).toHaveAttribute("href", "/stations/s2");
    // Rows, not cards: no heading per station.
    expect(screen.queryByRole("heading", { level: 3 })).toBeNull();
    await expectNoAxeViolations(container);
  });

  it("shows a description on one line with its full text as the tooltip, and the last portal", () => {
    const long =
      "GL accounts, journal entries, the close calendar and every reconciliation the team runs at month end.";
    render(
      <FavoriteStationsUI
        items={[
          {
            station: { id: "s1", name: "Finance Close", description: long },
            lastActivity: Date.now() - 2 * 3600_000,
          },
        ]}
        onLaunch={jest.fn()}
      />
    );
    expect(screen.getByText(long)).toHaveAttribute("title", long);
    expect(screen.getByText(/^Last portal /)).toBeInTheDocument();
  });

  it("names Launch by its station (Launch Portal in …), beside the link rather than in it", async () => {
    const onLaunch = jest.fn();
    const { default: userEvent } = await import("@testing-library/user-event");
    render(<FavoriteStationsUI items={items} onLaunch={onLaunch} />);
    const launch = screen.getByRole("button", {
      name: "Launch Portal in Field Inspections",
    });
    expect(launch).toHaveTextContent("Launch");
    expect(
      screen.getByRole("link", { name: /^Field Inspections/ })
    ).not.toContainElement(launch);
    await userEvent.click(launch);
    expect(onLaunch).toHaveBeenCalledWith("s2");
  });

  it("renders a launch gate's reason, and no Launch on hide", () => {
    render(
      <FavoriteStationsUI
        items={[
          {
            ...items[0],
            launchGate: {
              kind: "disable",
              reason: "Ask for access to start portals",
            },
          },
          { ...items[1], launchGate: { kind: "hide" } },
        ]}
        onLaunch={jest.fn()}
      />
    );
    const launch = screen.getByRole("button", {
      name: "Launch Portal in Finance Close",
    });
    expect(launch).toHaveAttribute("aria-disabled", "true");
    expect(launch).toHaveAccessibleDescription(
      expect.stringContaining("Ask for access to start portals")
    );
    expect(
      screen.queryByRole("button", {
        name: "Launch Portal in Field Inspections",
      })
    ).toBeNull();
  });

  it("puts its empty title under the section's h2 (#1150)", () => {
    render(<FavoriteStationsUI items={[]} onLaunch={jest.fn()} />);
    expect(
      screen.getByRole("heading", {
        level: 3,
        name: "No favorite stations yet",
      })
    ).toBeInTheDocument();
  });

  it("says how to fill an empty section and links to Help", async () => {
    const { container } = render(
      <FavoriteStationsUI items={[]} onLaunch={jest.fn()} />
    );
    expect(screen.getByText("No favorite stations yet")).toBeInTheDocument();
    // #1148: its sentence and a link to Help, and nothing else to act on.
    expectEmptyListHelp("favoriteStations");
    expect(screen.getAllByRole("link")).toHaveLength(1);
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
    expect(screen.queryByRole("list")).not.toBeInTheDocument();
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
  recentPortals: [],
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
  startBox: {
    onStart: jest.fn(),
    onSend: jest.fn(),
    sending: false,
    serverError: null,
  },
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

  it("shows each row's last portal, or that there is none", () => {
    render(<Section launcher={launcherWith()} />);
    expect(screen.getByText("Last portal 2h ago")).toBeInTheDocument();
    expect(screen.getByText("No portals yet")).toBeInTheDocument();
  });

  it("launches through the shell launcher, Launching… on that row and every other gated", async () => {
    const user = userEvent.setup();
    const launch = jest.fn();
    const { rerender } = render(
      <Section launcher={launcherWith({ launch })} />
    );
    await user.click(screen.getAllByRole("button", { name: /^Launch / })[0]);
    expect(launch).toHaveBeenCalledWith("s1");

    rerender(<Section launcher={launcherWith({ launch, pending: true })} />);
    const [first, second] = screen.getAllByRole("button", { name: /^Launch / });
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

  it("gates every row, none Launching…, during a launch from elsewhere", () => {
    render(<Section launcher={launcherWith({ pending: true })} />);
    for (const button of screen.getAllByRole("button", { name: /^Launch / })) {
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
    await user.click(screen.getAllByRole("button", { name: /^Launch / })[0]);
    rerender(<Section launcher={launcherWith({ launch, pending: true })} />);
    rerender(<Section launcher={launcherWith({ launch, pending: false })} />);
    // The header's launcher starts another create.
    rerender(<Section launcher={launcherWith({ launch, pending: true })} />);
    const [first] = screen.getAllByRole("button", { name: /^Launch / });
    expect(first).toHaveAccessibleDescription(
      expect.stringContaining("Starting a portal…")
    );
    expect(first).not.toHaveAccessibleDescription(
      expect.stringContaining("Launching…")
    );
  });

  it("gates every row's Launch by the launcher's gate", () => {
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
    for (const button of screen.getAllByRole("button", { name: /^Launch / })) {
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
