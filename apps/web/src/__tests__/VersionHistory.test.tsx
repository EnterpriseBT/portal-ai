import { jest } from "@jest/globals";
import { useState, type FC } from "react";
import type { ReleaseNoteRecord } from "@portalai/core/content";

const { render, screen, within, expectNoAxeViolations } =
  await import("./test-utils");
const userEvent = (await import("@testing-library/user-event")).default;
const { VersionHistoryUI } =
  await import("../components/VersionHistory.component");

const records: ReleaseNoteRecord[] = [
  {
    version: "1.10.0",
    date: "2027-02-01",
    features: ["You can now pin a chart to a station.", "Maps show a key."],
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

/** Expansion is controlled (#365); this harness holds the set, as Help does. */
const Controlled: FC<{
  initialExpanded?: string[];
  registerEntryRef?: (slug: string, el: HTMLElement | null) => void;
}> = ({ initialExpanded = ["1-10-0"], registerEntryRef }) => {
  const [expanded, setExpanded] = useState(new Set(initialExpanded));
  return (
    <VersionHistoryUI
      records={records}
      expandedSlugs={expanded}
      onToggleEntry={(slug) =>
        setExpanded((prev) => {
          const next = new Set(prev);
          if (next.has(slug)) next.delete(slug);
          else next.add(slug);
          return next;
        })
      }
      registerEntryRef={registerEntryRef}
    />
  );
};

const summary = (version: string) =>
  screen.getByRole("button", { name: new RegExp(`^Version ${version}\\b`) });

describe("VersionHistoryUI (#1128)", () => {
  it("lists versions newest first, each a heading", () => {
    render(<Controlled />);

    expect(
      screen
        .getAllByRole("heading", { level: 3 })
        // The date ("01 Feb 2027") follows the version with no separator.
        .map(
          (h) => h.textContent?.match(/^Version [\d.]+?(?=\d{2} [A-Z])/)?.[0]
        )
    ).toEqual(["Version 1.10.0", "Version 1.9.0"]);
  });

  it("marks only the newest version as Latest", () => {
    render(<Controlled />);

    expect(within(summary("1.10.0")).getByText("Latest")).toBeInTheDocument();
    expect(within(summary("1.9.0")).queryByText("Latest")).toBeNull();
  });

  it("shows each version's release date in its header", () => {
    render(<Controlled />);

    const time = summary("1.10.0").querySelector("time");
    expect(time).toHaveAttribute("dateTime", "2027-02-01");
    // #1407: a calendar date, in the fixed format, never shifted by a zone.
    expect(time?.textContent).toBe("01 Feb 2027");
  });

  it("opens the versions it's handed and keeps the rest collapsed", () => {
    render(<Controlled />);

    expect(summary("1.10.0")).toHaveAttribute("aria-expanded", "true");
    expect(summary("1.9.0")).toHaveAttribute("aria-expanded", "false");
    expect(screen.getByText("Charts load again after a sync.")).toBeVisible();
  });

  it("expands and collapses a version from its header", async () => {
    const user = userEvent.setup();
    render(<Controlled />);

    await user.click(summary("1.9.0"));
    expect(summary("1.9.0")).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("Station names no longer truncate.")).toBeVisible();

    await user.click(summary("1.10.0"));
    expect(summary("1.10.0")).toHaveAttribute("aria-expanded", "false");
  });

  it("groups notes as New features, Updates, Bug fixes, omitting empty groups", () => {
    render(<Controlled initialExpanded={["1-10-0", "1-9-0"]} />);

    const newest = screen.getByTestId("version-history-entry-1-10-0");
    expect(
      within(newest)
        .getAllByRole("heading", { level: 4 })
        .map((h) => h.textContent)
    ).toEqual(["New features", "Updates", "Bug fixes"]);

    const older = screen.getByTestId("version-history-entry-1-9-0");
    expect(
      within(older)
        .getAllByRole("heading", { level: 4 })
        .map((h) => h.textContent)
    ).toEqual(["Bug fixes"]);
  });

  it("lists each group's notes as list items", () => {
    render(<Controlled />);

    const newest = screen.getByTestId("version-history-entry-1-10-0");
    const lists = within(newest).getAllByRole("list");
    expect(
      within(lists[0])
        .getAllByRole("listitem")
        .map((li) => li.textContent)
    ).toEqual(["You can now pin a chart to a station.", "Maps show a key."]);
  });

  it("renders two identical notes as two rows", () => {
    render(
      <VersionHistoryUI
        records={[
          {
            version: "2.0.0",
            date: "2027-03-01",
            features: [],
            updates: [],
            fixes: ["Charts load again.", "Charts load again."],
          },
        ]}
        expandedSlugs={new Set(["2-0-0"])}
        onToggleEntry={jest.fn()}
      />
    );

    expect(screen.getAllByText("Charts load again.")).toHaveLength(2);
  });

  it("anchors each version for #version-history-entry-<slug> links", () => {
    const registerEntryRef = jest.fn();
    render(<Controlled registerEntryRef={registerEntryRef} />);

    expect(screen.getByTestId("version-history-entry-1-10-0")).toHaveAttribute(
      "id",
      "version-history-entry-1-10-0"
    );
    expect(registerEntryRef).toHaveBeenCalledWith(
      "1-10-0",
      expect.any(HTMLElement)
    );
  });

  it("says so when no release has notes yet", () => {
    render(
      <VersionHistoryUI
        records={[]}
        expandedSlugs={new Set()}
        onToggleEntry={jest.fn()}
      />
    );

    expect(screen.getByText("No release notes yet.")).toBeInTheDocument();
    expect(screen.queryByRole("heading")).not.toBeInTheDocument();
  });

  it("has no axe violations, collapsed or expanded", async () => {
    const { container } = render(
      <Controlled initialExpanded={["1-10-0", "1-9-0"]} />
    );
    await expectNoAxeViolations(container);
  });
});
