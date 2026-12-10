import type { Meta, StoryObj } from "@storybook/react";
import { fn } from "@storybook/test";

import { AiCredentialUseForDialogUI } from "../components/AiCredentialUseForDialog.component";
import { USE_FOR_ROLES } from "./ai-models-fixtures";

const meta = {
  title: "Components/AiCredentialUseForDialog",
  component: AiCredentialUseForDialogUI,
  parameters: { layout: "centered" },
  tags: ["autodocs"],
  args: {
    open: true,
    accountName: "Acme Anthropic key",
    roles: USE_FOR_ROLES,
    isPending: false,
    serverError: null,
    onConfirm: fn(),
    onClose: fn(),
  },
} satisfies Meta<typeof AiCredentialUseForDialogUI>;

export default meta;
type Story = StoryObj<typeof meta>;

/** That provider's features, ticked. */
export const Default: Story = {};

export const Pending: Story = { args: { isPending: true } };
