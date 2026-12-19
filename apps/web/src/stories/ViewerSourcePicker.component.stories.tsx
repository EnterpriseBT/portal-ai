import type { Meta, StoryObj } from "@storybook/react";
import { fn } from "@storybook/test";

import {
  ViewerSourcePickerUI,
  type ViewerSourcePickerUIProps,
} from "../components/ViewerSourcePicker.component";

const source = (
  key: string,
  views: Array<{ id: string; label: string }>,
  effectiveViewId: string | null = views[0]?.id ?? null
) => ({
  key,
  entityLabel: key.charAt(0).toUpperCase() + key.slice(1),
  connectorEntityId: `e-${key}`,
  views,
  chosenViewId: null,
  effectiveViewId,
});

const meta = {
  title: "Components/ViewerSourcePicker",
  component: ViewerSourcePickerUI,
  parameters: { layout: "padded" },
  tags: ["autodocs"],
  args: {
    onChoose: fn(),
    sources: [source("invoices", [{ id: "v-w", label: "West invoices" }])],
  },
} satisfies Meta<typeof ViewerSourcePickerUI>;

export default meta;
type Story = StoryObj<ViewerSourcePickerUIProps>;

/** A rep with one view of invoices: it's named. */
export const OneView: Story = {};

/** A manager who reads several: they choose which. */
export const SeveralViews: Story = {
  args: {
    sources: [
      source("invoices", [
        { id: "v-all", label: "All invoices" },
        { id: "v-w", label: "West invoices" },
      ]),
    ],
  },
};

/** A pin over two sources, each named. */
export const TwoSources: Story = {
  args: {
    sources: [
      source("invoices", [
        { id: "v-all", label: "All invoices" },
        { id: "v-w", label: "West invoices" },
      ]),
      source("deals", [{ id: "v-d", label: "Big deals" }]),
    ],
  },
};

/** No view of the data: the pin shows the neutral state. */
export const NoView: Story = {
  args: { sources: [source("invoices", [])] },
};

/** Saving a choice. */
export const Saving: Story = {
  args: {
    pendingKey: "invoices",
    sources: [
      source("invoices", [
        { id: "v-all", label: "All invoices" },
        { id: "v-w", label: "West invoices" },
      ]),
    ],
  },
};

// ── #1389: a pin of a view or an entity, as each viewer ──────────────────

const base = (
  entityReadable: boolean,
  views: Array<{ id: string; label: string }>,
  effectiveViewId: string | null
) => ({
  key: "source",
  entityLabel: "Invoices",
  connectorEntityId: "e-invoices",
  entityReadable,
  views,
  chosenViewId: effectiveViewId,
  effectiveViewId,
});

/** A pinned view, a reader who reads all invoices: "All of Invoices" first,
 *  then their views. */
export const SourceEntityOrView: Story = {
  args: {
    sources: [base(true, [{ id: "v-w", label: "West invoices" }], null)],
  },
};

/** A rep who reads only their region's view. */
export const SourceOneView: Story = {
  args: {
    sources: [base(false, [{ id: "v-w", label: "West invoices" }], "v-w")],
  },
};

/** A reader with no qualifying base: the pin is empty for them. */
export const SourceNoAccess: Story = {
  args: { sources: [base(false, [], null)] },
};
