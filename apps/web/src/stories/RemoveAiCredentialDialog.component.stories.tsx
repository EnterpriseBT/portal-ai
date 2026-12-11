import type { Meta, StoryObj } from "@storybook/react";
import { fn } from "@storybook/test";

import { RemoveAiCredentialDialogUI } from "../components/RemoveAiCredentialDialog.component";

const meta = {
  title: "Components/RemoveAiCredentialDialog",
  component: RemoveAiCredentialDialogUI,
  tags: ["autodocs"],
  args: {
    open: true,
    accountName: "Acme Anthropic key",
    usedBy: [],
    isPending: false,
    serverError: null,
    onConfirm: fn(),
    onClose: fn(),
  },
} satisfies Meta<typeof RemoveAiCredentialDialogUI>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};

/** Features still run on it: the dialog says so before the user tries. */
export const InUse: Story = {
  args: { usedBy: ["Portal agent", "Chart builder"] },
};

export const Removing: Story = { args: { isPending: true } };

/** The server refused: a feature moved onto it meanwhile. */
export const Refused: Story = {
  args: {
    serverError: {
      message:
        "Portal agent runs on this provider account. Move it to another account first.",
      code: "AI_CREDENTIAL_IN_USE",
    },
  },
};
