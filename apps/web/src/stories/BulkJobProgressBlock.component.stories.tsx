import type { ComponentProps } from "react";

import type { Meta, StoryObj } from "@storybook/react";

import { BulkJobProgressBlockUI } from "../components/BulkJobProgressBlock.component";

type State = ComponentProps<typeof BulkJobProgressBlockUI>["state"];

const state: State = {
  status: "running",
  recordsProcessed: 4_000,
  totalRecords: 10_000,
  failureCount: 0,
  droppedCount: 0,
  droppedKeys: [],
  batchDurationMsAvg: 800,
  batchCount: 4,
  phase: null,
  writesByTarget: [],
};

/** The agent's bulk job progress widget; #1459 adds its queued state. */
const meta: Meta<typeof BulkJobProgressBlockUI> = {
  title: "Components/BulkJobProgressBlock",
  component: BulkJobProgressBlockUI,
  parameters: { layout: "padded" },
  args: { state, cancelling: false, onCancel: () => {} },
};

export default meta;
type Story = StoryObj<typeof BulkJobProgressBlockUI>;

export const Running: Story = {};
export const Queued: Story = {
  args: {
    state: {
      ...state,
      status: "queued",
      recordsProcessed: 0,
      batchDurationMsAvg: null,
      batchCount: 0,
    },
  },
};
export const Completed: Story = {
  args: { state: { ...state, status: "completed", recordsProcessed: 10_000 } },
};
