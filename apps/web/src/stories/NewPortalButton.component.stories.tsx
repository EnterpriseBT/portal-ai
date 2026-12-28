import type { Meta, StoryObj } from "@storybook/react";
import { fn } from "@storybook/test";

import { NewPortalButtonUI } from "../components/NewPortalButton.component";

/** #1122: the header's Launch Portal split button, from props. */
const meta = {
  title: "Launcher/NewPortalButton",
  component: NewPortalButtonUI,
  parameters: { layout: "centered" },
  args: {
    station: { id: "s1", name: "Sales Ops" },
    onLaunch: fn(),
    pageStation: { id: "s1", name: "Sales Ops" },
    favoriteStations: [
      { id: "s2", name: "Field Inspections" },
      { id: "s3", name: "Finance Close" },
      { id: "s4", name: "Customer Health" },
    ],
    onLaunchIn: fn(),
    onChooseStation: fn(),
  },
} satisfies Meta<typeof NewPortalButtonUI>;

export default meta;
type Story = StoryObj<typeof meta>;

/** On a station's page. */
export const OnStationPage: Story = {};

/** Anywhere else: the last-used or first favorite station, no "On this page". */
export const ElsewhereDefaultStation: Story = {
  args: { station: { id: "d", name: "My Station" }, pageStation: null },
};

/** No favorites yet: the menu teaches how to add some. */
export const NoFavorites: Story = {
  args: { favoriteStations: [], pageStation: null },
};

/** No usable station: the main click chooses one. */
export const NoStation: Story = {
  args: { station: null, pageStation: null },
};

export const Disabled: Story = {
  args: {
    gate: { kind: "disable", reason: "Ask for access to launch portals" },
  },
};

export const Launching: Story = { args: { pending: true } };

/** #1139: the caller's latest portals lead the menu, under Open Portal. */
export const WithRecentPortals: Story = {
  args: {
    recentPortals: [
      { id: "p1", name: "Q3 pipeline review", stationName: "Sales Ops" },
      {
        id: "p2",
        name: "Inspection backlog",
        stationName: "Field Inspections",
      },
      { id: "p3", name: "Churn drivers", stationName: null },
    ],
  },
};

/** #1139: launching is blocked, but opening isn't. */
export const RecentPortalsLaunchBlocked: Story = {
  args: {
    ...WithRecentPortals.args,
    gate: { kind: "disable", reason: "Ask for access to launch portals" },
  },
};

/** The view picks this at narrow widths. */
export const Narrow: Story = { args: { layout: "icon" } };

export const LongNames: Story = {
  args: {
    station: {
      id: "x",
      name: "Quarterly revenue reconciliation for EMEA partners",
    },
    favoriteStations: [
      {
        id: "y",
        name: "Operational field inspections across all northern regions",
      },
    ],
  },
};
