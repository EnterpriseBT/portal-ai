import type { Meta, StoryObj } from "@storybook/react";

import { AiProviderLogoUI } from "../components/AiProviderLogo.component";

const meta = {
  title: "Components/AiProviderLogo",
  component: AiProviderLogoUI,
  parameters: { layout: "centered" },
  tags: ["autodocs"],
  args: { provider: "anthropic" },
} satisfies Meta<typeof AiProviderLogoUI>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Anthropic: Story = {};

export const GoogleVertex: Story = { args: { provider: "vertex" } };

/** No bundled mark yet: a neutral icon keeps names aligned. */
export const WithoutMark: Story = { args: { provider: "openai" } };
