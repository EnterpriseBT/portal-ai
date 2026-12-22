import type { Meta, StoryObj } from "@storybook/react";
import { fn } from "@storybook/test";

import { HelpViewUI, type HelpViewUIProps } from "../views/Help.view";
import { GETTING_STARTED_STEPS } from "../utils/getting-started.util";
import { HelpTab } from "../utils/routes.util";
import {
  GLOSSARY_ENTRIES,
  filterGlossary,
  GlossaryCategory,
} from "@portalai/core/content";
import { FAQ_ENTRIES, TROUBLESHOOTING_ENTRIES } from "@portalai/core/content";
import { FUNCTION_LIBRARY, isLibraryFunction } from "@portalai/core/registries";

const meta = {
  title: "Views/HelpView",
  component: HelpViewUI,
  parameters: {
    layout: "fullscreen",
  },
  tags: ["autodocs"],
  // `HelpViewUI` is controlled by the URL (#365): it renders the tab and
  // category it's handed and reports changes, so a tab click here is logged
  // in Actions rather than switching tabs. Each tab has its own story.
  args: {
    steps: GETTING_STARTED_STEPS,
    glossaryEntries: GLOSSARY_ENTRIES,
    faqEntries: FAQ_ENTRIES,
    troubleshootingEntries: TROUBLESHOOTING_ENTRIES,
    functionEntries: FUNCTION_LIBRARY.filter(isLibraryFunction),
    releaseNotes: [],
    onNavigate: fn(),
    tabIndex: 0,
    glossaryCategory: null,
    faqCategory: null,
    anchor: null,
    onTabChange: fn(),
    onCategoryChange: fn(),
    onNavigateToEntry: fn(),
  },
} satisfies Meta<typeof HelpViewUI>;

export default meta;
type Story = StoryObj<HelpViewUIProps>;

export const Default: Story = {};

export const GlossaryFilteredToAnalytics: Story = {
  args: {
    tabIndex: 1,
    glossaryEntries: filterGlossary(GLOSSARY_ENTRIES, {
      category: GlossaryCategory.Analytics,
    }),
  },
};

export const Empty: Story = {
  args: {
    steps: [],
    glossaryEntries: [],
    faqEntries: [],
    troubleshootingEntries: [],
    functionEntries: [],
    releaseNotes: [],
  },
};

/** #1128: Help → Version history with two releases' notes. */
/** #1370: Help → Functions, grouped by family. */
export const Functions: Story = {
  args: { tabIndex: 4 },
};

/** #1370: Help → Functions, opened at PMT by its deep link. */
export const FunctionsAtPmt: Story = {
  args: {
    tabIndex: 4,
    anchor: { surface: HelpTab.Functions, slug: "pmt" },
  },
};

export const VersionHistory: Story = {
  args: {
    tabIndex: 5,
    releaseNotes: [
      {
        version: "1.4.0",
        date: "2026-12-10",
        features: [
          "See what changed in each new version under Help → Version history.",
        ],
        updates: ["Help search finds more phrasings."],
        fixes: ["Charts load again after a sync."],
      },
      {
        version: "1.3.1",
        date: "2026-11-25",
        features: [],
        updates: [],
        fixes: ["Station names no longer truncate."],
      },
    ],
  },
};
