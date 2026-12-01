import type { Meta, StoryObj } from "@storybook/react";
import { fn } from "@storybook/test";

import { FavoriteStationsUI } from "../components/FavoriteStations.component";
import {
  FAVORITE_STATIONS,
  FAVORITE_STATIONS_LONG,
} from "./dashboard-fixtures";

/** #1123, #1150: the dashboard's favorite stations, one compact row each. */
const meta = {
  title: "Dashboard/FavoriteStations",
  component: FavoriteStationsUI,
  parameters: { layout: "padded" },
  args: { items: FAVORITE_STATIONS, onLaunch: fn() },
} satisfies Meta<typeof FavoriteStationsUI>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Populated: Story = {};
/** The teaching empty state: nothing starred yet. */
export const Empty: Story = { args: { items: [] } };
/** Long descriptions are cut to one line; hover shows the full text. */
export const LongDescriptions: Story = {
  args: { items: FAVORITE_STATIONS_LONG },
};
/** One row launching, the rest gated while it does. */
export const Launching: Story = {
  args: {
    items: FAVORITE_STATIONS.map((item, i) =>
      i === 0
        ? { ...item, launching: true }
        : {
            ...item,
            launchGate: {
              kind: "disable" as const,
              reason: "A portal is starting",
            },
          }
    ),
  },
};
/** Launch refused: focusable, with the reason as its description. */
export const LaunchRefused: Story = {
  args: {
    items: FAVORITE_STATIONS.map((item) => ({
      ...item,
      launchGate: {
        kind: "disable" as const,
        reason: "Ask for access to launch portals",
      },
    })),
  },
};
