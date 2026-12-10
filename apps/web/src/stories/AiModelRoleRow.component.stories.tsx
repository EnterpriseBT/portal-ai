import type { Meta, StoryObj } from "@storybook/react";
import { fn } from "@storybook/test";
import { Link } from "@mui/material";

import { AiModelRoleRowUI } from "../components/AiModelRoleRow.component";
import {
  DEFAULT_ROLES,
  FALLBACK_ROLES,
  MIXED_ROLES,
} from "./ai-models-fixtures";

const meta = {
  title: "Components/AiModelRoleRow",
  component: AiModelRoleRowUI,
  parameters: { layout: "padded" },
  tags: ["autodocs"],
  args: {
    view: DEFAULT_ROLES[0],
    value: null,
    readOnly: false,
    upgradeAction: <Link href="#">Upgrade your plan</Link>,
    onChange: fn(),
  },
} satisfies Meta<typeof AiModelRoleRowUI>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Following the default, with a model the plan excludes. */
export const Default: Story = {};

/** A saved choice that retires soon. */
export const RetiringChoice: Story = {
  args: { view: MIXED_ROLES[5], value: MIXED_ROLES[5].selectedModelId },
};

/** A saved choice the plan no longer includes. */
export const FellBack: Story = {
  args: { view: FALLBACK_ROLES[0], value: FALLBACK_ROLES[0].selectedModelId },
};

export const ReadOnly: Story = { args: { readOnly: true } };
