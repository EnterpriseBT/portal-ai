import type { Meta, StoryObj } from "@storybook/react";

import Stack from "@mui/material/Stack";
import Typography from "@mui/material/Typography";

import {
  AI_CONNECTION_TYPES,
  AI_PROVIDER_NAMES,
} from "@portalai/core/registries";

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

export const OpenAI: Story = { args: { provider: "openai" } };

export const AmazonBedrock: Story = { args: { provider: "bedrock" } };

export const AzureOpenAI: Story = { args: { provider: "azure" } };

export const GoogleVertex: Story = { args: { provider: "vertex" } };

/** An operator-declared endpoint has no mark: a neutral icon keeps names aligned. */
export const OpenAICompatible: Story = {
  args: { provider: "openai-compatible" },
};

/** Every provider beside its name, as the accounts list shows them. */
export const AllProviders: Story = {
  render: () => (
    <Stack spacing={1}>
      {AI_CONNECTION_TYPES.map((provider) => (
        <Stack key={provider} direction="row" spacing={1} alignItems="center">
          <AiProviderLogoUI provider={provider} />
          <Typography>{AI_PROVIDER_NAMES[provider]}</Typography>
        </Stack>
      ))}
    </Stack>
  ),
};
