import type { Meta, StoryObj } from "@storybook/react";
import { fn } from "@storybook/test";
import { Link } from "@mui/material";

import { AiProviderAccountsUI } from "../components/AiProviderAccounts.component";
import { ACCOUNTS, REJECTED_ACCOUNTS } from "./ai-models-fixtures";

const meta = {
  title: "Components/AiProviderAccounts",
  component: AiProviderAccountsUI,
  parameters: { layout: "padded" },
  tags: ["autodocs"],
  args: {
    accounts: ACCOUNTS,
    entitled: true,
    upgradeAction: <Link href="#">Upgrade your plan</Link>,
    onAdd: fn(),
    onReplace: fn(),
    onRemove: fn(),
  },
} satisfies Meta<typeof AiProviderAccountsUI>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Two keys, one in use. */
export const Default: Story = {};

export const Empty: Story = { args: { accounts: [] } };

/** The provider rejected a key: AI is paused for the features on it. */
export const Rejected: Story = { args: { accounts: REJECTED_ACCOUNTS } };

/** The plan doesn't include bring-your-own keys. */
export const NotOnPlan: Story = { args: { entitled: false } };
