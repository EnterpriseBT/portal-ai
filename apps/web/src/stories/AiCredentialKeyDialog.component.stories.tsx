import type { Meta, StoryObj } from "@storybook/react";
import { fn } from "@storybook/test";

import { AiCredentialKeyDialogUI } from "../components/AiCredentialKeyDialog.component";

const meta = {
  title: "Components/AiCredentialKeyDialog",
  component: AiCredentialKeyDialogUI,
  parameters: { layout: "centered" },
  tags: ["autodocs"],
  args: {
    open: true,
    replacing: null,
    providers: ["Anthropic", "OpenAI", "Amazon Bedrock"],
    isTesting: false,
    serverError: null,
    onSubmit: fn(),
    onClose: fn(),
  },
} satisfies Meta<typeof AiCredentialKeyDialogUI>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Add: Story = {};

export const Replace: Story = {
  args: { replacing: { name: "Acme Anthropic key", provider: "Anthropic" } },
};

/** The key is being tested with the provider. */
export const Testing: Story = { args: { isTesting: true } };

/** The provider refused the key; nothing was saved. */
export const TestFailed: Story = {
  args: {
    serverError: {
      message:
        "Anthropic refused the key: invalid x-api-key. Nothing was saved.",
      code: "AI_CREDENTIAL_TEST_FAILED",
    },
  },
};
