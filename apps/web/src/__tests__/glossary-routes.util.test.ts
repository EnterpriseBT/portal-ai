/**
 * Glossary route re-attachment (#311) — the app-side half of the
 * `@portalai/core/content` split. The vocabulary is shared; the links into
 * the authenticated app are not, so they live here and are grafted on at
 * read time.
 *
 * These assertions stayed behind when `glossary.util.test.ts` moved to core.
 */

import { GLOSSARY_ENTRIES } from "@portalai/core/content";

import {
  GLOSSARY_PAGES,
  GLOSSARY_PAGE_ROUTES,
  withPageRoutes,
} from "../utils/glossary-routes.util";
import { ApplicationRoute } from "../utils/routes.util";
import { NAV_ITEMS } from "../components/SidebarNav.component";

describe("GLOSSARY_PAGE_ROUTES", () => {
  it("maps only terms that actually exist in the shared glossary", () => {
    const terms = new Set(GLOSSARY_ENTRIES.map((e) => e.term));
    const orphans = Object.keys(GLOSSARY_PAGE_ROUTES).filter(
      (term) => !terms.has(term)
    );
    // An orphan means a term was renamed in core and this table wasn't —
    // the link silently disappears from Help. Catch it here.
    expect(orphans).toEqual([]);
  });

  it("#674: links Curated View to the Views page", () => {
    expect(GLOSSARY_PAGE_ROUTES["Curated View"]?.href).toBe(
      ApplicationRoute.CuratedViews
    );
  });

  // #615: Sync is started from the connector page, and the access-model
  // terms link to Settings, where their tabs live.
  it("#615: links Sync to Connectors and the access terms to Settings", () => {
    expect(GLOSSARY_PAGE_ROUTES.Sync?.href).toBe(ApplicationRoute.Connectors);
    for (const term of [
      "Policy",
      "Role",
      "Group",
      "Invitation",
      "Activity Log",
    ]) {
      expect(GLOSSARY_PAGE_ROUTES[term]?.href).toBe(ApplicationRoute.Settings);
    }
    expect(GLOSSARY_PAGE_ROUTES["Advanced Filter"]?.href).toBe(
      ApplicationRoute.CuratedViews
    );
  });

  it("maps every route to an in-app path, never an absolute URL", () => {
    for (const page of Object.values(GLOSSARY_PAGE_ROUTES)) {
      expect(page!.href.startsWith("/")).toBe(true);
      expect(page!.href.startsWith("http")).toBe(false);
    }
  });

  // #1393: a link is named as the app names its page, so a sidebar rename
  // can't leave the glossary on the old name.
  it("names each sidebar page as the sidebar does", () => {
    const navLabel = new Map(
      NAV_ITEMS.map((i) => [i.route as string, i.label])
    );
    for (const page of Object.values(GLOSSARY_PAGES)) {
      if (navLabel.has(page.href)) {
        expect(page.label).toBe(navLabel.get(page.href));
      }
    }
    expect(GLOSSARY_PAGES.Settings.label).toBe("Settings");
  });
});

describe("withPageRoutes", () => {
  it("returns every entry — attaching routes never drops or adds one", () => {
    const out = withPageRoutes(GLOSSARY_ENTRIES);
    expect(out).toHaveLength(GLOSSARY_ENTRIES.length);
    expect(out.map((e) => e.term)).toEqual(GLOSSARY_ENTRIES.map((e) => e.term));
  });

  it("attaches the mapped route to each mapped term", () => {
    const byTerm = new Map(
      withPageRoutes(GLOSSARY_ENTRIES).map((e) => [e.term, e])
    );
    for (const [term, page] of Object.entries(GLOSSARY_PAGE_ROUTES)) {
      expect(byTerm.get(term)?.pageRoute).toBe(page!.href);
      expect(byTerm.get(term)?.pageLabel).toBe(page!.label);
    }
  });

  it("sends AI Model to the AI models section itself (#1180)", () => {
    const entry = withPageRoutes(GLOSSARY_ENTRIES).find(
      (e) => e.term === "AI Model"
    );
    expect(entry?.pageRoute).toBe("/settings?tab=organization#ai-models");
    expect(entry?.pageLabel).toBe("Settings → AI models");
  });

  it.each(["Fiscal Year", "Period Set"])(
    "sends %s to Settings → Calendar (#1350)",
    (term) => {
      const entry = withPageRoutes(GLOSSARY_ENTRIES).find(
        (e) => e.term === term
      );
      expect(entry?.pageRoute).toBe("/settings?tab=calendar");
      expect(entry?.pageLabel).toBe("Settings → Calendar");
    }
  );

  it("leaves unmapped terms without a pageRoute", () => {
    const unmapped = withPageRoutes(GLOSSARY_ENTRIES).filter(
      (e) => !(e.term in GLOSSARY_PAGE_ROUTES)
    );
    expect(unmapped.every((e) => e.pageRoute === undefined)).toBe(true);
    expect(unmapped.every((e) => e.pageLabel === undefined)).toBe(true);
  });

  it("does not mutate the shared module-level dataset", () => {
    withPageRoutes(GLOSSARY_ENTRIES);
    expect(GLOSSARY_ENTRIES.every((e) => e.pageRoute === undefined)).toBe(true);
  });
});
