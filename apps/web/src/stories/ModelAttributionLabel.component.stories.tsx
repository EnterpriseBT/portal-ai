import type { Meta, StoryObj } from "@storybook/react";

import { ModelAttributionLabelUI } from "../components/ModelAttributionLabel.component";

const meta = {
  title: "Components/ModelAttributionLabel",
  component: ModelAttributionLabelUI,
  parameters: { layout: "centered" },
  tags: ["autodocs"],
  args: {
    displayName: "Claude Haiku 4.5",
    accountName: "Portals AI",
    verb: "Suggested by",
    href: "/settings?tab=organization",
  },
} satisfies Meta<typeof ModelAttributionLabelUI>;

export default meta;
type Story = StoryObj<typeof meta>;

/** A suggestion, e.g. a view filter. */
export const Suggestion: Story = {};

/** A portal turn on the org's own key (#1181). */
export const OwnKey: Story = {
  args: {
    displayName: "Claude Sonnet 4.6",
    accountName: "Acme Anthropic key",
    verb: undefined,
  },
};

/** A residency install: the operator's name. */
export const Residency: Story = {
  args: { accountName: "Acme IT", verb: "Written by" },
};
