import { jest } from "@jest/globals";

// #1350: every member reads the calendar, so the tab needs no capability.
const mockUseCapabilities = jest.fn();
jest.unstable_mockModule("../utils/use-capabilities.util", () => ({
  useCapabilities: mockUseCapabilities,
}));

const { render, screen, fireEvent } = await import("./test-utils");
const { SettingsView } = await import("../views/Settings.view");

describe("Settings › Calendar tab (#1350)", () => {
  beforeEach(() =>
    mockUseCapabilities.mockReturnValue({
      roles: ["member"],
      can: () => false,
      capabilitiesKnown: true,
    })
  );
  afterEach(() => window.history.replaceState(null, "", "/settings"));

  it("shows to a member with no capabilities and opens its own panel", () => {
    render(<SettingsView />);
    fireEvent.click(screen.getByRole("tab", { name: "Calendar" }));
    expect(screen.getByRole("tab", { name: "Calendar" })).toHaveAttribute(
      "aria-selected",
      "true"
    );
    expect(document.getElementById("tabpanel-6")).toBeVisible();
    expect(document.getElementById("tabpanel-0")).not.toBeVisible();
  });

  it("opens from ?tab=calendar", () => {
    window.history.replaceState(null, "", "/settings?tab=calendar");
    render(<SettingsView />);
    expect(screen.getByRole("tab", { name: "Calendar" })).toHaveAttribute(
      "aria-selected",
      "true"
    );
  });
});
