import { jest } from "@jest/globals";
import React from "react";
import type { RoutedGlossaryEntry } from "../utils/glossary-routes.util";

const { render, screen, within, expectNoAxeViolations } =
  await import("./test-utils");
const userEvent = (await import("@testing-library/user-event")).default;
const { GlossaryList } = await import("../components/GlossaryList.component");
const { GlossaryCategory, contentEntrySlug } =
  await import("@portalai/core/content");

const fixture: RoutedGlossaryEntry[] = [
  {
    term: "Connector Instance",
    category: GlossaryCategory.DataSources,
    definition: "A live connection to a data source.",
    example: "Upload a CSV file to create a connector instance.",
    relatedTerms: ["Connector Definition"],
    pageRoute: "/connectors",
    pageLabel: "Connectors",
  },
  {
    term: "Field Mapping",
    category: GlossaryCategory.DataModeling,
    definition: "A link from a raw field to a column definition.",
  },
  {
    term: "Station",
    category: GlossaryCategory.Analytics,
    definition: "A workspace bundling connectors and tool packs.",
    example: "Create a Sales station.",
    relatedTerms: ["Connector Instance"],
    pageRoute: "/stations",
    pageLabel: "Stations",
  },
  {
    term: "AI Model",
    category: GlossaryCategory.System,
    definition: "The model a role in the organization uses.",
    pageRoute: "/settings?tab=organization#ai-models",
    pageLabel: "Settings → AI models",
  },
];

/**
 * Expansion is controlled since #365 — a `#glossary-entry-<slug>` anchor has
 * to be able to open an entry that is already on screen, which uncontrolled
 * `defaultExpanded` could not do. This harness holds the set so the behavior
 * tests still read as a user clicking accordions.
 */
const ControlledGlossaryList: React.FC<{
  entries?: RoutedGlossaryEntry[];
  initialExpanded?: string[];
  onSelectTerm?: (term: string) => void;
  registerEntryRef?: (slug: string, el: HTMLElement | null) => void;
}> = ({ entries = fixture, initialExpanded = [], ...rest }) => {
  const [expanded, setExpanded] = React.useState<Set<string>>(
    new Set(initialExpanded)
  );

  return (
    <GlossaryList
      entries={entries}
      expandedSlugs={expanded}
      onToggleEntry={(slug) =>
        setExpanded((prev) => {
          const next = new Set(prev);
          if (next.has(slug)) next.delete(slug);
          else next.add(slug);
          return next;
        })
      }
      {...rest}
    />
  );
};

describe("GlossaryList", () => {
  it("renders one accordion per provided entry", () => {
    render(<ControlledGlossaryList />);
    expect(
      screen.getByTestId("glossary-entry-connector-instance")
    ).toBeInTheDocument();
    expect(
      screen.getByTestId("glossary-entry-field-mapping")
    ).toBeInTheDocument();
    expect(screen.getByTestId("glossary-entry-station")).toBeInTheDocument();
  });

  it("renders the category label as a chip on each entry", () => {
    render(<ControlledGlossaryList />);
    expect(
      screen.getByTestId("glossary-category-chip-connector-instance")
    ).toHaveTextContent("Data Sources");
    expect(
      screen.getByTestId("glossary-category-chip-field-mapping")
    ).toHaveTextContent("Data Modeling");
    expect(
      screen.getByTestId("glossary-category-chip-station")
    ).toHaveTextContent("Analytics");
  });

  it("expanding an accordion reveals definition, example, related, and 'Found on'", async () => {
    const user = userEvent.setup();
    render(<ControlledGlossaryList />);

    const entry = screen.getByTestId("glossary-entry-connector-instance");
    await user.click(within(entry).getByText("Connector Instance"));

    expect(
      within(entry).getByText("A live connection to a data source.")
    ).toBeInTheDocument();
    expect(within(entry).getByText("Example")).toBeInTheDocument();
    expect(
      within(entry).getByText(
        "Upload a CSV file to create a connector instance."
      )
    ).toBeInTheDocument();
    expect(within(entry).getByText("Related")).toBeInTheDocument();
    expect(within(entry).getByText("Connector Definition")).toBeInTheDocument();
    expect(within(entry).getByText("Found on")).toBeInTheDocument();
    // #1393: the page by name, as a link to it.
    const link = within(entry).getByRole("link", { name: "Connectors" });
    expect(link).toHaveAttribute("href", "/connectors");
    expect(within(entry).queryByText("/connectors")).not.toBeInTheDocument();
  });

  it("#1393: following 'Found on' navigates to the page", async () => {
    const user = userEvent.setup();
    const { router } = render(
      <ControlledGlossaryList initialExpanded={["connector-instance"]} />
    );
    const entry = screen.getByTestId("glossary-entry-connector-instance");
    await user.click(within(entry).getByRole("link", { name: "Connectors" }));
    expect(router.state.location.pathname).toBe("/connectors");
  });

  it("#1393: a section link names the page and section and keeps its tab and anchor", async () => {
    render(<ControlledGlossaryList initialExpanded={["ai-model"]} />);
    const entry = screen.getByTestId("glossary-entry-ai-model");
    const link = within(entry).getByRole("link", {
      name: "Settings → AI models",
    });
    expect(link).toHaveAttribute(
      "href",
      "/settings?tab=organization#ai-models"
    );
    await expectNoAxeViolations(entry);
  });

  it("omits 'Example' section when entry has no example", () => {
    render(
      <ControlledGlossaryList
        entries={[fixture[1]]}
        initialExpanded={["field-mapping"]}
      />
    );
    const entry = screen.getByTestId("glossary-entry-field-mapping");
    expect(within(entry).queryByText("Example")).not.toBeInTheDocument();
  });

  it("omits 'Related' section when entry has no relatedTerms", () => {
    render(
      <ControlledGlossaryList
        entries={[fixture[1]]}
        initialExpanded={["field-mapping"]}
      />
    );
    const entry = screen.getByTestId("glossary-entry-field-mapping");
    expect(within(entry).queryByText("Related")).not.toBeInTheDocument();
  });

  it("omits 'Found on' section when entry has no pageRoute", () => {
    render(
      <ControlledGlossaryList
        entries={[fixture[1]]}
        initialExpanded={["field-mapping"]}
      />
    );
    const entry = screen.getByTestId("glossary-entry-field-mapping");
    expect(within(entry).queryByText("Found on")).not.toBeInTheDocument();
  });

  it("clicking a related term invokes onSelectTerm with that term", async () => {
    const user = userEvent.setup();
    const onSelectTerm = jest.fn();
    render(
      <ControlledGlossaryList
        initialExpanded={["connector-instance"]}
        onSelectTerm={onSelectTerm}
      />
    );

    const entry = screen.getByTestId("glossary-entry-connector-instance");
    await user.click(within(entry).getByText("Connector Definition"));
    expect(onSelectTerm).toHaveBeenCalledWith("Connector Definition");
  });

  it("renders empty-state message when entries array is empty", () => {
    render(<ControlledGlossaryList entries={[]} />);
    expect(screen.getByTestId("glossary-empty")).toBeInTheDocument();
    expect(
      screen.getByText("No glossary entries match your search.")
    ).toBeInTheDocument();
  });
});

// ── Controlled expansion (#365) ─────────────────────────────────────

describe("GlossaryList expansion", () => {
  const renderControlled = (
    props: Partial<React.ComponentProps<typeof GlossaryList>> = {}
  ) =>
    render(
      <GlossaryList
        entries={fixture}
        expandedSlugs={new Set<string>()}
        onToggleEntry={jest.fn()}
        {...props}
      />
    );

  it("expands exactly the entries named in expandedSlugs", () => {
    renderControlled({ expandedSlugs: new Set(["station"]) });

    expect(
      within(screen.getByTestId("glossary-entry-station")).getByText(
        "A workspace bundling connectors and tool packs."
      )
    ).toBeVisible();
    expect(
      within(screen.getByTestId("glossary-entry-field-mapping")).getByText(
        "A link from a raw field to a column definition."
      )
    ).not.toBeVisible();
  });

  it("opens an entry that is already mounted when the set changes", () => {
    // The bug uncontrolled `defaultExpanded` had: an accordion already on
    // screen ignored a later expansion request, so a deep link scrolled to a
    // collapsed entry. The node must stay the same and still open.
    const { rerender } = renderControlled();
    const before = screen.getByTestId("glossary-entry-station");
    expect(
      within(before).getByText(
        "A workspace bundling connectors and tool packs."
      )
    ).not.toBeVisible();

    rerender(
      <GlossaryList
        entries={fixture}
        expandedSlugs={new Set(["station"])}
        onToggleEntry={jest.fn()}
      />
    );

    const after = screen.getByTestId("glossary-entry-station");
    expect(after).toBe(before); // no remount
    expect(
      within(after).getByText("A workspace bundling connectors and tool packs.")
    ).toBeVisible();
  });

  it("reports a toggle with the entry slug", async () => {
    const user = userEvent.setup();
    const onToggleEntry = jest.fn();
    renderControlled({ onToggleEntry });

    await user.click(
      within(screen.getByTestId("glossary-entry-station")).getByText("Station")
    );

    expect(onToggleEntry).toHaveBeenCalledWith("station");
  });

  it("registers entry refs by slug, and clears them on unmount", () => {
    const registerEntryRef = jest.fn();
    const { unmount } = renderControlled({ registerEntryRef });

    expect(registerEntryRef).toHaveBeenCalledWith(
      "station",
      expect.any(HTMLElement)
    );
    registerEntryRef.mockClear();

    unmount();
    expect(registerEntryRef).toHaveBeenCalledWith("station", null);
  });
});

describe("GlossaryList accessibility", () => {
  // #1138: definitions render through core's themed Markdown, compact like
  // the body2 text around them; the example line in its italic tone.
  it("renders a definition and its example through the compact themed Markdown", async () => {
    const user = userEvent.setup();
    render(<ControlledGlossaryList />);
    const entry = screen.getByTestId("glossary-entry-connector-instance");
    await user.click(within(entry).getByText("Connector Instance"));
    const prose = entry.querySelectorAll("[data-markdown]");
    expect(prose).toHaveLength(2);
    prose.forEach((el) =>
      expect(el).toHaveAttribute("data-density", "compact")
    );
    expect(prose[0]).toHaveAttribute("data-tone", "default");
    expect(prose[0]).toHaveTextContent("A live connection to a data source.");
    expect(prose[1]).toHaveAttribute("data-tone", "example");
  });

  it("has no axe violations with an entry expanded", async () => {
    const { container } = render(
      <ControlledGlossaryList
        onSelectTerm={jest.fn()}
        initialExpanded={["connector-instance"]}
      />
    );
    expect(screen.getByText(fixture[0].definition)).toBeVisible();
    await expectNoAxeViolations(container);
  });

  it("names each expanded entry's region by its term, so two open entries aren't identical landmarks (#799)", async () => {
    const { container } = render(
      <ControlledGlossaryList
        onSelectTerm={jest.fn()}
        initialExpanded={fixture
          .slice(0, 2)
          .map((e) => contentEntrySlug(e.term))}
      />
    );
    for (const e of fixture.slice(0, 2)) {
      expect(
        screen.getByRole("region", { name: new RegExp(e.term) })
      ).toBeVisible();
    }
    await expectNoAxeViolations(container);
  });
});
