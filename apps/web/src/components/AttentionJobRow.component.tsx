import React, { useEffect, useRef } from "react";

import Chip from "@mui/material/Chip";

import {
  JOB_TYPE_LABELS,
  JobModel,
  type JobStatus,
  type JobType,
} from "@portalai/core/models";
import { DateTimeText, DetailCard, Stack, Typography } from "@portalai/core/ui";
import { type DisplayZone } from "@portalai/core/utils";

import { sdk } from "../api/sdk";
import { useViewerTimeZone } from "../utils/time-zone.util";
import { RouterLink } from "./RouterLink.component";

/** A job that needs the caller's attention. */
export interface AttentionJob {
  id: string;
  type: JobType;
  status: JobStatus;
  /** What it ran on: a connector or entity name. */
  where: string | null;
  /** When it last changed (epoch ms). */
  updated: number;
}

const STATUS_LABELS: Record<JobStatus, string> = {
  pending: "Pending",
  active: "Running",
  completed: "Completed",
  failed: "Failed",
  stalled: "Stalled",
  cancelled: "Cancelled",
  awaiting_confirmation: "Needs confirmation",
};

/** Statuses that mean the job no longer needs attention (#1083). */
const SETTLED_STATUSES: readonly JobStatus[] = ["completed", "cancelled"];

const STATUS_COLORS: Partial<Record<JobStatus, "error" | "warning" | "info">> =
  {
    failed: "error",
    stalled: "warning",
    awaiting_confirmation: "info",
  };

export interface AttentionJobRowUIProps {
  job: AttentionJob;
  /** The viewer's zone, for the full time on hover or focus (#1407). */
  zone: DisplayZone;
}

/**
 * One job in Needs attention (#1123). It's named the way lock alerts name
 * it (core's `JOB_TYPE_LABELS`) plus where it ran, so rows stay distinct,
 * and links to the job's page.
 */
export const AttentionJobRowUI: React.FC<AttentionJobRowUIProps> = ({
  job,
  zone,
}) => {
  const label = JOB_TYPE_LABELS[job.type] ?? job.type;
  return (
    <DetailCard
      title={job.where ? `${label} on ${job.where}` : label}
      href={`/jobs/${job.id}`}
      linkComponent={RouterLink}
      headingLevel={3}
      data-testid={`attention-job-${job.id}`}
    >
      <Stack direction="row" spacing={1} alignItems="center">
        <Chip
          size="small"
          label={STATUS_LABELS[job.status]}
          color={STATUS_COLORS[job.status] ?? "default"}
        />
        <Typography variant="caption" color="text.secondary">
          <DateTimeText value={job.updated} zone={zone} variant="relative" />
        </Typography>
      </Stack>
    </DetailCard>
  );
};

export interface AttentionJobRowProps {
  job: AttentionJob;
  /** The job completed or was cancelled while shown: it no longer needs
   *  attention, so the section drops it. Called once. */
  onSettled: (jobId: string) => void;
  /** Follow the job's stream while it's live (default true). The section
   *  streams only its first few live rows, so open streams stay under the
   *  browser's per-origin connection limit; the rest update on the next
   *  visit. */
  stream?: boolean;
}

/**
 * The row on its job's live stream (#1083), as the Jobs page's rows are
 * (`JobDataStream`): streamed only while the job is live, its status
 * overlaid. A job that fails stays, now failed; one that completes or is
 * cancelled is reported so the section drops it, with no reload or polling.
 */
export const AttentionJobRow: React.FC<AttentionJobRowProps> = ({
  job,
  onSettled,
  stream: follow = true,
}) => {
  const zone = useViewerTimeZone();
  const isLive = !JobModel.isTerminalStatus(job.status);
  const stream = sdk.jobs.stream(isLive && follow ? job.id : null);
  const status =
    stream.jobId === job.id && stream.status ? stream.status : job.status;
  const settled = SETTLED_STATUSES.includes(status);

  const reported = useRef(false);
  useEffect(() => {
    if (settled && !reported.current) {
      reported.current = true;
      onSettled(job.id);
    }
  }, [settled, job.id, onSettled]);

  return (
    <AttentionJobRowUI
      zone={zone}
      job={{
        ...job,
        status,
        updated:
          status !== job.status && stream.completedAt
            ? stream.completedAt
            : job.updated,
      }}
    />
  );
};
