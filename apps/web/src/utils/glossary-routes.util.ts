import { GlossaryEntry } from "@portalai/core/content";

import { AI_MODELS_SETTINGS_HREF, ApplicationRoute } from "./routes.util";

/**
 * Glossary term → in-app route (#311).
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
export const GLOSSARY_PAGE_ROUTES: Partial<
  Record<string, ApplicationRoute | typeof AI_MODELS_SETTINGS_HREF>
> = {
  // Data Sources
  "Connector Definition": ApplicationRoute.Connectors,
  "Connector Instance": ApplicationRoute.Connectors,
  "Connector Entity": ApplicationRoute.Entities,
  "Entity Record": ApplicationRoute.Entities,
  Sync: ApplicationRoute.Connectors,
  // Data Modeling
  "Column Definition": ApplicationRoute.ColumnDefinitions,
  "Field Mapping": ApplicationRoute.Entities,
  "Data Types": ApplicationRoute.ColumnDefinitions,
  Geometry: ApplicationRoute.ColumnDefinitions,
  "Validation Pattern": ApplicationRoute.ColumnDefinitions,
  "Canonical Format": ApplicationRoute.ColumnDefinitions,
  "Primary Key": ApplicationRoute.Entities,
  "Normalized Data": ApplicationRoute.Entities,
  // Organization
  "Entity Group": ApplicationRoute.EntityGroups,
  "Entity Group Member": ApplicationRoute.EntityGroups,
  "Link Field": ApplicationRoute.EntityGroups,
  Tag: ApplicationRoute.Tags,
  "Overlap Preview": ApplicationRoute.EntityGroups,
  // Analytics
  Station: ApplicationRoute.Stations,
  "Curated View": ApplicationRoute.CuratedViews,
  "Advanced Filter": ApplicationRoute.CuratedViews,
  "Map Visualization": ApplicationRoute.Stations,
  "Tool Pack": ApplicationRoute.Toolpacks,
  "Plan Entitlement": ApplicationRoute.Toolpacks,
  "Custom Toolpack": ApplicationRoute.Toolpacks,
  "Signing Secret": ApplicationRoute.Toolpacks,
  "Pinned Result": ApplicationRoute.PortalResults,
  // System
  Job: ApplicationRoute.Jobs,
  "Job Status": ApplicationRoute.Jobs,
  "Data Lock": ApplicationRoute.Jobs,
  Organization: ApplicationRoute.Settings,
  "Subscription Plan": ApplicationRoute.Settings,
  // #1180: the section itself, not just the page.
  "AI Model": AI_MODELS_SETTINGS_HREF,
  "Provider Account": AI_MODELS_SETTINGS_HREF,
  "Billing Portal": ApplicationRoute.Settings,
  // Access (#615): roles, policies, groups, invitations and the audit log
  // all live under Settings (Access, Members and Activity tabs).
  Policy: ApplicationRoute.Settings,
  Role: ApplicationRoute.Settings,
  Group: ApplicationRoute.Settings,
  "Permission Boundary": ApplicationRoute.Settings,
  Invitation: ApplicationRoute.Settings,
  "Activity Log": ApplicationRoute.Settings,
};

/**
 * Re-attach in-app routes to the shared glossary. Returns a new array of new
 * objects — the imported `GLOSSARY_ENTRIES` are shared module state and must
 * never be mutated. Entries with no mapped route pass through unchanged.
 */
export function withPageRoutes(entries: GlossaryEntry[]): GlossaryEntry[] {
  return entries.map((entry) => {
    const pageRoute = GLOSSARY_PAGE_ROUTES[entry.term];
    return pageRoute ? { ...entry, pageRoute } : entry;
  });
}
