import { jest } from "@jest/globals";
import type { ReleaseNoteRecord } from "@portalai/core/content";

const { render, screen, within, expectNoAxeViolations } =
  await import("./test-utils");
const { VersionHistoryUI } =
  await import("../components/VersionHistory.component");

const records: ReleaseNoteRecord[] = [
  {
    version: "1.10.0",
    date: "2027-02-01",
    features: ["You can now pin a chart to a station."],
    updates: ["Help search finds more phrasings."],
    fixes: ["Charts load again after a sync."],
  },
  {
    version: "1.9.0",
    date: "2027-01-12",
    features: [],
    updates: [],
    fixes: ["Station names no longer truncate."],
  },
];

describe("VersionHistoryUI (#1128)", () => {
  it("lists versions in the order given, newest first, each a heading", () => {
    render(<VersionHistoryUI records={records} />);

    const headings = screen.getAllByRole("heading", { level: 3 });
    expect(headings.map((h) => h.textContent)).toEqual([
      "Version 1.10.0",
      "Version 1.9.0",
    ]);
  });

  it("groups each version's notes as New features, Updates, Bug fixes", () => {
    render(<VersionHistoryUI records={records} />);

    const newest = screen.getByRole("region", { name: "Version 1.10.0" });
    expect(
      within(newest)
        .getAllByRole("heading", { level: 4 })
        .map((h) => h.textContent)
    ).toEqual(["New features", "Updates", "Bug fixes"]);
    expect(
      within(newest).getByText("Charts load again after a sync.")
    ).toBeInTheDocument();
  });

  it("omits a group with no notes", () => {
    render(<VersionHistoryUI records={records} />);

    const older = screen.getByRole("region", { name: "Version 1.9.0" });
    expect(
      within(older)
        .getAllByRole("heading", { level: 4 })
        .map((h) => h.textContent)
    ).toEqual(["Bug fixes"]);
  });

  it("shows each version's release date", () => {
    render(<VersionHistoryUI records={records} />);

    const newest = screen.getByRole("region", { name: "Version 1.10.0" });
    const time = newest.querySelector("time");
    expect(time).toHaveAttribute("dateTime", "2027-02-01");
    expect(time?.textContent).toMatch(/2027/);
  });

  it("anchors each version for #version-history-entry-<slug> links", () => {
    const registerEntryRef = jest.fn();
    render(
      <VersionHistoryUI records={records} registerEntryRef={registerEntryRef} />
    );

    expect(
      screen.getByRole("region", { name: "Version 1.10.0" })
    ).toHaveAttribute("id", "version-history-entry-1-10-0");
    expect(registerEntryRef).toHaveBeenCalledWith(
      "1-10-0",
      expect.any(HTMLElement)
    );
  });

  it("says so when no release has notes yet", () => {
    render(<VersionHistoryUI records={[]} />);

    expect(screen.getByText("No release notes yet.")).toBeInTheDocument();
    expect(screen.queryByRole("heading")).not.toBeInTheDocument();
  });

  it("has no axe violations", async () => {
    const { container } = render(<VersionHistoryUI records={records} />);
    await expectNoAxeViolations(container);
  });
});
