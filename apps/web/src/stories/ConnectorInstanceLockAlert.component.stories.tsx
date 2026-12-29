import type { Meta, StoryObj } from "@storybook/react";
import type { RunningJobSummary } from "@portalai/core/contracts";

import { ConnectorInstanceLockAlertUI } from "../components/ConnectorInstanceLockAlert.component";

const MINUTE = 60_000;

const running: RunningJobSummary = {
  id: "job-sync",
  type: "connector_sync",
  status: "active",
  startedAt: Date.now() - 2 * MINUTE,
  created: Date.now() - 2 * MINUTE,
  lockScopes: ["instance:ci-1"],
  waitingReason: null,
};

// #1459: held back by its organization's limit of running bulk jobs.
const waiting: RunningJobSummary = {
  id: "job-transform",
  type: "bulk_transform",
  status: "pending",
  startedAt: null,
  created: Date.now() - 3 * MINUTE,
  lockScopes: ["instance:ci-1"],
  waitingReason: "org_limit",
};

/** #391, #1459: the lock notice while jobs run on, or wait to start on, a connector. */
const meta = {
  title: "Components/ConnectorInstanceLockAlert",
  component: ConnectorInstanceLockAlertUI,
  parameters: { layout: "padded" },
  args: {
    zone: { timeZone: "America/New_York", fallback: false },
    runningJobs: [running],
  },
} satisfies Meta<typeof ConnectorInstanceLockAlertUI>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Running: Story = {};
export const MayBeStuck: Story = {
  args: {
    runningJobs: [{ ...running, startedAt: Date.now() - 40 * MINUTE }],
  },
};
export const WaitingToStart: Story = { args: { runningJobs: [waiting] } };
export const RunningAndWaiting: Story = {
  args: { runningJobs: [running, waiting] },
};
