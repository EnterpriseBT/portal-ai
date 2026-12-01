import { jest } from "@jest/globals";
import userEvent from "@testing-library/user-event";

// ── Mocks ───────────────────────────────────────────────────────────

const mockUseAppVersion = jest.fn<
  () => {
    updateAvailable: boolean;
    latestRelease?: string | null;
    dismiss: () => void;
  }
>();

jest.unstable_mockModule("../utils/app-version.util", () => ({
  useAppVersion: mockUseAppVersion,
}));

const { expectNoAxeViolations, render, screen } = await import("./test-utils");
const { UpdateBannerUI, UpdateBanner } =
  await import("../components/UpdateBanner.component");
const { UpdateNoticeProvider } = await import("../utils/update-notice.context");

/** The banner reads the shared notice (#797), owned by its provider. */
const renderBanner = () =>
  render(
    <UpdateNoticeProvider>
      <UpdateBanner />
    </UpdateNoticeProvider>
  );

// ── UpdateBannerUI (pure) ───────────────────────────────────────────

const UPDATE = { kind: "update-available", release: null } as const;

describe("UpdateBannerUI", () => {
  it("renders the alert with reload and dismiss buttons when open", () => {
    render(
      <UpdateBannerUI
        notice={UPDATE}
        onReload={jest.fn()}
        onDismiss={jest.fn()}
      />
    );

    expect(screen.getByText("A new version is available.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Reload" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Dismiss" })).toBeInTheDocument();
  });

  it("names the release and its notes when the new build is one (#1128)", () => {
    render(
      <UpdateBannerUI
        notice={{ kind: "update-available", release: "1.4.0" }}
        onReload={jest.fn()}
        onDismiss={jest.fn()}
      />
    );

    expect(
      screen.getByText("Version 1.4.0 is available. Reload to see what's new.")
    ).toBeInTheDocument();
  });

  it("does not render the alert with no notice", () => {
    render(
      <UpdateBannerUI
        notice={null}
        onReload={jest.fn()}
        onDismiss={jest.fn()}
      />
    );

    expect(
      screen.queryByText("A new version is available.")
    ).not.toBeInTheDocument();
  });

  it("calls onReload when the reload button is clicked", async () => {
    const user = userEvent.setup();
    const onReload = jest.fn();
    render(
      <UpdateBannerUI
        notice={UPDATE}
        onReload={onReload}
        onDismiss={jest.fn()}
      />
    );

    await user.click(screen.getByRole("button", { name: "Reload" }));
    expect(onReload).toHaveBeenCalledTimes(1);
  });

  it("calls onDismiss when the dismiss button is clicked", async () => {
    const user = userEvent.setup();
    const onDismiss = jest.fn();
    render(
      <UpdateBannerUI
        notice={UPDATE}
        onReload={jest.fn()}
        onDismiss={onDismiss}
      />
    );

    await user.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it("has no axe violations when open", async () => {
    render(
      <UpdateBannerUI
        notice={UPDATE}
        onReload={jest.fn()}
        onDismiss={jest.fn()}
      />
    );
    // The notice portals into the Notifications region, outside `container`.
    expect(
      await screen.findByText("A new version is available.")
    ).toBeInTheDocument();
    await expectNoAxeViolations(document.body);
  });
});

// ── UpdateBannerUI: release arrival (#1128) ─────────────────────────

const ARRIVAL = {
  kind: "release-arrival",
  release: "1.4.0",
  notesHref: "/help?tab=version-history#version-history-entry-1-4-0",
} as const;

describe("UpdateBannerUI (release arrival, #1128)", () => {
  it("says which version the user is on, with See what's new and Dismiss", () => {
    render(
      <UpdateBannerUI
        notice={ARRIVAL}
        onReload={jest.fn()}
        onDismiss={jest.fn()}
        onOpenNotes={jest.fn()}
      />
    );

    expect(
      screen.getByText("Version 1.4.0 has new release notes.")
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Dismiss" })).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Reload" })
    ).not.toBeInTheDocument();
  });

  it("links See what's new to the version's notes and reports opening them", async () => {
    const user = userEvent.setup();
    const onOpenNotes = jest.fn();
    render(
      <UpdateBannerUI
        notice={ARRIVAL}
        onReload={jest.fn()}
        onDismiss={jest.fn()}
        onOpenNotes={onOpenNotes}
      />
    );

    const link = screen.getByRole("link", { name: "See what's new" });
    expect(link).toHaveAttribute("href", ARRIVAL.notesHref);
    await user.click(link);
    expect(onOpenNotes).toHaveBeenCalledTimes(1);
  });

  it("calls onDismiss from Dismiss", async () => {
    const user = userEvent.setup();
    const onDismiss = jest.fn();
    render(
      <UpdateBannerUI
        notice={ARRIVAL}
        onReload={jest.fn()}
        onDismiss={onDismiss}
        onOpenNotes={jest.fn()}
      />
    );

    await user.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it("has no axe violations, inside the Notifications region's status", async () => {
    render(
      <UpdateBannerUI
        notice={ARRIVAL}
        onReload={jest.fn()}
        onDismiss={jest.fn()}
        onOpenNotes={jest.fn()}
      />
    );
    expect(
      await screen.findByText("Version 1.4.0 has new release notes.")
    ).toBeInTheDocument();
    await expectNoAxeViolations(document.body);
  });
});

// ── UpdateBanner (container) ────────────────────────────────────────

describe("UpdateBanner", () => {
  it("renders the banner when an update is available", () => {
    mockUseAppVersion.mockReturnValue({
      updateAvailable: true,
      dismiss: jest.fn(),
    });

    renderBanner();
    expect(screen.getByText("A new version is available.")).toBeInTheDocument();
  });

  it("names the polled build's release (#1128)", () => {
    mockUseAppVersion.mockReturnValue({
      updateAvailable: true,
      latestRelease: "1.4.0",
      dismiss: jest.fn(),
    });

    renderBanner();
    expect(
      screen.getByText("Version 1.4.0 is available. Reload to see what's new.")
    ).toBeInTheDocument();
  });

  it("does not render the banner when no update is available", () => {
    mockUseAppVersion.mockReturnValue({
      updateAvailable: false,
      dismiss: jest.fn(),
    });

    renderBanner();
    expect(
      screen.queryByText("A new version is available.")
    ).not.toBeInTheDocument();
  });

  it("calls dismiss from the hook when Dismiss is clicked", async () => {
    const user = userEvent.setup();
    const dismiss = jest.fn();
    mockUseAppVersion.mockReturnValue({ updateAvailable: true, dismiss });

    renderBanner();
    await user.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(dismiss).toHaveBeenCalledTimes(1);
  });
});

describe("UpdateBanner accessibility (#797)", () => {
  it("announces itself politely, inside the Notifications region", () => {
    mockUseAppVersion.mockReturnValue({
      updateAvailable: true,
      dismiss: jest.fn(),
    });
    renderBanner();
    const status = screen.getByRole("status");
    expect(status).toHaveTextContent("A new version is available.");
    expect(document.getElementById("notifications")).toContainElement(status);
  });

  it("shares its open state through useUpdateNotice", async () => {
    const { useUpdateNotice } = await import("../utils/update-notice.context");
    mockUseAppVersion.mockReturnValue({
      updateAvailable: true,
      dismiss: jest.fn(),
    });
    const Probe = () => (
      <span data-testid="open">{String(useUpdateNotice().open)}</span>
    );
    render(
      <UpdateNoticeProvider>
        <Probe />
      </UpdateNoticeProvider>
    );
    expect(screen.getByTestId("open")).toHaveTextContent("true");
  });

  it("is closed with no provider", async () => {
    const { useUpdateNotice } = await import("../utils/update-notice.context");
    const Probe = () => (
      <span data-testid="open">{String(useUpdateNotice().open)}</span>
    );
    render(<Probe />);
    expect(screen.getByTestId("open")).toHaveTextContent("false");
  });
});
