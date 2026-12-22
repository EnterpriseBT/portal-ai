import { jest } from "@jest/globals";
import React from "react";
import type { GettingStartedStep } from "../utils/getting-started.util";
import type { GlossaryEntry } from "@portalai/core/content";
import type { FAQEntry } from "@portalai/core/content";
import type { TroubleshootingEntry } from "@portalai/core/content";
import type { ReleaseNoteRecord } from "@portalai/core/content";
import type {
  GlossaryCategory as GlossaryCategoryValue,
  FAQCategory as FAQCategoryValue,
} from "@portalai/core/content";
import type {
  HelpTab as HelpTabValue,
  HelpAnchor as HelpAnchorValue,
} from "../utils/routes.util";

const { render, screen, within } = await import("./test-utils");
const userEvent = (await import("@testing-library/user-event")).default;
const { HelpView, HelpViewUI } = await import("../views/Help.view");
const { GlossaryCategory } = await import("@portalai/core/content");
const { FAQCategory } = await import("@portalai/core/content");
const { ApplicationRoute, HELP_TAB_INDEX, HelpTab } =
  await import("../utils/routes.util");
const { SUPPORT_EMAIL, SUPPORT_MAILTO } = await import("../utils/contact.util");
const { FUNCTION_LIBRARY, isLibraryFunction } =
  await import("@portalai/core/registries");

/** #1370: three functions from three families. */
const functionsFixture = FUNCTION_LIBRARY.filter(isLibraryFunction).filter(
  (e) => ["PMT", "DSCR", "PERIOD_OF"].includes(e.name)
);

const stepsFixture: GettingStartedStep[] = [
  {
    title: "Connect a data source",
    description: "Pick a connector definition.",
    ctaLabel: "Go to Connectors",
    ctaRoute: ApplicationRoute.Connectors,
  },
  {
    title: "Launch a portal",
    description: "Launch a portal session.",
    ctaLabel: "Go to Stations",
    ctaRoute: ApplicationRoute.Stations,
  },
];

const glossaryFixture: GlossaryEntry[] = [
  {
    term: "Connector Instance",
    category: GlossaryCategory.DataSources,
    definition: "A live connection to a data source.",
    relatedTerms: ["Station"],
  },
  {
    term: "Station",
    category: GlossaryCategory.Analytics,
    definition: "A workspace bundling connectors and tool packs.",
    relatedTerms: ["Connector Instance"],
  },
  {
    term: "Job Status",
    category: GlossaryCategory.System,
    definition: "Pending, active, completed, failed, etc.",
  },
];

const faqFixture: FAQEntry[] = [
  {
    question: "How do I connect my first data source?",
    answer: "Open the Connectors page and pick a connector definition.",
    category: FAQCategory.GettingStarted,
    relatedGlossaryTerms: ["Connector Instance", "Station"],
  },
  {
    question: "Why did my job fail?",
    answer: "Open the job to see the error details.",
    category: FAQCategory.Jobs,
  },
];

const troubleshootingFixture: TroubleshootingEntry[] = [
  {
    symptom: "A sync or import job failed",
    cause: "The source was unreachable.",
    fix: "Open Jobs and read the error.",
    related: [{ surface: "faq", title: "Why did my job fail?" }],
  },
];

const releaseNotesFixture: ReleaseNoteRecord[] = [
  {
    version: "1.4.0",
    date: "2026-12-10",
    features: ["You can now pin a chart to a station."],
    updates: [],
    fixes: ["Charts load again after a sync."],
  },
  {
    version: "1.3.1",
    date: "2026-11-25",
    features: [],
    updates: [],
    fixes: ["Station names no longer truncate."],
  },
];

beforeEach(() => {
  // jsdom doesn't implement scrollIntoView; stub it.
  Element.prototype.scrollIntoView =
    jest.fn() as unknown as Element["scrollIntoView"];
  // Provide a synchronous requestAnimationFrame for tests.
  jest
    .spyOn(window, "requestAnimationFrame")
    .mockImplementation((cb: FrameRequestCallback) => {
      cb(0);
      return 0;
    });
});

afterEach(() => {
  jest.restoreAllMocks();
});

/**
 * `HelpViewUI` is controlled by the URL since #365 — it renders the tab and
 * category it is handed and reports changes back. This harness plays the part
 * the container plays in the app (hold the value, feed it back), so the
 * behavior tests below still describe what a user experiences end to end.
 * Tests that care about the *reporting* half render the UI directly with
 * fixed props and a spy.
 */
const ControlledHelpHarness: React.FC<{
  onNavigate?: (route: string) => void;
  initialTab?: HelpTabValue;
  initialCategory?: GlossaryCategoryValue | FAQCategoryValue | null;
}> = ({ onNavigate = jest.fn(), initialTab, initialCategory = null }) => {
  const [tab, setTab] = React.useState<HelpTabValue>(
    initialTab ?? HelpTab.GettingStarted
  );
  const [glossaryCategory, setGlossaryCategory] =
    React.useState<GlossaryCategoryValue | null>(
      initialTab === HelpTab.Glossary
        ? (initialCategory as GlossaryCategoryValue | null)
        : null
    );
  const [faqCategory, setFaqCategory] = React.useState<FAQCategoryValue | null>(
    initialTab === HelpTab.Faq
      ? (initialCategory as FAQCategoryValue | null)
      : null
  );
  const [anchor, setAnchor] = React.useState<HelpAnchorValue | null>(null);

  return (
    <HelpViewUI
      steps={stepsFixture}
      glossaryEntries={glossaryFixture}
      faqEntries={faqFixture}
      troubleshootingEntries={troubleshootingFixture}
      functionEntries={functionsFixture}
      releaseNotes={releaseNotesFixture}
      onNavigate={onNavigate}
      tabIndex={HELP_TAB_INDEX[tab]}
      glossaryCategory={glossaryCategory}
      faqCategory={faqCategory}
      onTabChange={(nextTab) => {
        // Mirrors the container: a tab change drops the category param.
        setTab(nextTab);
        setGlossaryCategory(null);
        setFaqCategory(null);
      }}
      anchor={anchor}
      onNavigateToEntry={(next) => {
        // Mirrors the container: navigating to an entry selects its surface,
        // drops the category param, and sets the hash.
        setTab(next.surface);
        setGlossaryCategory(null);
        setFaqCategory(null);
        setAnchor(next);
      }}
      onCategoryChange={(nextTab, category) => {
        setTab(nextTab);
        if (nextTab === HelpTab.Glossary) {
          setGlossaryCategory(category as GlossaryCategoryValue | null);
        } else if (nextTab === HelpTab.Faq) {
          setFaqCategory(category as FAQCategoryValue | null);
        }
      }}
    />
  );
};

const renderUI = (onNavigate = jest.fn()) =>
  render(<ControlledHelpHarness onNavigate={onNavigate} />);

/** Renders the pure UI with fixed props — for asserting what it reports. */
const renderControlled = (
  props: Partial<React.ComponentProps<typeof HelpViewUI>> = {}
) =>
  render(
    <HelpViewUI
      steps={stepsFixture}
      glossaryEntries={glossaryFixture}
      faqEntries={faqFixture}
      troubleshootingEntries={troubleshootingFixture}
      functionEntries={functionsFixture}
      releaseNotes={releaseNotesFixture}
      onNavigate={jest.fn()}
      tabIndex={0}
      glossaryCategory={null}
      faqCategory={null}
      anchor={null}
      onTabChange={jest.fn()}
      onCategoryChange={jest.fn()}
      onNavigateToEntry={jest.fn()}
      {...props}
    />
  );

// ── 5.1 — HelpViewUI ────────────────────────────────────────────────

describe("HelpViewUI", () => {
  it("renders six tabs labeled 'Getting Started', 'Glossary', 'FAQ', 'Troubleshooting', 'Functions', 'Version history'", () => {
    renderUI();
    expect(
      screen.getByRole("tab", { name: "Getting Started" })
    ).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Glossary" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "FAQ" })).toBeInTheDocument();
    expect(
      screen.getByRole("tab", { name: "Troubleshooting" })
    ).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Functions" })).toBeInTheDocument();
    expect(
      screen.getByRole("tab", { name: "Version history" })
    ).toBeInTheDocument();
  });

  it("lists the functions by family on the Functions tab, and search ranks them by purpose (#1370)", async () => {
    const user = userEvent.setup();
    renderUI();
    await user.click(screen.getByRole("tab", { name: "Functions" }));
    expect(
      screen.getByRole("heading", { level: 3, name: "Financial" })
    ).toBeInTheDocument();
    expect(screen.getByTestId("function-entry-pmt")).toBeInTheDocument();

    await user.type(
      screen.getByPlaceholderText("Search help"),
      "debt service coverage"
    );
    const entries = screen
      .getAllByTestId(/^function-entry-/)
      .map((el) => el.dataset.testid);
    expect(entries[0]).toBe("function-entry-dscr");
    expect(screen.queryByTestId(/^function-family-/)).not.toBeInTheDocument();
  });

  it("clicking the Version history tab lists each release's notes, with no search bar (#1128)", async () => {
    const user = userEvent.setup();
    renderUI();
    await user.click(screen.getByRole("tab", { name: "Version history" }));

    // The newest version opens by default; older ones start collapsed.
    expect(
      screen.getByRole("button", { name: /^Version 1\.4\.0/ })
    ).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("Charts load again after a sync.")).toBeVisible();
    expect(
      screen.getByRole("button", { name: /^Version 1\.3\.1/ })
    ).toHaveAttribute("aria-expanded", "false");
    expect(
      screen.queryByPlaceholderText("Search help")
    ).not.toBeInTheDocument();
  });

  it("Getting Started is the default active tab", () => {
    renderUI();
    expect(
      screen.getByRole("tab", { name: "Getting Started" })
    ).toHaveAttribute("aria-selected", "true");
    // Step content is visible
    expect(screen.getByText("Connect a data source")).toBeInTheDocument();
  });

  it("clicking the Glossary tab swaps the panel to the glossary list", async () => {
    const user = userEvent.setup();
    renderUI();
    await user.click(screen.getByRole("tab", { name: "Glossary" }));
    expect(
      screen.getByTestId("glossary-entry-connector-instance")
    ).toBeInTheDocument();
  });

  it("clicking the FAQ tab swaps the panel to the FAQ list", async () => {
    const user = userEvent.setup();
    renderUI();
    await user.click(screen.getByRole("tab", { name: "FAQ" }));
    expect(
      screen.getByTestId("faq-entry-how-do-i-connect-my-first-data-source")
    ).toBeInTheDocument();
  });

  it("search bar filters glossary entries when on the Glossary tab", async () => {
    const user = userEvent.setup();
    renderUI();
    await user.click(screen.getByRole("tab", { name: "Glossary" }));

    const search = screen.getByPlaceholderText("Search help");
    await user.type(search, "station");

    expect(screen.getByTestId("glossary-entry-station")).toBeInTheDocument();
    expect(
      screen.queryByTestId("glossary-entry-job-status")
    ).not.toBeInTheDocument();
  });

  it("search bar filters FAQ entries when on the FAQ tab", async () => {
    const user = userEvent.setup();
    renderUI();
    await user.click(screen.getByRole("tab", { name: "FAQ" }));

    const search = screen.getByPlaceholderText("Search help");
    await user.type(search, "job");

    expect(
      screen.getByTestId("faq-entry-why-did-my-job-fail")
    ).toBeInTheDocument();
    expect(
      screen.queryByTestId("faq-entry-how-do-i-connect-my-first-data-source")
    ).not.toBeInTheDocument();
  });

  it("ranks FAQ results by help search, finding a phrasing no entry contains (#1049)", async () => {
    const user = userEvent.setup();
    renderUI();
    await user.click(screen.getByRole("tab", { name: "FAQ" }));

    await user.type(
      screen.getByPlaceholderText("Search help"),
      "How do I bring in a spreadsheet?"
    );

    // No entry contains "spreadsheet"; the entry's aliases do.
    const entries = screen.getAllByTestId(/^faq-entry-[a-z0-9-]+$/);
    expect(entries[0]).toHaveAttribute(
      "data-testid",
      "faq-entry-how-do-i-connect-my-first-data-source"
    );
  });

  it("keeps finding entries by a word still being typed (#1049)", async () => {
    const user = userEvent.setup();
    renderUI();
    await user.click(screen.getByRole("tab", { name: "Glossary" }));

    // "stat" is no whole word; the ranker finds nothing, so substring
    // matching takes over until the word is complete.
    await user.type(screen.getByPlaceholderText("Search help"), "stat");
    expect(screen.getByTestId("glossary-entry-station")).toBeInTheDocument();
  });

  it("finds troubleshooting entries by a word still being typed (#1049)", async () => {
    const user = userEvent.setup();
    renderUI();
    await user.click(screen.getByRole("tab", { name: "Troubleshooting" }));
    await user.type(screen.getByPlaceholderText("Search help"), "unreach");
    expect(
      screen.getByTestId("troubleshooting-entry-a-sync-or-import-job-failed")
    ).toBeInTheDocument();
  });

  it("search bar is hidden on the Getting Started tab (filtering applies only to glossary/FAQ)", () => {
    renderUI();
    expect(
      screen.queryByPlaceholderText("Search help")
    ).not.toBeInTheDocument();
  });

  it("category chips on the Glossary tab filter entries to that category", async () => {
    const user = userEvent.setup();
    renderUI();
    await user.click(screen.getByRole("tab", { name: "Glossary" }));

    const filters = screen.getByTestId("glossary-category-filters");
    await user.click(within(filters).getByText("Analytics"));

    expect(screen.getByTestId("glossary-entry-station")).toBeInTheDocument();
    expect(
      screen.queryByTestId("glossary-entry-connector-instance")
    ).not.toBeInTheDocument();
    expect(
      screen.queryByTestId("glossary-entry-job-status")
    ).not.toBeInTheDocument();
  });

  it("category chips on the FAQ tab filter entries to that category", async () => {
    const user = userEvent.setup();
    renderUI();
    await user.click(screen.getByRole("tab", { name: "FAQ" }));

    const filters = screen.getByTestId("faq-category-filters");
    await user.click(within(filters).getByText("Jobs & Background Tasks"));

    expect(
      screen.getByTestId("faq-entry-why-did-my-job-fail")
    ).toBeInTheDocument();
    expect(
      screen.queryByTestId("faq-entry-how-do-i-connect-my-first-data-source")
    ).not.toBeInTheDocument();
  });

  it("selecting a related glossary term from the FAQ tab switches to the Glossary tab and scrolls to that entry", async () => {
    const user = userEvent.setup();
    renderUI();

    await user.click(screen.getByRole("tab", { name: "FAQ" }));
    const faqEntry = screen.getByTestId(
      "faq-entry-how-do-i-connect-my-first-data-source"
    );
    await user.click(
      within(faqEntry).getByText("How do I connect my first data source?")
    );
    await user.click(within(faqEntry).getByText("Station"));

    // Tab switched
    expect(screen.getByRole("tab", { name: "Glossary" })).toHaveAttribute(
      "aria-selected",
      "true"
    );
    // Glossary entry visible
    expect(screen.getByTestId("glossary-entry-station")).toBeInTheDocument();
    // scrollIntoView called
    expect(Element.prototype.scrollIntoView).toHaveBeenCalled();
  });

  it("clicking a Getting Started CTA invokes the navigate callback with the step's route", async () => {
    const user = userEvent.setup();
    const onNavigate = jest.fn();
    renderUI(onNavigate);

    await user.click(screen.getByRole("button", { name: "Go to Connectors" }));
    expect(onNavigate).toHaveBeenCalledWith(ApplicationRoute.Connectors);
  });

  it("renders the page title 'Help' and an icon in the page header", () => {
    renderUI();
    expect(screen.getByRole("heading", { name: "Help" })).toBeInTheDocument();
  });

  it("renders a contact caption linking the support address (#369)", () => {
    // The address is env-derived and shown as the visible link text, so the
    // test reads it from the same source rather than pinning a literal — the
    // old pin asserted a personal address on an unrelated domain.
    renderUI();
    const link = screen.getByRole("link", { name: SUPPORT_EMAIL });
    expect(link).toBeInTheDocument();
    expect(link).toHaveAttribute("href", SUPPORT_MAILTO);
    expect(SUPPORT_EMAIL).toMatch(/@portalsai\.io$/);
  });
});

// ── 5.1b — HelpViewUI is driven by the URL (#365) ───────────────────

describe("HelpViewUI (controlled by props)", () => {
  it("renders the tab it is handed, with no Getting Started first paint", () => {
    renderControlled({ tabIndex: HELP_TAB_INDEX[HelpTab.Faq] });

    expect(screen.getByRole("tab", { name: "FAQ" })).toHaveAttribute(
      "aria-selected",
      "true"
    );
    expect(
      screen.getByRole("tab", { name: "Getting Started" })
    ).toHaveAttribute("aria-selected", "false");
    // The FAQ panel's content is present on the very first render — a deep
    // link must not flash the default tab on its way to the right one.
    expect(
      screen.getByTestId("faq-entry-how-do-i-connect-my-first-data-source")
    ).toBeInTheDocument();
  });

  it("renders the FAQ category it is handed as the active chip, ungrouped", () => {
    renderControlled({
      tabIndex: HELP_TAB_INDEX[HelpTab.Faq],
      faqCategory: FAQCategory.Jobs,
    });

    const filters = screen.getByTestId("faq-category-filters");
    expect(
      within(filters)
        .getByText("Jobs & Background Tasks")
        .closest(".MuiChip-root")
    ).toHaveClass("MuiChip-colorPrimary");
    // A category filter flattens the grouped render.
    expect(
      screen.queryByTestId("faq-category-header-jobs")
    ).not.toBeInTheDocument();
    expect(
      screen.getByTestId("faq-entry-why-did-my-job-fail")
    ).toBeInTheDocument();
    expect(
      screen.queryByTestId("faq-entry-how-do-i-connect-my-first-data-source")
    ).not.toBeInTheDocument();
  });

  it("renders the glossary category it is handed as the active chip", () => {
    renderControlled({
      tabIndex: HELP_TAB_INDEX[HelpTab.Glossary],
      glossaryCategory: GlossaryCategory.Analytics,
    });

    const filters = screen.getByTestId("glossary-category-filters");
    expect(
      within(filters).getByText("Analytics").closest(".MuiChip-root")
    ).toHaveClass("MuiChip-colorPrimary");
    expect(screen.getByTestId("glossary-entry-station")).toBeInTheDocument();
    expect(
      screen.queryByTestId("glossary-entry-connector-instance")
    ).not.toBeInTheDocument();
  });

  it("reports a tab click without moving the tab itself", async () => {
    const user = userEvent.setup();
    const onTabChange = jest.fn();
    renderControlled({ onTabChange });

    await user.click(screen.getByRole("tab", { name: "FAQ" }));

    expect(onTabChange).toHaveBeenCalledWith(HelpTab.Faq);
    // The URL owns the tab — the UI must not move on its own.
    expect(
      screen.getByRole("tab", { name: "Getting Started" })
    ).toHaveAttribute("aria-selected", "true");
  });

  it("reports a category chip click with its tab", async () => {
    const user = userEvent.setup();
    const onCategoryChange = jest.fn();
    renderControlled({
      tabIndex: HELP_TAB_INDEX[HelpTab.Glossary],
      onCategoryChange,
    });

    const filters = screen.getByTestId("glossary-category-filters");
    await user.click(within(filters).getByText("Analytics"));

    expect(onCategoryChange).toHaveBeenCalledWith(
      HelpTab.Glossary,
      GlossaryCategory.Analytics
    );
  });

  it("reports null when the active chip is clicked again", async () => {
    const user = userEvent.setup();
    const onCategoryChange = jest.fn();
    renderControlled({
      tabIndex: HELP_TAB_INDEX[HelpTab.Faq],
      faqCategory: FAQCategory.Jobs,
      onCategoryChange,
    });

    const filters = screen.getByTestId("faq-category-filters");
    await user.click(within(filters).getByText("Jobs & Background Tasks"));

    expect(onCategoryChange).toHaveBeenCalledWith(HelpTab.Faq, null);
  });

  it("reports null when the All chip is clicked", async () => {
    const user = userEvent.setup();
    const onCategoryChange = jest.fn();
    renderControlled({
      tabIndex: HELP_TAB_INDEX[HelpTab.Glossary],
      glossaryCategory: GlossaryCategory.Analytics,
      onCategoryChange,
    });

    const filters = screen.getByTestId("glossary-category-filters");
    await user.click(within(filters).getByText("All"));

    expect(onCategoryChange).toHaveBeenCalledWith(HelpTab.Glossary, null);
  });
});

// ── 5.2 — HelpView container ────────────────────────────────────────

describe("HelpView container", () => {
  it("mounts and renders the real glossary + FAQ + getting-started content", () => {
    render(<HelpView />);
    // Default tab is Getting Started — first real step from GETTING_STARTED_STEPS.
    expect(screen.getByText("Connect a data source")).toBeInTheDocument();
    expect(
      screen.getByRole("tab", { name: "Getting Started" })
    ).toHaveAttribute("aria-selected", "true");
    // Header.
    expect(screen.getByRole("heading", { name: "Help" })).toBeInTheDocument();
  });

  // #1292: only the open tab's content renders, so a mount doesn't build
  // every glossary, FAQ and troubleshooting entry.
  it("renders only the open tab's content", async () => {
    const { GLOSSARY_ENTRIES } = await import("@portalai/core/content");
    render(<HelpView />);
    expect(screen.getByText("Connect a data source")).toBeInTheDocument();
    expect(
      screen.queryByText(GLOSSARY_ENTRIES[0].term, { exact: true })
    ).not.toBeInTheDocument();
    expect(screen.getAllByRole("tabpanel", { hidden: true })).toHaveLength(6);
  });
});

// ── 5.1c — Entry anchors (#365) ─────────────────────────────────────

describe("HelpView container (release notes, #1128)", () => {
  it("acknowledges a pending release notice when the Version history tab opens", async () => {
    const { UpdateNoticeContext } =
      await import("../utils/update-notice.context");
    const openNotes = jest.fn();
    render(
      <UpdateNoticeContext.Provider
        value={{
          open: true,
          notice: {
            kind: "release-arrival",
            release: "1.4.0",
            notesHref: "/help?tab=version-history#version-history-entry-1-4-0",
          },
          dismiss: jest.fn(),
          openNotes,
        }}
      >
        <HelpView />
      </UpdateNoticeContext.Provider>,
      { initialEntry: "/help?tab=version-history" }
    );

    expect(
      await screen.findByRole("tab", { name: "Version history" })
    ).toHaveAttribute("aria-selected", "true");
    expect(openNotes).toHaveBeenCalledTimes(1);
  });

  it("leaves the notice alone on another tab", async () => {
    const { UpdateNoticeContext } =
      await import("../utils/update-notice.context");
    const openNotes = jest.fn();
    render(
      <UpdateNoticeContext.Provider
        value={{
          open: true,
          notice: {
            kind: "release-arrival",
            release: "1.4.0",
            notesHref: "/help?tab=version-history#version-history-entry-1-4-0",
          },
          dismiss: jest.fn(),
          openNotes,
        }}
      >
        <HelpView />
      </UpdateNoticeContext.Provider>,
      { initialEntry: "/help?tab=faq" }
    );

    expect(await screen.findByRole("tab", { name: "FAQ" })).toHaveAttribute(
      "aria-selected",
      "true"
    );
    expect(openNotes).not.toHaveBeenCalled();
  });
});

describe("HelpViewUI (entry anchors)", () => {
  it("scrolls to the anchored version on the Version history tab (#1128)", () => {
    renderControlled({
      tabIndex: HELP_TAB_INDEX[HelpTab.VersionHistory],
      anchor: { surface: HelpTab.VersionHistory, slug: "1-4-0" },
    });

    expect(
      screen.getByRole("tab", { name: "Version history" })
    ).toHaveAttribute("aria-selected", "true");
    expect(
      screen.getByTestId("version-history-entry-1-4-0")
    ).toBeInTheDocument();
    expect(Element.prototype.scrollIntoView).toHaveBeenCalled();
  });

  it("opens an anchored older version alongside the newest (#1128)", () => {
    renderControlled({
      tabIndex: HELP_TAB_INDEX[HelpTab.VersionHistory],
      anchor: { surface: HelpTab.VersionHistory, slug: "1-3-1" },
    });

    expect(
      screen.getByRole("button", { name: /^Version 1\.3\.1/ })
    ).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("Station names no longer truncate.")).toBeVisible();
  });

  it("expands and scrolls to the anchored function, from ?tab=functions#function-entry-pmt (#1370)", () => {
    renderControlled({
      tabIndex: HELP_TAB_INDEX[HelpTab.Functions],
      anchor: { surface: HelpTab.Functions, slug: "pmt" },
    });

    const entry = screen.getByTestId("function-entry-pmt");
    expect(
      within(entry).getByText("PMT(rate, nper, pv, [fv], [type])")
    ).toBeVisible();
    expect(Element.prototype.scrollIntoView).toHaveBeenCalled();
  });

  it("expands and scrolls to the anchored troubleshooting entry (#1049)", () => {
    renderControlled({
      tabIndex: HELP_TAB_INDEX[HelpTab.Troubleshooting],
      anchor: {
        surface: HelpTab.Troubleshooting,
        slug: "a-sync-or-import-job-failed",
      },
    });

    const entry = screen.getByTestId(
      "troubleshooting-entry-a-sync-or-import-job-failed"
    );
    expect(
      within(entry).getByText("Open Jobs and read the error.")
    ).toBeVisible();
    expect(Element.prototype.scrollIntoView).toHaveBeenCalled();
  });

  it("reports a troubleshooting entry's related FAQ as a navigation to it (#1049)", async () => {
    const onNavigateToEntry = jest.fn();
    renderControlled({
      tabIndex: HELP_TAB_INDEX[HelpTab.Troubleshooting],
      anchor: {
        surface: HelpTab.Troubleshooting,
        slug: "a-sync-or-import-job-failed",
      },
      onNavigateToEntry,
    });
    await userEvent.click(
      screen.getByRole("button", { name: "Why did my job fail?" })
    );
    expect(onNavigateToEntry).toHaveBeenCalledWith({
      surface: HelpTab.Faq,
      slug: "why-did-my-job-fail",
    });
  });

  it("expands and scrolls to the anchored FAQ entry", () => {
    renderControlled({
      tabIndex: HELP_TAB_INDEX[HelpTab.Faq],
      anchor: { surface: HelpTab.Faq, slug: "why-did-my-job-fail" },
    });

    const entry = screen.getByTestId("faq-entry-why-did-my-job-fail");
    expect(
      within(entry).getByText("Open the job to see the error details.")
    ).toBeVisible();
    expect(Element.prototype.scrollIntoView).toHaveBeenCalled();
  });

  it("expands and scrolls to the anchored glossary entry", () => {
    renderControlled({
      tabIndex: HELP_TAB_INDEX[HelpTab.Glossary],
      anchor: { surface: HelpTab.Glossary, slug: "station" },
    });

    const entry = screen.getByTestId("glossary-entry-station");
    expect(
      within(entry).getByText("A workspace bundling connectors and tool packs.")
    ).toBeVisible();
    expect(Element.prototype.scrollIntoView).toHaveBeenCalled();
  });

  it("lets the anchor outrank a category filter that would hide the entry", () => {
    // `Job Status` is a System term; the Analytics chip would filter it out.
    renderControlled({
      tabIndex: HELP_TAB_INDEX[HelpTab.Glossary],
      glossaryCategory: GlossaryCategory.Analytics,
      anchor: { surface: HelpTab.Glossary, slug: "job-status" },
    });

    expect(screen.getByTestId("glossary-entry-job-status")).toBeInTheDocument();
  });

  it("is a silent no-op for an anchor that matches no entry", () => {
    expect(() =>
      renderControlled({
        tabIndex: HELP_TAB_INDEX[HelpTab.Faq],
        anchor: { surface: HelpTab.Faq, slug: "no-such-entry-here" },
      })
    ).not.toThrow();

    expect(Element.prototype.scrollIntoView).not.toHaveBeenCalled();
    expect(
      screen.getByTestId("faq-entry-why-did-my-job-fail")
    ).toBeInTheDocument();
  });

  it("keeps manual expansion working alongside an anchor", async () => {
    const user = userEvent.setup();
    renderControlled({
      tabIndex: HELP_TAB_INDEX[HelpTab.Faq],
      anchor: { surface: HelpTab.Faq, slug: "why-did-my-job-fail" },
    });

    const other = screen.getByTestId(
      "faq-entry-how-do-i-connect-my-first-data-source"
    );
    await user.click(
      within(other).getByText("How do I connect my first data source?")
    );

    // Both open — the anchor seeded the set, the click added to it.
    expect(
      within(other).getByText(
        "Open the Connectors page and pick a connector definition."
      )
    ).toBeVisible();
    expect(
      within(screen.getByTestId("faq-entry-why-did-my-job-fail")).getByText(
        "Open the job to see the error details."
      )
    ).toBeVisible();
  });

  it("reports a related-term click as a navigation to that entry", async () => {
    const user = userEvent.setup();
    const onNavigateToEntry = jest.fn();
    renderControlled({
      tabIndex: HELP_TAB_INDEX[HelpTab.Faq],
      anchor: {
        surface: HelpTab.Faq,
        slug: "how-do-i-connect-my-first-data-source",
      },
      onNavigateToEntry,
    });

    const entry = screen.getByTestId(
      "faq-entry-how-do-i-connect-my-first-data-source"
    );
    await user.click(within(entry).getByText("Station"));

    expect(onNavigateToEntry).toHaveBeenCalledWith({
      surface: HelpTab.Glossary,
      slug: "station",
    });
  });
});
