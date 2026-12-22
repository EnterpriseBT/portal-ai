import { FAQCategory, GlossaryCategory } from "@portalai/core/content";

import {
  ApplicationRoute,
  HELP_TAB_INDEX,
  HelpTab,
  SETTINGS_TAB_INDEX,
  SettingsTab,
  helpAnchorHash,
  helpTabIndexFromSearch,
  normalizeCreateSearch,
  normalizeHelpSearch,
  CONNECTOR_CREATE_KINDS,
  parseHelpAnchor,
  settingsTabIndexFromSearch,
  settingsTabIndexFromLocation,
  AI_MODELS_SETTINGS_HREF,
} from "../utils/routes.util";

describe("ApplicationRoute", () => {
  it("includes Help route at /help", () => {
    expect(ApplicationRoute.Help).toBe("/help");
  });
});

describe("settingsTabIndexFromLocation (#1180)", () => {
  it("opens Organization for #ai-models, unless ?tab= names a tab", () => {
    const org = SETTINGS_TAB_INDEX[SettingsTab.Organization];
    expect(settingsTabIndexFromLocation("", "#ai-models")).toBe(org);
    expect(settingsTabIndexFromLocation("?tab=billing", "#ai-models")).toBe(
      SETTINGS_TAB_INDEX[SettingsTab.Billing]
    );
    expect(settingsTabIndexFromLocation("", "#other")).toBe(0);
    expect(AI_MODELS_SETTINGS_HREF).toBe(
      "/settings?tab=organization#ai-models"
    );
  });
});

describe("settingsTabIndexFromSearch", () => {
  it("resolves each tab slug to its rendered index", () => {
    expect(settingsTabIndexFromSearch("?tab=profile")).toBe(0);
    expect(settingsTabIndexFromSearch("?tab=organization")).toBe(1);
    expect(settingsTabIndexFromSearch("?tab=billing")).toBe(2);
    expect(settingsTabIndexFromSearch("?tab=members")).toBe(3);
    expect(settingsTabIndexFromSearch("?tab=activity")).toBe(4);
  });

  it("resolves via SETTINGS_TAB_INDEX for every SettingsTab member", () => {
    for (const tab of Object.values(SettingsTab)) {
      expect(settingsTabIndexFromSearch(`?tab=${tab}`)).toBe(
        SETTINGS_TAB_INDEX[tab]
      );
    }
  });

  it("falls back to the first tab when absent or unrecognized", () => {
    expect(settingsTabIndexFromSearch("")).toBe(0);
    expect(settingsTabIndexFromSearch("?tab=nonsense")).toBe(0);
    expect(settingsTabIndexFromSearch("?foo=bar")).toBe(0);
  });

  it("registers the owner/admin-only Members + Activity tabs last (#585/#596)", () => {
    expect(SETTINGS_TAB_INDEX).toEqual({
      [SettingsTab.Profile]: 0,
      [SettingsTab.Organization]: 1,
      [SettingsTab.Billing]: 2,
      [SettingsTab.Members]: 3,
      [SettingsTab.Activity]: 4,
      // #622: appended so existing indices stay stable for deep links.
      [SettingsTab.Access]: 5,
      [SettingsTab.Calendar]: 6,
      [SettingsTab.Units]: 7,
    });
  });
});

describe("normalizeHelpSearch", () => {
  it("passes through every valid tab slug", () => {
    for (const tab of Object.values(HelpTab)) {
      expect(normalizeHelpSearch({ tab })).toEqual({
        tab,
        category: undefined,
      });
    }
  });

  it("drops an unrecognized tab", () => {
    expect(normalizeHelpSearch({ tab: "nonsense" })).toEqual({
      tab: undefined,
      category: undefined,
    });
  });

  it("keeps a category that belongs to the resolved tab", () => {
    expect(
      normalizeHelpSearch({ tab: HelpTab.Faq, category: FAQCategory.Analytics })
    ).toEqual({ tab: HelpTab.Faq, category: FAQCategory.Analytics });

    expect(
      normalizeHelpSearch({
        tab: HelpTab.Glossary,
        category: GlossaryCategory.DataModeling,
      })
    ).toEqual({
      tab: HelpTab.Glossary,
      category: GlossaryCategory.DataModeling,
    });
  });

  it("keeps `analytics`, which is a member of both enums, on either tab", () => {
    expect(
      normalizeHelpSearch({ tab: HelpTab.Glossary, category: "analytics" })
    ).toEqual({ tab: HelpTab.Glossary, category: GlossaryCategory.Analytics });

    expect(
      normalizeHelpSearch({ tab: HelpTab.Faq, category: "analytics" })
    ).toEqual({ tab: HelpTab.Faq, category: FAQCategory.Analytics });
  });

  it("drops a mismatched pair but keeps the tab", () => {
    // `data-modeling` is a GlossaryCategory only — meaningless on the FAQ tab.
    expect(
      normalizeHelpSearch({
        tab: HelpTab.Faq,
        category: GlossaryCategory.DataModeling,
      })
    ).toEqual({ tab: HelpTab.Faq, category: undefined });

    // `jobs` is an FAQCategory only.
    expect(
      normalizeHelpSearch({ tab: HelpTab.Glossary, category: FAQCategory.Jobs })
    ).toEqual({ tab: HelpTab.Glossary, category: undefined });
  });

  it("drops a category when the tab is absent", () => {
    expect(normalizeHelpSearch({ category: "analytics" })).toEqual({
      tab: undefined,
      category: undefined,
    });
  });

  it("drops a category on the Version history tab, which has none (#1128)", () => {
    expect(
      normalizeHelpSearch({ tab: "version-history", category: "data" })
    ).toEqual({ tab: HelpTab.VersionHistory, category: undefined });
  });

  it("drops a category on the Getting Started tab, which has none", () => {
    expect(
      normalizeHelpSearch({
        tab: HelpTab.GettingStarted,
        category: "analytics",
      })
    ).toEqual({ tab: HelpTab.GettingStarted, category: undefined });
  });

  it("drops non-string garbage in either param without throwing", () => {
    const garbage: Record<string, unknown>[] = [
      { tab: 42, category: 42 },
      { tab: ["faq"], category: ["analytics"] },
      { tab: { slug: "faq" }, category: null },
      { tab: true, category: undefined },
      {},
    ];

    for (const search of garbage) {
      expect(() => normalizeHelpSearch(search)).not.toThrow();
      expect(normalizeHelpSearch(search)).toEqual({
        tab: undefined,
        category: undefined,
      });
    }
  });
});

describe("helpTabIndexFromSearch", () => {
  it("resolves each tab to its rendered index", () => {
    expect(helpTabIndexFromSearch({ tab: HelpTab.GettingStarted })).toBe(
      HELP_TAB_INDEX[HelpTab.GettingStarted]
    );
    expect(helpTabIndexFromSearch({ tab: HelpTab.Glossary })).toBe(
      HELP_TAB_INDEX[HelpTab.Glossary]
    );
    expect(helpTabIndexFromSearch({ tab: HelpTab.Faq })).toBe(
      HELP_TAB_INDEX[HelpTab.Faq]
    );
    expect(helpTabIndexFromSearch({ tab: HelpTab.Troubleshooting })).toBe(
      HELP_TAB_INDEX[HelpTab.Troubleshooting]
    );
  });

  it("falls back to the first tab for an empty search", () => {
    expect(helpTabIndexFromSearch({})).toBe(0);
  });

  it("orders the tabs as Help renders them", () => {
    expect(HELP_TAB_INDEX).toEqual({
      [HelpTab.GettingStarted]: 0,
      [HelpTab.Glossary]: 1,
      [HelpTab.Faq]: 2,
      [HelpTab.Troubleshooting]: 3,
      [HelpTab.Functions]: 4,
      [HelpTab.VersionHistory]: 5,
    });
  });
});

describe("parseHelpAnchor", () => {
  it("parses a glossary anchor with or without the leading hash", () => {
    const expected = { surface: HelpTab.Glossary, slug: "portal-result" };
    expect(parseHelpAnchor("#glossary-entry-portal-result")).toEqual(expected);
    expect(parseHelpAnchor("glossary-entry-portal-result")).toEqual(expected);
  });

  it("parses an FAQ anchor", () => {
    expect(parseHelpAnchor("#faq-entry-why-did-my-job-fail")).toEqual({
      surface: HelpTab.Faq,
      slug: "why-did-my-job-fail",
    });
  });

  it("parses a troubleshooting anchor (#1049)", () => {
    expect(
      parseHelpAnchor("#troubleshooting-entry-a-sync-or-import-job-failed")
    ).toEqual({
      surface: HelpTab.Troubleshooting,
      slug: "a-sync-or-import-job-failed",
    });
  });

  it("parses the function anchor core's functionHelpUrl writes (#1370)", async () => {
    const { functionHelpUrl } = await import("@portalai/core/registries");
    const url = functionHelpUrl("PERIOD_OF");
    expect(parseHelpAnchor(url.slice(url.indexOf("#")))).toEqual({
      surface: HelpTab.Functions,
      slug: "period-of",
    });
    expect(normalizeHelpSearch({ tab: "functions" }).tab).toBe(
      HelpTab.Functions
    );
  });

  it("parses a version-history anchor (#1128)", () => {
    expect(parseHelpAnchor("#version-history-entry-1-4-0")).toEqual({
      surface: HelpTab.VersionHistory,
      slug: "1-4-0",
    });
  });

  it("rejects anything that is not a Help entry anchor", () => {
    expect(parseHelpAnchor("#faq-x")).toBeUndefined();
    expect(parseHelpAnchor("#getting-started-entry-x")).toBeUndefined();
    expect(parseHelpAnchor("#glossary-entry-")).toBeUndefined();
    expect(parseHelpAnchor("#version-history-entry-")).toBeUndefined();
    expect(parseHelpAnchor("")).toBeUndefined();
    expect(parseHelpAnchor(undefined)).toBeUndefined();
  });
});

describe("helpAnchorHash", () => {
  it("round-trips with parseHelpAnchor", () => {
    const anchors = [
      { surface: HelpTab.Glossary as const, slug: "entity-record" },
      { surface: HelpTab.Faq as const, slug: "how-do-i-connect-a-source" },
      { surface: HelpTab.VersionHistory as const, slug: "1-10-0" },
    ];

    for (const anchor of anchors) {
      const hash = helpAnchorHash(anchor);
      expect(hash.startsWith("#")).toBe(false);
      expect(parseHelpAnchor(hash)).toEqual(anchor);
    }
  });
});

describe("normalizeCreateSearch (#1076)", () => {
  it("keeps an allowed create value", () => {
    expect(normalizeCreateSearch({ create: "station" }, ["station"])).toEqual({
      create: "station",
    });
    expect(
      normalizeCreateSearch({ create: "file-upload" }, CONNECTOR_CREATE_KINDS)
    ).toEqual({ create: "file-upload" });
  });

  it("drops an unknown, missing or non-string value", () => {
    expect(normalizeCreateSearch({ create: "view" }, ["station"])).toEqual({});
    expect(normalizeCreateSearch({}, ["station"])).toEqual({});
    expect(normalizeCreateSearch({ create: 1 }, ["station"])).toEqual({});
  });
});
