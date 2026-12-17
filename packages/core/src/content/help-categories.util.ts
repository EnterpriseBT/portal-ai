/**
 * The help content's categories and entry slug (#1369), apart from the entry
 * text. The app's always-loaded code (routes, the empty-list links, the
 * portal) needs these, not the glossary or FAQ text; keeping them in a module
 * of their own lets the bundler leave the text to the Help page's chunk. The
 * entries read an enum member for their category, a property read the bundler
 * can't prove free of side effects, so a module holding both would bring the
 * whole entry list along with the enum.
 *
 * Pure data, importing nothing.
 */

// ── Entry slug ──────────────────────────────────────────────────────

/**
 * The URL-safe slug for a glossary term or an FAQ question.
 *
 * This is a **contract**, not a display detail: it appears in the
 * `#glossary-entry-<slug>` / `#faq-entry-<slug>` fragments that make a Help
 * entry addressable (#365), in the `data-testid` of both Help lists, and in
 * the Help links the assistant builds server-side (#367). Two copies of the
 * rule that must agree byte-for-byte across a network boundary would be a bug
 * waiting for the first term with punctuation in it, so it lives here beside
 * the content it slugs.
 *
 * It supersedes the two private slugifiers that lived in `apps/web`'s
 * `GlossaryList` and `FAQList` — the stricter FAQ rule, which every current
 * glossary term already satisfies (pinned in the tests).
 */
export const contentEntrySlug = (text: string): string =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");

// ── Glossary categories ─────────────────────────────────────────────

export enum GlossaryCategory {
  DataSources = "data-sources",
  DataModeling = "data-modeling",
  Organization = "organization",
  Analytics = "analytics",
  System = "system",
}

export const GLOSSARY_CATEGORY_LABELS: Record<GlossaryCategory, string> = {
  [GlossaryCategory.DataSources]: "Data Sources",
  [GlossaryCategory.DataModeling]: "Data Modeling",
  [GlossaryCategory.Organization]: "Organization",
  [GlossaryCategory.Analytics]: "Analytics",
  [GlossaryCategory.System]: "System",
};

// ── FAQ categories ──────────────────────────────────────────────────

export enum FAQCategory {
  GettingStarted = "getting-started",
  Data = "data",
  Organization = "organization",
  Analytics = "analytics",
  Jobs = "jobs",
}

export const FAQ_CATEGORY_LABELS: Record<FAQCategory, string> = {
  [FAQCategory.GettingStarted]: "Getting Started",
  [FAQCategory.Data]: "Working with Data",
  [FAQCategory.Organization]: "Organization & Grouping",
  [FAQCategory.Analytics]: "Analytics & Portals",
  [FAQCategory.Jobs]: "Jobs & Background Tasks",
};
