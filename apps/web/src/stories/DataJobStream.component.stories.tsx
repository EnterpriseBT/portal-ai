import type { Meta, StoryObj } from "@storybook/react";
import type { Job } from "@portalai/core/models";

import { JobDataStream, JobDataStreamProps } from "../components/Job.component";
import { JobCard } from "../components/Job.component";
import type { DisplayZone } from "@portalai/core/utils";

// #1407: a fixed viewer zone, so times render the same on any runner.
const NY: DisplayZone = { timeZone: "America/New_York", fallback: false };

const baseJob: Job = {
  id: "job-abc-123",
  organizationId: "org-1",
  type: "system_check",
  status: "completed",
  progress: 100,
  metadata: {},
  result: null,
  error: null,
  startedAt: 1710000000000,
  completedAt: 1710000060000,
  bullJobId: "bull-1",
  attempts: 1,
  maxAttempts: 3,
  lostExecutions: 0,
  errorDetails: null,
  lockScopes: [],
  waitingReason: null,
  progressDetail: null,
  created: 1710000000000,
  createdBy: "user-1",
  updated: 1710000060000,
  updatedBy: "user-1",
  deleted: null,
  deletedBy: null,
};

const meta = {
  title: "Components/JobDataStream",
  component: JobDataStream,
  parameters: { layout: "padded" },
  tags: ["autodocs"],
} satisfies Meta<typeof JobDataStream>;

export default meta;
type Story = StoryObj<JobDataStreamProps>;

export const TerminalJob: Story = {
  args: {
    job: baseJob,
    children: (stream) => (
      <JobCard
        zone={NY}
        job={baseJob}
        status={stream.status ?? undefined}
        progress={stream.status !== null ? stream.progress : undefined}
      />
    ),
  },
};

export const ActiveJob: Story = {
  args: {
    job: { ...baseJob, status: "active", progress: 45, completedAt: null },
    children: (stream) => (
      <JobCard
        zone={NY}
        job={{ ...baseJob, status: "active", progress: 45, completedAt: null }}
        status={stream.status ?? undefined}
        progress={stream.status !== null ? stream.progress : undefined}
      />
    ),
  },
};
