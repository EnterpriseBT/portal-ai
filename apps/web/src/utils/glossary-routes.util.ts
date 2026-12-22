import type { GlossaryEntry } from "@portalai/core/content";

import {
  AI_MODELS_SETTINGS_HREF,
  ApplicationRoute,
  SETTINGS_CALENDAR_HREF,
  SETTINGS_UNITS_HREF,
} from "./routes.util";

/** A page a glossary term is found on: where it goes and what it's called. */
export interface GlossaryPage {
  href: string;
  /** The page's name as the app shows it: the sidebar's label, or the
   *  page and section for a link into one (#1393). */
  label: string;
}

/**
 * Every page a glossary term links to (#1393). A label for a sidebar page is
 * the sidebar's own label (`NAV_ITEMS`, held equal by a test), so a renamed
 * page renames its glossary link.
 */
export const GLOSSARY_PAGES = {
  Connectors: { href: ApplicationRoute.Connectors, label: "Connectors" },
  Entities: { href: ApplicationRoute.Entities, label: "Entities" },
  ColumnDefinitions: {
    href: ApplicationRoute.ColumnDefinitions,
    label: "Column Definitions",
  },
  EntityGroups: { href: ApplicationRoute.EntityGroups, label: "Entity Groups" },
  Tags: { href: ApplicationRoute.Tags, label: "Tags" },
  Stations: { href: ApplicationRoute.Stations, label: "Stations" },
  Views: { href: ApplicationRoute.CuratedViews, label: "Views" },
  Toolpacks: { href: ApplicationRoute.Toolpacks, label: "Toolpacks" },
  PinnedResults: {
    href: ApplicationRoute.PortalResults,
    label: "Pinned Results",
  },
  Jobs: { href: ApplicationRoute.Jobs, label: "Jobs" },
  Settings: { href: ApplicationRoute.Settings, label: "Settings" },
  // #1180: the section itself, not just the page.
  AiModels: { href: AI_MODELS_SETTINGS_HREF, label: "Settings → AI models" },
  // #1350: the Calendar tab.
  Calendar: { href: SETTINGS_CALENDAR_HREF, label: "Settings → Calendar" },
  // #1349: the Units tab.
  Units: { href: SETTINGS_UNITS_HREF, label: "Settings → Units" },
} as const satisfies Record<string, GlossaryPage>;

/**
 * Glossary term → in-app page (#311).
 *
 * The glossary itself moved to `@portalai/core/content` so the public
 * marketing site can render the same vocabulary. Routes could not go with
 * it: they point into the authenticated app, which an anonymous visitor
 * cannot follow, and importing `ApplicationRoute` there would couple the
 * shared package to this app's router.
 *
 * So the table lives here and is re-attached at read time. A term absent
 * from this map simply renders without a link — adding a glossary entry
 * never requires touching this file.
 */
export const GLOSSARY_PAGE_ROUTES: Partial<Record<string, GlossaryPage>> = {
  // Data Sources
  "Connector Definition": GLOSSARY_PAGES.Connectors,
  "Connector Instance": GLOSSARY_PAGES.Connectors,
  "Connector Entity": GLOSSARY_PAGES.Entities,
  "Entity Record": GLOSSARY_PAGES.Entities,
  Sync: GLOSSARY_PAGES.Connectors,
  // Data Modeling
  "Column Definition": GLOSSARY_PAGES.ColumnDefinitions,
  "Field Mapping": GLOSSARY_PAGES.Entities,
  "Data Types": GLOSSARY_PAGES.ColumnDefinitions,
  Geometry: GLOSSARY_PAGES.ColumnDefinitions,
  "Validation Pattern": GLOSSARY_PAGES.ColumnDefinitions,
  "Canonical Format": GLOSSARY_PAGES.ColumnDefinitions,
  "Primary Key": GLOSSARY_PAGES.Entities,
  "Normalized Data": GLOSSARY_PAGES.Entities,
  // Organization
  "Entity Group": GLOSSARY_PAGES.EntityGroups,
  "Entity Group Member": GLOSSARY_PAGES.EntityGroups,
  "Link Field": GLOSSARY_PAGES.EntityGroups,
  Tag: GLOSSARY_PAGES.Tags,
  "Overlap Preview": GLOSSARY_PAGES.EntityGroups,
  // Analytics
  Station: GLOSSARY_PAGES.Stations,
  "Curated View": GLOSSARY_PAGES.Views,
  "Advanced Filter": GLOSSARY_PAGES.Views,
  "Map Visualization": GLOSSARY_PAGES.Stations,
  "Tool Pack": GLOSSARY_PAGES.Toolpacks,
  "Plan Entitlement": GLOSSARY_PAGES.Toolpacks,
  "Custom Toolpack": GLOSSARY_PAGES.Toolpacks,
  "Signing Secret": GLOSSARY_PAGES.Toolpacks,
  "Pinned Result": GLOSSARY_PAGES.PinnedResults,
  "Data Access": GLOSSARY_PAGES.PinnedResults,
  "Each Viewer": GLOSSARY_PAGES.PinnedResults,
  // System
  Job: GLOSSARY_PAGES.Jobs,
  "Job Status": GLOSSARY_PAGES.Jobs,
  "Data Lock": GLOSSARY_PAGES.Jobs,
  Organization: GLOSSARY_PAGES.Settings,
  // #1407: changed in Settings → Organization.
  "Time Zone": GLOSSARY_PAGES.Settings,
  "Subscription Plan": GLOSSARY_PAGES.Settings,
  "AI Model": GLOSSARY_PAGES.AiModels,
  "Provider Account": GLOSSARY_PAGES.AiModels,
  "Billing Portal": GLOSSARY_PAGES.Settings,
  // Access (#615): roles, policies, groups, invitations and the audit log
  // all live under Settings (Access, Members and Activity tabs).
  Policy: GLOSSARY_PAGES.Settings,
  Role: GLOSSARY_PAGES.Settings,
  Group: GLOSSARY_PAGES.Settings,
  "Permission Boundary": GLOSSARY_PAGES.Settings,
  Invitation: GLOSSARY_PAGES.Settings,
  "Activity Log": GLOSSARY_PAGES.Settings,
  // Organization (#1350)
  "Fiscal Year": GLOSSARY_PAGES.Calendar,
  "Period Set": GLOSSARY_PAGES.Calendar,
  Unit: GLOSSARY_PAGES.Units,
  "Decimal Places": GLOSSARY_PAGES.ColumnDefinitions,
};

/** A glossary entry with its page attached: the route and the page's name. */
export type RoutedGlossaryEntry = GlossaryEntry & { pageLabel?: string };

/**
 * Re-attach in-app pages to the shared glossary: each mapped term gets its
 * page's route (`pageRoute`) and name (`pageLabel`, #1393). Returns a new
 * array of new objects — the imported `GLOSSARY_ENTRIES` are shared module
 * state and must never be mutated. Entries with no mapped page pass through
 * unchanged.
 */
export function withPageRoutes(
  entries: GlossaryEntry[]
): RoutedGlossaryEntry[] {
  return entries.map((entry) => {
    const page = GLOSSARY_PAGE_ROUTES[entry.term];
    return page
      ? { ...entry, pageRoute: page.href, pageLabel: page.label }
      : entry;
  });
}
