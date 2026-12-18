import type { Meta, StoryObj } from "@storybook/react";
import { fn } from "@storybook/test";

import {
  PinDefinerPreviewDialogUI,
  type PinDefinerPreviewDialogUIProps,
} from "../components/PinDefinerPreviewDialog.component";

const ALL = [
  { region: "West", customer: "Acme", invoice_total: 12400, status: "paid" },
  { region: "East", customer: "Birch Co", invoice_total: 8900, status: "open" },
  { region: "West", customer: "Cobalt", invoice_total: 3100, status: "open" },
  {
    region: "North",
    customer: "Dune LLC",
    invoice_total: 22000,
    status: "paid",
  },
];
const WEST = ALL.filter((r) => r.region === "West");

const meta = {
  title: "Components/PinDefinerPreviewDialog",
  component: PinDefinerPreviewDialogUI,
  parameters: { layout: "centered" },
  tags: ["autodocs"],
  args: {
    open: true,
    onClose: fn(),
    onConfirm: fn(),
    currentName: "Ana Ruiz",
    targetName: "West region sales",
    before: { kind: "rows", rows: ALL, truncated: false },
    after: { kind: "rows", rows: WEST, truncated: false },
    isPending: false,
    serverError: null,
  },
} satisfies Meta<typeof PinDefinerPreviewDialogUI>;

export default meta;
type Story = StoryObj<PinDefinerPreviewDialogUIProps>;

/** Publishing as a group that reads less than the caller: West only. */
export const BeforeAndAfter: Story = {};

/** Switching to each viewer: the after side is what the caller would see. */
export const ToEachViewer: Story = {
  args: {
    targetName: "each viewer",
    after: { kind: "rows", rows: ALL, truncated: false },
  },
};

/** A big result: the sample shows its first rows. */
export const Truncated: Story = {
  args: {
    before: { kind: "rows", rows: ALL, truncated: true },
    after: { kind: "rows", rows: WEST, truncated: true },
  },
};

/** The samples are still loading; Confirm waits for them. */
export const Loading: Story = {
  args: { before: null, after: null },
};

/** The new access can't read the data. */
export const AfterUnavailable: Story = {
  args: {
    after: { kind: "unavailable", code: "PORTAL_RESULT_DATA_UNAVAILABLE" },
  },
};

/** A map pin: no table to sample. */
export const MapPin: Story = {
  args: { before: { kind: "map" }, after: { kind: "map" } },
};

/** Saving the change. */
export const Saving: Story = {
  args: { isPending: true },
};

/** Refused: the group reads a view the caller can't. */
export const Refused: Story = {
  args: {
    serverError: {
      message:
        "West region sales can read views you can't (Pipeline forecast), so you can't publish this pin as it.",
      code: "PORTAL_RESULT_PUBLISH_EXCEEDS_CALLER",
    },
  },
};
