import type { Meta, StoryObj } from "@storybook/react";
import { fn } from "@storybook/test";

import { MapLegendUI } from "../MapLegend.component";

import type { MapLegend } from "../utils/map-config.util";

// Stand-in colours: the widget passes the theme's dataViz palette.
const ZONING: MapLegend = {
  kind: "swatches",
  layerIndex: 0,
  column: "zoning",
  entries: [
    { label: "R1", color: "#1f6fb2", key: "R1", match: [] },
    { label: "R2", color: "#c4580a", key: "R2", match: [] },
    { label: "C1", color: "#2e7d32", key: "C1", match: [] },
  ],
  more: 0,
};

const MANY: MapLegend = {
  ...ZONING,
  entries: [
    ...ZONING.entries,
    {
      label: "Other (4 more, listed under Features in view)",
      color: "#6b7280",
      key: "__other",
      match: [],
    },
  ],
  more: 4,
};

const VALUE: MapLegend = {
  kind: "gradient",
  layerIndex: 1,
  column: "assessed value",
  min: 0,
  max: 900000,
  stops: [
    { value: 0, color: "#dbeafe" },
    { value: 900000, color: "#1e3a8a" },
  ],
};

const meta = {
  title: "Modules/MapWidget/MapLegend",
  component: MapLegendUI,
  parameters: { layout: "padded" },
  args: { legends: [ZONING], hidden: {}, onToggle: fn() },
} satisfies Meta<typeof MapLegendUI>;
export default meta;

type Story = StoryObj<typeof meta>;

export const AllShown: Story = {};

export const SomeHidden: Story = { args: { hidden: { 0: ["R2"] } } };

/** The last shown entry is gated and says why. */
export const LastShownKept: Story = {
  args: { hidden: { 0: ["R2", "C1"] } },
};

export const WithOther: Story = { args: { legends: [MANY] } };

/** A gradient is display-only. */
export const Gradient: Story = { args: { legends: [ZONING, VALUE] } };
