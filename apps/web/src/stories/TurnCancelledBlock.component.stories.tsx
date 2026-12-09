import type { Meta, StoryObj } from "@storybook/react";

import { TurnCancelledBlockUI } from "../components/TurnCancelledBlock.component";

const meta = {
  title: "Components/TurnCancelledBlockUI",
  component: TurnCancelledBlockUI,
  args: {
    content: { cancelledAt: 1742860800000, cancelledBy: "user-1" },
  },
} satisfies Meta<typeof TurnCancelledBlockUI>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};
