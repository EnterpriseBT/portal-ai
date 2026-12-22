import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import { useNavigate, useRouterState } from "@tanstack/react-router";
import {
  Box,
  Icon,
  IconName,
  PageHeader,
  PageSection,
  Stack,
  Tab,
  TabPanel,
  Tabs,
  Typography,
  useTabs,
} from "@portalai/core/ui";
import Chip from "@mui/material/Chip";
import Link from "@mui/material/Link";

import { GettingStarted } from "../components/GettingStarted.component";
import { GlossaryList } from "../components/GlossaryList.component";
import { FAQList } from "../components/FAQList.component";
import { TroubleshootingListUI } from "../components/TroubleshootingList.component";
import { VersionHistoryUI } from "../components/VersionHistory.component";
import { FunctionReferenceUI } from "../components/FunctionReference.component";
import { HelpSearchBar } from "../components/HelpSearchBar.component";
import {
  GETTING_STARTED_STEPS,
  type GettingStartedStep,
} from "../utils/getting-started.util";
import { SUPPORT_EMAIL, SUPPORT_MAILTO } from "../utils/contact.util";
import {
  GLOSSARY_CATEGORY_LABELS,
  GLOSSARY_ENTRIES,
  GlossaryCategory,
  contentEntrySlug,
  filterGlossary,
  FAQ_CATEGORY_LABELS,
  FAQ_ENTRIES,
  FAQCategory,
  filterFAQ,
  type FAQEntry,
  TROUBLESHOOTING_ENTRIES,
  type TroubleshootingEntry,
  filterTroubleshooting,
  RELEASE_NOTES,
  releaseVersionSlug,
  type ReleaseNoteRecord,
} from "@portalai/core/content";
import {
  FUNCTION_LIBRARY,
  isLibraryFunction,
  type LibraryFunction,
} from "@portalai/core/registries";
import {
  withPageRoutes,
  type RoutedGlossaryEntry,
} from "../utils/glossary-routes.util";
import { useUpdateNotice } from "../utils/update-notice.context";
import { orderBySearch } from "../utils/help-search-order.util";
import {
  HelpTab,
  helpAnchorHash,
  helpTabIndexFromSearch,
  normalizeHelpSearch,
  parseHelpAnchor,
  type HelpAnchor,
  type HelpAnchorSurface,
  type HelpCategory,
} from "../utils/routes.util";

// ── Constants ───────────────────────────────────────────────────────

const TAB_GETTING_STARTED = 0;
const TAB_GLOSSARY = 1;
const TAB_FAQ = 2;
const TAB_TROUBLESHOOTING = 3;
const TAB_FUNCTIONS = 4;
const TAB_VERSION_HISTORY = 5;

/** The shared glossary (`@portalai/core/content`) carries no in-app routes —
 *  they'd be meaningless on the public marketing site. Graft them back on
 *  once at module scope; the dataset is static. */
const GLOSSARY_ENTRIES_WITH_ROUTES = withPageRoutes(GLOSSARY_ENTRIES);

/** #1370: the functions Help lists; compact `sql`/`spatial` entries are
 *  lookup-only. */
const LIBRARY_FUNCTIONS: readonly LibraryFunction[] =
  FUNCTION_LIBRARY.filter(isLibraryFunction);

/** A function's substring match: its name, description or a phrasing. */
const functionMatches = (e: LibraryFunction, query: string): boolean => {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  return [e.name, e.description, ...e.aliases].some((text) =>
    text.toLowerCase().includes(q)
  );
};

// ── UI props ────────────────────────────────────────────────────────

export interface HelpViewUIProps {
  steps: GettingStartedStep[];
  glossaryEntries: RoutedGlossaryEntry[];
  faqEntries: FAQEntry[];
  /** #1049: Help's Troubleshooting tab. */
  troubleshootingEntries: TroubleshootingEntry[];
  /** #1370: Help's Functions tab. */
  functionEntries: readonly LibraryFunction[];
  /** #1128: Help's Version history tab, newest first. */
  releaseNotes: readonly ReleaseNoteRecord[];
  onNavigate: (route: string) => void;
  /** Resolved tab index (0–5). The URL is the source of truth (#365). */
  tabIndex: number;
  /** Active chip on each tab; `null` is the "All" chip. */
  glossaryCategory: GlossaryCategory | null;
  faqCategory: FAQCategory | null;
  /** Resolved `#<surface>-entry-<slug>` target, if the address named one. */
  anchor: HelpAnchor | null;
  onTabChange: (tab: HelpTab) => void;
  onCategoryChange: (tab: HelpTab, category: HelpCategory | null) => void;
  onNavigateToEntry: (anchor: HelpAnchor) => void;
}

/** Tab index → the slug that addresses it. Inverse of `HELP_TAB_INDEX`. */
const TAB_SLUG_BY_INDEX: Record<number, HelpTab> = {
  [TAB_GETTING_STARTED]: HelpTab.GettingStarted,
  [TAB_GLOSSARY]: HelpTab.Glossary,
  [TAB_FAQ]: HelpTab.Faq,
  [TAB_TROUBLESHOOTING]: HelpTab.Troubleshooting,
  [TAB_FUNCTIONS]: HelpTab.Functions,
  [TAB_VERSION_HISTORY]: HelpTab.VersionHistory,
};

export const HelpViewUI: React.FC<HelpViewUIProps> = ({
  steps,
  glossaryEntries,
  faqEntries,
  troubleshootingEntries,
  functionEntries,
  releaseNotes,
  onNavigate,
  tabIndex,
  glossaryCategory,
  faqCategory,
  anchor,
  onTabChange,
  onCategoryChange,
  onNavigateToEntry,
}) => {
  const handleTabIndexChange = useCallback(
    (index: number) => {
      const tab = TAB_SLUG_BY_INDEX[index];
      if (tab) onTabChange(tab);
    },
    [onTabChange]
  );

  const { tabsProps, getTabProps, getTabPanelProps, value } = useTabs(
    TAB_GETTING_STARTED,
    { value: tabIndex, onChange: handleTabIndexChange }
  );

  const [searchQuery, setSearchQuery] = useState("");

  /**
   * Open accordions, seeded from the anchor and then owned by the user. The
   * newest release starts open on Version history (#1128).
   */
  const [expandedSlugs, setExpandedSlugs] = useState<Set<string>>(() => {
    const open = new Set<string>();
    if (anchor) open.add(anchor.slug);
    if (releaseNotes[0]) open.add(releaseVersionSlug(releaseNotes[0].version));
    return open;
  });

  // Re-seed only when the anchor itself changes. Seeding on every render would
  // stomp whatever the reader has opened by hand since arriving.
  const lastAnchorKey = useRef<string | null>(
    anchor ? `${anchor.surface}:${anchor.slug}` : null
  );
  const anchorKey = anchor ? `${anchor.surface}:${anchor.slug}` : null;
  if (anchorKey !== lastAnchorKey.current) {
    lastAnchorKey.current = anchorKey;
    if (anchor) {
      setExpandedSlugs((prev) => new Set(prev).add(anchor.slug));
    }
  }

  /** Entry refs across both surfaces, keyed `<surface>-entry-<slug>`. */
  const entryRefs = useRef<Map<string, HTMLElement>>(new Map());

  const handleToggleEntry = useCallback((slug: string) => {
    setExpandedSlugs((prev) => {
      const next = new Set(prev);
      if (next.has(slug)) next.delete(slug);
      else next.add(slug);
      return next;
    });
  }, []);

  const registerEntryRef = useCallback(
    (surface: HelpAnchorSurface) => (slug: string, el: HTMLElement | null) => {
      const key = helpAnchorHash({ surface, slug });
      if (el) entryRefs.current.set(key, el);
      else entryRefs.current.delete(key);
    },
    []
  );

  const registerGlossaryEntryRef = useMemo(
    () => registerEntryRef(HelpTab.Glossary),
    [registerEntryRef]
  );
  const registerFaqEntryRef = useMemo(
    () => registerEntryRef(HelpTab.Faq),
    [registerEntryRef]
  );
  const registerTroubleshootingEntryRef = useMemo(
    () => registerEntryRef(HelpTab.Troubleshooting),
    [registerEntryRef]
  );
  const registerFunctionEntryRef = useMemo(
    () => registerEntryRef(HelpTab.Functions),
    [registerEntryRef]
  );
  const registerVersionHistoryEntryRef = useMemo(
    () => registerEntryRef(HelpTab.VersionHistory),
    [registerEntryRef]
  );

  // An anchor outranks the category chip: a link that names an entry must not
  // land on a filter that hides it. Same rule the cross-tab jump has always
  // applied by clearing filters before scrolling.
  const effectiveGlossaryCategory =
    anchor?.surface === HelpTab.Glossary ? null : glossaryCategory;
  const effectiveFaqCategory =
    anchor?.surface === HelpTab.Faq ? null : faqCategory;

  // #1049: search ranks with help search, the function the assistant's help
  // tool uses, so a query finds the same entries in the same order on the
  // page and in a portal. A word still being typed ("stat") is no whole token
  // and ranks nothing, so substring matching takes over until it is. No query
  // keeps the entries' own order.
  const filteredGlossary = useMemo(() => {
    const category = effectiveGlossaryCategory ?? undefined;
    return orderBySearch(
      glossaryEntries,
      (e) => contentEntrySlug(e.term),
      "glossary",
      searchQuery,
      category,
      filterGlossary(glossaryEntries, { query: searchQuery, category })
    );
  }, [glossaryEntries, searchQuery, effectiveGlossaryCategory]);

  const filteredFAQ = useMemo(() => {
    const category = effectiveFaqCategory ?? undefined;
    return orderBySearch(
      faqEntries,
      (e) => contentEntrySlug(e.question),
      "faq",
      searchQuery,
      category,
      filterFAQ(faqEntries, { query: searchQuery, category })
    );
  }, [faqEntries, searchQuery, effectiveFaqCategory]);

  const filteredTroubleshooting = useMemo(
    () =>
      orderBySearch(
        troubleshootingEntries,
        (e) => contentEntrySlug(e.symptom),
        "troubleshooting",
        searchQuery,
        undefined,
        filterTroubleshooting(troubleshootingEntries, { query: searchQuery })
      ),
    [troubleshootingEntries, searchQuery]
  );

  // #1370: functions rank by the same search, by name, purpose or phrasing.
  const filteredFunctions = useMemo(
    () =>
      orderBySearch(
        functionEntries,
        (e) => contentEntrySlug(e.name),
        "function",
        searchQuery,
        undefined,
        functionEntries.filter((e) => functionMatches(e, searchQuery))
      ),
    [functionEntries, searchQuery]
  );

  // Scroll to the anchored entry once the tab and list have rendered. An
  // anchor naming an entry that no longer exists finds no ref and is a no-op —
  // content churn must not throw at a reader.
  useEffect(() => {
    if (!anchor) return;
    const frame = requestAnimationFrame(() => {
      entryRefs.current
        .get(helpAnchorHash(anchor))
        ?.scrollIntoView({ behavior: "smooth", block: "start" });
    });
    return () => cancelAnimationFrame(frame);
  }, [anchor]);

  const handleSelectGlossaryTerm = useCallback(
    (term: string) => {
      // A related-term click and a pasted deep link are the same journey, so
      // they travel the same path: navigate to the entry's address.
      setSearchQuery("");
      onNavigateToEntry({
        surface: HelpTab.Glossary,
        slug: contentEntrySlug(term),
      });
    },
    [onNavigateToEntry]
  );

  /** A troubleshooting entry's related FAQ or glossary entry, by address. */
  const handleSelectRelated = useCallback(
    (surface: "faq" | "glossary", title: string) => {
      setSearchQuery("");
      onNavigateToEntry({
        surface: surface === "faq" ? HelpTab.Faq : HelpTab.Glossary,
        slug: contentEntrySlug(title),
      });
    },
    [onNavigateToEntry]
  );

  // Search covers the glossary, FAQ, troubleshooting and function entries. Getting
  // Started and Version history (#1128) are read in order, not searched.
  const showSearch =
    value !== TAB_GETTING_STARTED && value !== TAB_VERSION_HISTORY;

  return (
    <Box>
      <Stack spacing={3}>
        <PageHeader title="Help" icon={<Icon name={IconName.HelpOutline} />}>
          <Typography variant="caption" color="text.secondary">
            For any issues or questions, email{" "}
            <Link href={SUPPORT_MAILTO}>{SUPPORT_EMAIL}</Link>.
          </Typography>
        </PageHeader>

        <Tabs {...tabsProps} variant="scrollable">
          <Tab label="Getting Started" {...getTabProps(TAB_GETTING_STARTED)} />
          <Tab label="Glossary" {...getTabProps(TAB_GLOSSARY)} />
          <Tab label="FAQ" {...getTabProps(TAB_FAQ)} />
          <Tab label="Troubleshooting" {...getTabProps(TAB_TROUBLESHOOTING)} />
          <Tab label="Functions" {...getTabProps(TAB_FUNCTIONS)} />
          <Tab label="Version history" {...getTabProps(TAB_VERSION_HISTORY)} />
        </Tabs>

        {showSearch && (
          <HelpSearchBar value={searchQuery} onChange={setSearchQuery} />
        )}

        <TabPanel
          {...getTabPanelProps(TAB_GETTING_STARTED)}
          keepMounted={false}
        >
          <PageSection title="Getting Started" variant="divider">
            <GettingStarted steps={steps} onNavigate={onNavigate} />
          </PageSection>
        </TabPanel>

        <TabPanel {...getTabPanelProps(TAB_GLOSSARY)} keepMounted={false}>
          <PageSection title="Glossary" variant="divider">
            <Stack spacing={2}>
              <Stack
                direction="row"
                spacing={1}
                rowGap={1}
                flexWrap="wrap"
                data-testid="glossary-category-filters"
              >
                <Chip
                  label="All"
                  color={
                    effectiveGlossaryCategory === null ? "primary" : "default"
                  }
                  onClick={() => onCategoryChange(HelpTab.Glossary, null)}
                />
                {Object.values(GlossaryCategory).map((cat) => (
                  <Chip
                    key={cat}
                    label={GLOSSARY_CATEGORY_LABELS[cat]}
                    color={
                      effectiveGlossaryCategory === cat ? "primary" : "default"
                    }
                    onClick={() =>
                      onCategoryChange(
                        HelpTab.Glossary,
                        glossaryCategory === cat ? null : cat
                      )
                    }
                  />
                ))}
              </Stack>

              <GlossaryList
                entries={filteredGlossary}
                expandedSlugs={expandedSlugs}
                onToggleEntry={handleToggleEntry}
                onSelectTerm={handleSelectGlossaryTerm}
                registerEntryRef={registerGlossaryEntryRef}
              />
            </Stack>
          </PageSection>
        </TabPanel>

        <TabPanel {...getTabPanelProps(TAB_FAQ)} keepMounted={false}>
          <PageSection title="Frequently Asked Questions" variant="divider">
            <Stack spacing={2}>
              <Stack
                direction="row"
                spacing={1}
                rowGap={1}
                flexWrap="wrap"
                data-testid="faq-category-filters"
              >
                <Chip
                  label="All"
                  color={effectiveFaqCategory === null ? "primary" : "default"}
                  onClick={() => onCategoryChange(HelpTab.Faq, null)}
                />
                {Object.values(FAQCategory).map((cat) => (
                  <Chip
                    key={cat}
                    label={FAQ_CATEGORY_LABELS[cat]}
                    color={effectiveFaqCategory === cat ? "primary" : "default"}
                    onClick={() =>
                      onCategoryChange(
                        HelpTab.Faq,
                        faqCategory === cat ? null : cat
                      )
                    }
                  />
                ))}
              </Stack>

              {filteredFAQ.length === 0 ? (
                <Box
                  data-testid="faq-empty-passthrough"
                  sx={{ py: 4, textAlign: "center" }}
                >
                  <Typography variant="body2" color="text.secondary">
                    No FAQ entries match your search.
                  </Typography>
                </Box>
              ) : (
                <FAQList
                  entries={filteredFAQ}
                  groupByCategory={!effectiveFaqCategory}
                  expandedSlugs={expandedSlugs}
                  onToggleEntry={handleToggleEntry}
                  onSelectTerm={handleSelectGlossaryTerm}
                  registerEntryRef={registerFaqEntryRef}
                />
              )}
            </Stack>
          </PageSection>
        </TabPanel>

        <TabPanel
          {...getTabPanelProps(TAB_TROUBLESHOOTING)}
          keepMounted={false}
        >
          <PageSection title="Troubleshooting" variant="divider">
            {filteredTroubleshooting.length === 0 ? (
              <Box
                data-testid="troubleshooting-empty"
                sx={{ py: 4, textAlign: "center" }}
              >
                <Typography variant="body2" color="text.secondary">
                  No troubleshooting entries match your search.
                </Typography>
              </Box>
            ) : (
              <TroubleshootingListUI
                entries={filteredTroubleshooting}
                expandedSlugs={expandedSlugs}
                onToggleEntry={handleToggleEntry}
                onSelectRelated={handleSelectRelated}
                registerEntryRef={registerTroubleshootingEntryRef}
              />
            )}
          </PageSection>
        </TabPanel>

        <TabPanel {...getTabPanelProps(TAB_FUNCTIONS)} keepMounted={false}>
          <PageSection title="Functions" variant="divider">
            <Stack spacing={2}>
              <Typography variant="body2" color="text.secondary">
                The spreadsheet-style functions the assistant can use when it
                queries your data. Ask for one by what it does, such as a loan
                payment or a fiscal quarter, or by its name.
              </Typography>
              {filteredFunctions.length === 0 ? (
                <Box
                  data-testid="functions-empty"
                  sx={{ py: 4, textAlign: "center" }}
                >
                  <Typography variant="body2" color="text.secondary">
                    No functions match your search.
                  </Typography>
                </Box>
              ) : (
                <FunctionReferenceUI
                  entries={filteredFunctions}
                  groupByFamily={searchQuery.trim() === ""}
                  expandedSlugs={expandedSlugs}
                  onToggleEntry={handleToggleEntry}
                  registerEntryRef={registerFunctionEntryRef}
                />
              )}
            </Stack>
          </PageSection>
        </TabPanel>

        <TabPanel
          {...getTabPanelProps(TAB_VERSION_HISTORY)}
          keepMounted={false}
        >
          <PageSection title="Version history" variant="divider">
            <VersionHistoryUI
              records={releaseNotes}
              expandedSlugs={expandedSlugs}
              onToggleEntry={handleToggleEntry}
              registerEntryRef={registerVersionHistoryEntryRef}
            />
          </PageSection>
        </TabPanel>
      </Stack>
    </Box>
  );
};

// ── Container ───────────────────────────────────────────────────────

export const HelpView: React.FC = () => {
  const navigate = useNavigate();

  // Read the location, then re-normalize (#365). Deliberately not
  // `useSearch({from: "/help"})`: that requires a route match, so the view
  // would crash anywhere it is rendered outside its own route — including the
  // shared test router, which registers no file routes. Reading the raw
  // location and re-applying `normalizeHelpSearch` — the same authority
  // `routes/help.tsx` validates with — keeps both paths in agreement and the
  // component renderable on its own.
  const rawSearch = useRouterState({
    select: (state) => state.location.search as Record<string, unknown>,
  });
  const hash = useRouterState({ select: (state) => state.location.hash });
  const search = useMemo(() => normalizeHelpSearch(rawSearch), [rawSearch]);

  const anchor = useMemo(() => parseHelpAnchor(hash) ?? null, [hash]);

  // The anchor is the most specific address there is, so it selects its own
  // surface — `#faq-entry-x` opens the FAQ tab with or without `?tab=`. That
  // lets a link carry just the fragment (#367 builds these server-side).
  const tabIndex = anchor
    ? helpTabIndexFromSearch({ tab: anchor.surface })
    : helpTabIndexFromSearch(search);
  const glossaryCategory =
    search.tab === HelpTab.Glossary
      ? ((search.category as GlossaryCategory | undefined) ?? null)
      : null;
  const faqCategory =
    search.tab === HelpTab.Faq
      ? ((search.category as FAQCategory | undefined) ?? null)
      : null;

  // #1128: opening Version history reads the release notice, so it stops.
  const { notice, openNotes } = useUpdateNotice();
  const onVersionHistory = tabIndex === TAB_VERSION_HISTORY;
  const arrivalPending = notice?.kind === "release-arrival";
  useEffect(() => {
    if (onVersionHistory && arrivalPending) openNotes();
  }, [onVersionHistory, arrivalPending, openNotes]);

  const handleNavigate = useCallback(
    (route: string) => {
      navigate({ to: route });
    },
    [navigate]
  );

  // `to` is the string literal "/help", not `ApplicationRoute.Help`: an enum
  // member type defeats TanStack's route lookup for search-param inference, so
  // `search` collapses to a params-reducer and every key errors. Same
  // constraint `UpgradeLink.component.tsx` records for "/settings".

  /** A tab change is a destination — it earns a history entry. */
  const handleTabChange = useCallback(
    (tab: HelpTab) => {
      navigate({ to: "/help", search: { tab } });
    },
    [navigate]
  );

  /** Navigating to a single entry is a destination: push, and carry the hash. */
  const handleNavigateToEntry = useCallback(
    (next: HelpAnchor) => {
      navigate({
        to: "/help",
        search: { tab: next.surface },
        hash: helpAnchorHash(next),
      });
    },
    [navigate]
  );

  /** A chip is exploratory — replace, so toggling doesn't spam history. */
  const handleCategoryChange = useCallback(
    (tab: HelpTab, category: HelpCategory | null) => {
      navigate({
        to: "/help",
        search: { tab, category: category ?? undefined },
        replace: true,
      });
    },
    [navigate]
  );

  return (
    <HelpViewUI
      steps={GETTING_STARTED_STEPS}
      glossaryEntries={GLOSSARY_ENTRIES_WITH_ROUTES}
      faqEntries={FAQ_ENTRIES}
      troubleshootingEntries={TROUBLESHOOTING_ENTRIES}
      functionEntries={LIBRARY_FUNCTIONS}
      releaseNotes={RELEASE_NOTES}
      onNavigate={handleNavigate}
      tabIndex={tabIndex}
      glossaryCategory={glossaryCategory}
      faqCategory={faqCategory}
      anchor={anchor}
      onTabChange={handleTabChange}
      onCategoryChange={handleCategoryChange}
      onNavigateToEntry={handleNavigateToEntry}
    />
  );
};
